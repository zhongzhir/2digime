import assert from 'node:assert/strict';
import { createServer as createNetServer } from 'node:net';
import { test } from 'node:test';
import { Pool } from 'pg';
import type * as Jose from 'jose';
import {
  parseTujimiIdentityExport,
  TujimiIdentityRegistryError,
} from '../../identity/tujimi-identity-registry';
import { verifyTujimiIdReceipt } from '../../identity/tujimi-id-receipt';
import type { VerifiedRegistryAccountAuthentication } from '../tujimi-identity-registry-auth';
import {
  PostgresTujimiIdentityRegistry,
  TujimiReceiptSigner,
} from '../tujimi-identity-registry-postgres';
import { resolveTujimiIdentityRegistryRuntime } from '../tujimi-identity-registry-runtime';
import { createRelayServer, type RelayStore } from '../server';

type JoseModule = typeof Jose;
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

interface LocalOidcProvider {
  Client: {
    find(clientId: string): Promise<Record<string, unknown> | undefined>;
  };
  AccessToken: new (input: Record<string, unknown>) => { save(): Promise<string> };
  ResourceServer: new (identifier: string, input: Record<string, unknown>) => unknown;
  listen(port: number, host: string): import('node:http').Server;
}

type OidcProviderModule = {
  default: new (issuer: string, configuration: Record<string, unknown>) => LocalOidcProvider;
};

const dynamicImportOidcProvider = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<OidcProviderModule>;

const databaseUrl = String(process.env.TUJIMI_REGISTRY_TEST_DATABASE_URL || '').trim();

function account(index: number, input: {
  strong?: boolean;
  authenticatedAt?: string;
} = {}): VerifiedRegistryAccountAuthentication {
  return {
    issuer: 'https://accounts.example.test',
    subject: `consumer-${String(index).padStart(3, '0')}`,
    amr: input.strong ? ['pwd', 'otp'] : ['pwd'],
    ...(input.authenticatedAt ? { authenticatedAt: input.authenticatedAt } : {}),
    strongAuthentication: input.strong === true,
  };
}

async function receiptKeys(): Promise<{
  publicJwk: Jose.JWK;
  privateJwk: Jose.JWK;
}> {
  const jose = await dynamicImport('jose');
  const pair = await jose.generateKeyPair('ES256', { extractable: true });
  const publicJwk = await jose.exportJWK(pair.publicKey);
  const privateJwk = await jose.exportJWK(pair.privateKey);
  return {
    publicJwk: { ...publicJwk, alg: 'ES256', use: 'sig', kid: 'receipt-key-b32b' },
    privateJwk: { ...privateJwk, alg: 'ES256', use: 'sig', kid: 'receipt-key-b32b' },
  };
}

class MemoryRelayStore implements RelayStore {
  async putIfAbsent(): Promise<{ inserted: boolean }> { return { inserted: true }; }
  async listForRecipient(): Promise<[]> { return []; }
  async ack(): Promise<{ ok: boolean }> { return { ok: false }; }
  async purgeExpired(): Promise<number> { return 0; }
}

async function freeLoopbackPort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()),
  );
  return port;
}

async function startLocalOidcProvider(): Promise<{
  issuer: string;
  jwksUri: string;
  accessToken: string;
  close(): Promise<void>;
}> {
  const jose = await dynamicImport('jose');
  const pair = await jose.generateKeyPair('RS256', { extractable: true });
  const privateJwk = {
    ...await jose.exportJWK(pair.privateKey),
    alg: 'RS256',
    use: 'sig',
    kid: 'local-oidc-provider-key-b32b',
  };
  const port = await freeLoopbackPort();
  const issuer = `http://127.0.0.1:${port}`;
  const { default: Provider } = await dynamicImportOidcProvider('oidc-provider');
  const provider = new Provider(issuer, {
    jwks: { keys: [privateJwk] },
    clients: [{
      client_id: 'tujimi-native-b32b',
      application_type: 'native',
      redirect_uris: ['http://127.0.0.1:43120/callback'],
      response_types: ['code'],
      grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'none',
    }],
  });
  const server = provider.listen(port, '127.0.0.1');
  if (!server.listening) {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
  }
  const discovery = await fetch(`${issuer}/.well-known/openid-configuration`).then((response) => {
    assert.equal(response.ok, true);
    return response.json() as Promise<{ jwks_uri?: string }>;
  });
  assert.equal(typeof discovery.jwks_uri, 'string');
  const client = await provider.Client.find('tujimi-native-b32b');
  assert.ok(client);
  const resourceServer = new provider.ResourceServer('tujimi-identity-registry', {
    audience: 'tujimi-identity-registry',
    scope: 'tujimi.identity',
    accessTokenTTL: 600,
    accessTokenFormat: 'jwt',
    jwt: { sign: { alg: 'RS256', kid: 'local-oidc-provider-key-b32b' } },
  });
  const authenticatedAt = Math.floor(Date.now() / 1000);
  const accessToken = await new provider.AccessToken({
    accountId: 'runtime-consumer-001',
    client,
    resourceServer,
    scope: 'tujimi.identity',
    expiresIn: 600,
    extra: { amr: ['pwd', 'otp'], auth_time: authenticatedAt },
  }).save();
  return {
    issuer,
    jwksUri: discovery.jwks_uri!,
    accessToken,
    close: () => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    ),
  };
}

test('B3.2B PostgreSQL：100 并发唯一、幂等、冷却、冻结、恢复与重绑定', {
  skip: !databaseUrl,
  timeout: 120_000,
}, async () => {
  const parsedUrl = new URL(databaseUrl);
  assert.equal(
    parsedUrl.pathname,
    '/tujimi_b32b_test',
    '只允许对专用 tujimi_b32b_test 数据库执行破坏性隔离测试',
  );
  const pool = new Pool({ connectionString: databaseUrl, max: 24 });
  const keys = await receiptKeys();
  const registry = new PostgresTujimiIdentityRegistry(
    pool,
    new TujimiReceiptSigner({
      issuer: 'https://identity.tujimi.example',
      audience: 'digitalme-desktop',
      privateJwk: keys.privateJwk,
    }),
  );
  try {
    await registry.migrate();
    await pool.query(`TRUNCATE TABLE
      tujimi_identity_commands,
      tujimi_identity_audit,
      tujimi_subject_bindings,
      tujimi_handle_history,
      tujimi_handle_registry,
      tujimi_auth_bindings,
      tujimi_accounts
      RESTART IDENTITY CASCADE`);

    const claimTime = '2026-12-03T11:00:00.000Z';
    const attempts = await Promise.allSettled(
      Array.from({ length: 100 }, (_, index) => registry.execute({
        authentication: account(index),
        command: {
          operation: 'claim',
          handle: 'shared_01',
          subjectId: `subject-${String(index).padStart(3, '0')}`,
          idempotencyKey: `claim-request-${String(index).padStart(6, '0')}`,
        },
        now: claimTime,
      })),
    );
    const successes = attempts
      .map((result, index) => ({ result, index }))
      .filter((entry): entry is { result: PromiseFulfilledResult<{ receipt: string; replayed: boolean }>; index: number } =>
        entry.result.status === 'fulfilled');
    const failures = attempts.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 99);
    assert.equal(failures.every((failure) =>
      failure.reason instanceof TujimiIdentityRegistryError && failure.reason.code === 'HANDLE_TAKEN'), true);
    const contestedAudit = await pool.query<{ result: 'succeeded' | 'rejected'; count: string }>(
      `SELECT result, count(*)::text AS count FROM tujimi_identity_audit
       WHERE operation = 'claim' AND request_id LIKE 'claim-request-%'
       GROUP BY result ORDER BY result`,
    );
    assert.deepEqual(
      Object.fromEntries(contestedAudit.rows.map((row) => [row.result, Number(row.count)])),
      { rejected: 99, succeeded: 1 },
    );

    const winner = successes[0]!;
    const winnerAuthentication = account(winner.index);
    const winnerSubject = `subject-${String(winner.index).padStart(3, '0')}`;
    const winnerKey = `claim-request-${String(winner.index).padStart(6, '0')}`;
    const verifiedClaim = await verifyTujimiIdReceipt({
      compactJwt: winner.result.value.receipt,
      trustedPublicKeys: [keys.publicJwk],
      expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop',
      expectedSubjectId: winnerSubject,
      now: '2026-12-03T11:01:00.000Z',
    });
    assert.equal(verifiedClaim.handle, 'shared_01');
    assert.equal(verifiedClaim.bindingVersion, 1);
    const verifyRefresh = async (subjectId: string, now: string) => verifyTujimiIdReceipt({
      compactJwt: (await registry.readCurrentReceipt({ authentication: winnerAuthentication, subjectId, now })).receipt,
      trustedPublicKeys: [keys.publicJwk], expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop', expectedSubjectId: subjectId, now,
    });
    const beforeRead = await registry.exportIdentityData({ authentication: winnerAuthentication, now: claimTime });
    const refreshed = await verifyRefresh(winnerSubject, '2026-12-03T11:20:00.000Z');
    assert.equal(refreshed.operation, 'refresh');
    assert.equal(refreshed.handle, verifiedClaim.handle);
    assert.equal(refreshed.bindingVersion, 1);
    assert.equal(refreshed.isCurrentAt('2026-12-03T11:20:00.000Z'), true);
    await assert.rejects(verifyRefresh('another-subject', '2026-12-03T11:20:00.000Z'), /SUBJECT_BINDING_MISMATCH/);
    await assert.rejects(registry.readCurrentReceipt({
      authentication: account(9999), subjectId: winnerSubject, now: claimTime,
    }), /IDENTITY_NOT_FOUND/);
    const afterRead = await registry.exportIdentityData({ authentication: winnerAuthentication, now: claimTime });
    assert.deepEqual(afterRead, beforeRead, '重新核验不改号码、版本、绑定和变更审计');
    assert.equal(Number((await pool.query('SELECT count(*) FROM tujimi_accounts')).rows[0].count), 100,
      '不存在账号的核验请求不创建新账号');

    const replay = await registry.execute({
      authentication: winnerAuthentication,
      command: {
        operation: 'claim',
        handle: 'shared_01',
        subjectId: winnerSubject,
        idempotencyKey: winnerKey,
      },
      now: '2026-12-03T11:02:00.000Z',
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.receipt, winner.result.value.receipt);

    const identicalConcurrent = await Promise.all(
      Array.from({ length: 25 }, () => registry.execute({
        authentication: account(102),
        command: {
          operation: 'claim',
          handle: 'idem_01',
          subjectId: 'subject-idempotent',
          idempotencyKey: 'idempotent-claim-000001',
        },
        now: '2026-12-03T11:02:30.000Z',
      })),
    );
    assert.equal(identicalConcurrent.filter((result) => !result.replayed).length, 1);
    assert.equal(identicalConcurrent.filter((result) => result.replayed).length, 24);
    assert.equal(new Set(identicalConcurrent.map((result) => result.receipt)).size, 1);
    const idempotentAudit = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM tujimi_identity_audit
       WHERE operation = 'claim' AND result = 'succeeded'
         AND request_id = 'idempotent-claim-000001'`,
    );
    assert.equal(Number(idempotentAudit.rows[0]?.count), 1);
    await assert.rejects(
      registry.execute({
        authentication: winnerAuthentication,
        command: {
          operation: 'claim',
          handle: 'different_01',
          subjectId: winnerSubject,
          idempotencyKey: winnerKey,
        },
        now: '2026-12-03T11:03:00.000Z',
      }),
      (error: unknown) => error instanceof TujimiIdentityRegistryError &&
        error.code === 'IDEMPOTENCY_CONFLICT',
    );

    const rename1 = await registry.execute({
      authentication: winnerAuthentication,
      command: {
        operation: 'rename',
        handle: 'winner_01',
        subjectId: winnerSubject,
        expectedBindingVersion: 1,
        idempotencyKey: 'rename-request-000001',
      },
      now: '2026-12-04T11:00:00.000Z',
    });
    const verifiedRename1 = await verifyTujimiIdReceipt({
      compactJwt: rename1.receipt,
      trustedPublicKeys: [keys.publicJwk],
      expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop',
      expectedSubjectId: winnerSubject,
      now: '2026-12-04T11:01:00.000Z',
    });
    assert.equal(verifiedRename1.bindingVersion, 2);
    await assert.rejects(
      registry.execute({
        authentication: winnerAuthentication,
        command: {
          operation: 'rename',
          handle: 'winner_02',
          subjectId: winnerSubject,
          expectedBindingVersion: 2,
          idempotencyKey: 'rename-request-000002',
        },
        now: '2026-12-05T11:00:00.000Z',
      }),
      (error: unknown) => error instanceof TujimiIdentityRegistryError &&
        error.code === 'RENAME_RATE_LIMITED',
    );

    const rename2 = await registry.execute({
      authentication: winnerAuthentication,
      command: {
        operation: 'rename',
        handle: 'winner_02',
        subjectId: winnerSubject,
        expectedBindingVersion: 2,
        idempotencyKey: 'rename-request-000003',
      },
      now: '2027-03-05T11:00:00.000Z',
    });
    assert.equal(rename2.replayed, false);
    await assert.rejects(
      registry.execute({
        authentication: winnerAuthentication,
        command: {
          operation: 'rename',
          handle: 'winner_03',
          subjectId: winnerSubject,
          expectedBindingVersion: 3,
          idempotencyKey: 'rename-request-000004',
        },
        now: '2027-06-04T11:00:00.000Z',
      }),
      (error: unknown) => error instanceof TujimiIdentityRegistryError &&
        error.code === 'RENAME_RATE_LIMITED',
    );

    await assert.rejects(
      registry.execute({
        authentication: account(100),
        command: {
          operation: 'claim',
          handle: 'winner_01',
          subjectId: 'subject-cooldown-before',
          idempotencyKey: 'cooldown-before-000001',
        },
        now: '2027-03-06T11:00:00.000Z',
      }),
      (error: unknown) => error instanceof TujimiIdentityRegistryError &&
        error.code === 'HANDLE_COOLDOWN',
    );
    const afterCooldown = await registry.execute({
      authentication: account(101),
      command: {
        operation: 'claim',
        handle: 'shared_01',
        subjectId: 'subject-cooldown-after',
        idempotencyKey: 'cooldown-after-000001',
      },
      now: '2027-06-03T11:00:01.000Z',
    });
    assert.equal(afterCooldown.replayed, false);

    const frozen = await registry.execute({
      authentication: winnerAuthentication,
      command: {
        operation: 'freeze',
        subjectId: winnerSubject,
        expectedBindingVersion: 3,
        idempotencyKey: 'freeze-request-000001',
      },
      now: '2027-06-05T11:00:00.000Z',
    });
    const verifiedFrozen = await verifyTujimiIdReceipt({
      compactJwt: frozen.receipt,
      trustedPublicKeys: [keys.publicJwk],
      expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop',
      expectedSubjectId: winnerSubject,
      now: '2027-06-05T11:01:00.000Z',
    });
    assert.equal(verifiedFrozen.status, 'frozen');
    assert.equal((await verifyRefresh(winnerSubject, '2027-07-02T11:00:00.000Z')).status, 'frozen');
    assert.equal(verifiedFrozen.bindingVersion, 4);

    await assert.rejects(
      registry.execute({
        authentication: winnerAuthentication,
        command: {
          operation: 'rebind',
          subjectId: 'subject-restored',
          expectedBindingVersion: 4,
          idempotencyKey: 'rebind-request-000001',
        },
        now: '2027-06-05T11:02:00.000Z',
      }),
      (error: unknown) => error instanceof TujimiIdentityRegistryError &&
        error.code === 'RECENT_STRONG_AUTH_REQUIRED',
    );
    const strongAuthentication = account(winner.index, {
      strong: true,
      authenticatedAt: '2027-06-05T11:03:00.000Z',
    });
    const rebound = await registry.execute({
      authentication: strongAuthentication,
      command: {
        operation: 'rebind',
        subjectId: 'subject-restored',
        expectedBindingVersion: 4,
        idempotencyKey: 'rebind-request-000002',
      },
      now: '2027-06-05T11:04:00.000Z',
    });
    const verifiedRebound = await verifyTujimiIdReceipt({
      compactJwt: rebound.receipt,
      trustedPublicKeys: [keys.publicJwk],
      expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop',
      expectedSubjectId: 'subject-restored',
      now: '2027-06-05T11:05:00.000Z',
    });
    assert.equal(verifiedRebound.status, 'frozen');
    await assert.rejects(verifyRefresh(winnerSubject, '2027-07-02T11:01:00.000Z'), /SUBJECT_BINDING_MISMATCH/);
    assert.equal(verifiedRebound.bindingVersion, 5);

    const recoveredAuthentication = account(winner.index, {
      strong: true,
      authenticatedAt: '2027-06-05T11:05:00.000Z',
    });
    const recovered = await registry.execute({
      authentication: recoveredAuthentication,
      command: {
        operation: 'recover',
        subjectId: 'subject-restored',
        expectedBindingVersion: 5,
        idempotencyKey: 'recover-request-000001',
      },
      now: '2027-06-05T11:06:00.000Z',
    });
    const verifiedRecovered = await verifyTujimiIdReceipt({
      compactJwt: recovered.receipt,
      trustedPublicKeys: [keys.publicJwk],
      expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop',
      expectedSubjectId: 'subject-restored',
      now: '2027-06-05T11:07:00.000Z',
    });
    assert.equal(verifiedRecovered.status, 'active');
    assert.equal(verifiedRecovered.bindingVersion, 6);
    await assert.rejects(
      registry.execute({
        authentication: recoveredAuthentication,
        command: {
          operation: 'recover',
          subjectId: 'subject-restored',
          expectedBindingVersion: 6,
          idempotencyKey: 'recover-request-000002',
        },
        now: '2027-06-05T11:07:30.000Z',
      }),
      (error: unknown) => error instanceof TujimiIdentityRegistryError &&
        error.code === 'CONTRACT_INVALID',
    );

    const exported = parseTujimiIdentityExport(await registry.exportIdentityData({
      authentication: recoveredAuthentication,
      now: '2027-06-05T11:08:00.000Z',
    }));
    assert.equal(exported.account.status, 'active');
    assert.equal(exported.subjectBindings.filter((binding) => binding.status === 'active').length, 1);
    assert.equal(exported.subjectBindings.at(-1)?.subjectId, 'subject-restored');
    assert.equal(JSON.stringify(exported).includes('otp'), false);
    assert.equal(JSON.stringify(exported).includes('token'), false);

    const activeShared = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM tujimi_handle_registry
       WHERE normalized_handle = 'shared_01' AND state = 'active'`,
    );
    assert.equal(Number(activeShared.rows[0]?.count), 1);
    const winningClaims = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM tujimi_identity_audit
       WHERE operation = 'claim' AND result = 'succeeded' AND request_id LIKE 'claim-request-%'`,
    );
    assert.equal(Number(winningClaims.rows[0]?.count), 1);

    const localProvider = await startLocalOidcProvider();
    try {
      const runtimeNow = new Date();
      const runtime = await resolveTujimiIdentityRegistryRuntime({
        TUJIMI_IDENTITY_REGISTRY_DATABASE_URL: databaseUrl,
        TUJIMI_IDENTITY_REGISTRY_OIDC_ISSUER: localProvider.issuer,
        TUJIMI_IDENTITY_REGISTRY_OIDC_AUDIENCE: 'tujimi-identity-registry',
        TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_URI: localProvider.jwksUri,
        TUJIMI_IDENTITY_REGISTRY_STRONG_AMR_VALUES: 'pwd,otp',
        TUJIMI_IDENTITY_REGISTRY_RECEIPT_ISSUER: 'https://identity.tujimi.example',
        TUJIMI_IDENTITY_REGISTRY_RECEIPT_AUDIENCE: 'digitalme-desktop',
        TUJIMI_IDENTITY_REGISTRY_RECEIPT_PRIVATE_JWK_JSON: JSON.stringify(keys.privateJwk),
      });
      assert.ok(runtime);
      const relay = createRelayServer({
        store: new MemoryRelayStore(),
        host: '127.0.0.1',
        port: 0,
        identityRegistry: runtime.gateway,
      });
      const address = await relay.start();
      try {
        const response = await fetch(
          `http://${address.host}:${address.port}/v1/tujimi-id/claims`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${localProvider.accessToken}`,
              'content-type': 'application/json',
              'idempotency-key': 'runtime-claim-000001',
            },
            body: JSON.stringify({ subject_id: 'subject-runtime-001', handle: 'runtime_01' }),
          },
        );
        assert.equal(response.status, 200);
        const body = await response.json() as { receipt?: string; replayed?: boolean };
        assert.equal(body.replayed, false);
        const verifiedRuntimeReceipt = await verifyTujimiIdReceipt({
          compactJwt: String(body.receipt || ''),
          trustedPublicKeys: [keys.publicJwk],
          expectedIssuer: 'https://identity.tujimi.example',
          expectedAudience: 'digitalme-desktop',
          expectedSubjectId: 'subject-runtime-001',
          now: new Date(runtimeNow.getTime() + 60_000).toISOString(),
        });
        assert.equal(verifiedRuntimeReceipt.handle, 'runtime_01');
      } finally {
        await new Promise<void>((resolve, reject) =>
          relay.server.close((error) => error ? reject(error) : resolve()),
        );
        await runtime.close();
      }
    } finally {
      await localProvider.close();
    }
  } finally {
    await pool.end();
  }
});
