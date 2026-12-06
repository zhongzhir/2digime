import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as Jose from 'jose';
import {
  JwkSetConsumerAccessTokenVerifier,
  type ConsumerAccessTokenVerifier,
  type VerifiedRegistryAccountAuthentication,
} from '../tujimi-identity-registry-auth';
import {
  createTujimiIdentityRegistryHttpGateway,
} from '../tujimi-identity-registry-http';
import { resolveTujimiIdentityRegistryRuntime } from '../tujimi-identity-registry-runtime';
import type {
  RegistryCommandResult,
  TujimiIdentityRegistryService,
} from '../tujimi-identity-registry-postgres';
import { createRelayServer, type RelayStore } from '../server';
import type { TujimiIdentityRegistryCommand } from '../../identity/tujimi-identity-registry';

type JoseModule = typeof Jose;
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

async function signingFixture(): Promise<{
  publicJwk: Jose.JWK;
  privateKey: Awaited<ReturnType<JoseModule['generateKeyPair']>>['privateKey'];
}> {
  const jose = await dynamicImport('jose');
  const pair = await jose.generateKeyPair('ES256', { extractable: true });
  const publicJwk = await jose.exportJWK(pair.publicKey);
  return {
    publicJwk: { ...publicJwk, alg: 'ES256', use: 'sig', kid: 'ciam-key-01' },
    privateKey: pair.privateKey,
  };
}

test('B3.2B Relay 只接受面向登记服务的签名 access token，并机械投影强认证', async () => {
  const fixture = await signingFixture();
  const jose = await dynamicImport('jose');
  const issuedAt = Date.parse('2026-12-03T10:00:00.000Z') / 1000;
  const token = await new jose.SignJWT({
    amr: ['pwd', 'otp'],
    acr: 'urn:test:loa:2',
    auth_time: issuedAt,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'ciam-key-01', typ: 'at+jwt' })
    .setIssuer('https://accounts.example.test')
    .setAudience('tujimi-identity-registry')
    .setSubject('consumer-001')
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 600)
    .sign(fixture.privateKey);
  const verifier = new JwkSetConsumerAccessTokenVerifier({
    trustedPublicKeys: [fixture.publicJwk],
    expectedIssuer: 'https://accounts.example.test',
    expectedAudience: 'tujimi-identity-registry',
    strongAuthenticationAcrValues: ['urn:test:loa:2'],
    strongAuthenticationAmrValues: ['pwd', 'otp'],
  });
  const verified = await verifier.verify(token, '2026-12-03T10:01:00.000Z');
  assert.deepEqual(verified, {
    issuer: 'https://accounts.example.test',
    subject: 'consumer-001',
    acr: 'urn:test:loa:2',
    amr: ['otp', 'pwd'],
    authenticatedAt: '2026-12-03T10:00:00.000Z',
    strongAuthentication: true,
  });
  const wrongAudience = new JwkSetConsumerAccessTokenVerifier({
    trustedPublicKeys: [fixture.publicJwk],
    expectedIssuer: 'https://accounts.example.test',
    expectedAudience: 'another-service',
  });
  await assert.rejects(wrongAudience.verify(token, '2026-12-03T10:01:00.000Z'));
  assert.throws(() => new JwkSetConsumerAccessTokenVerifier({
    trustedJwksUri: 'http://identity.example.test/.well-known/jwks.json',
    expectedIssuer: 'https://accounts.example.test',
    expectedAudience: 'tujimi-identity-registry',
  }), /HTTPS/);
});

test('B3.2B 登记 runtime 无配置保持关闭，部分配置则拒绝 Relay 带病启动', async () => {
  assert.equal(await resolveTujimiIdentityRegistryRuntime({}), undefined);
  await assert.rejects(
    resolveTujimiIdentityRegistryRuntime({
      TUJIMI_IDENTITY_REGISTRY_DATABASE_URL:
        'postgresql://test:test@127.0.0.1:5432/tujimi_b32b_test',
    }),
    /TUJIMI_IDENTITY_REGISTRY_OIDC_ISSUER/,
  );
});

class MemoryRelayStore implements RelayStore {
  async putIfAbsent(): Promise<{ inserted: boolean }> { return { inserted: true }; }
  async listForRecipient(): Promise<[]> { return []; }
  async ack(): Promise<{ ok: boolean }> { return { ok: false }; }
  async purgeExpired(): Promise<number> { return 0; }
}

test('B3.2B 登记命令挂载既有 Relay，拒绝客户端 account_id 并保留稳定错误', async () => {
  const authentication: VerifiedRegistryAccountAuthentication = {
    issuer: 'https://accounts.example.test',
    subject: 'consumer-001',
    amr: ['pwd'],
    strongAuthentication: false,
  };
  const accessTokens: ConsumerAccessTokenVerifier = {
    verify: async (token) => {
      if (token !== 'valid-test-token') throw new Error('invalid token detail');
      return authentication;
    },
  };
  const commands: TujimiIdentityRegistryCommand[] = [];
  const registry: TujimiIdentityRegistryService = {
    readCurrentReceipt: async () => ({ receipt: 'signed.refresh.fixture' }),
    execute: async ({ command }): Promise<RegistryCommandResult> => {
      commands.push(command);
      if ('handle' in command && command.handle === 'crash_01') {
        throw new Error('database connection detail');
      }
      return { receipt: 'signed.receipt.fixture', replayed: false };
    },
    exportIdentityData: async () => ({
      schema_version: 1,
      exported_at: '2026-12-03T10:02:00.000Z',
      account: {},
      auth_bindings: [],
      handle_history: [],
      subject_bindings: [],
      audit_events: [],
    }),
  };
  const gateway = createTujimiIdentityRegistryHttpGateway({
    registry,
    accessTokens,
    now: () => '2026-12-03T10:02:00.000Z',
  });
  const relay = createRelayServer({
    store: new MemoryRelayStore(),
    host: '127.0.0.1',
    port: 0,
    identityRegistry: gateway,
  });
  const address = await relay.start();
  const base = `http://${address.host}:${address.port}`;
  try {
    const health = await fetch(`${base}/health`).then((response) => response.json()) as {
      identityRegistry?: boolean;
    };
    assert.equal(health.identityRegistry, true);
    const current = await fetch(`${base}/v1/tujimi-id/current?subject_id=subject-a`, {
      headers: { authorization: 'Bearer valid-test-token' },
    });
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), { receipt: 'signed.refresh.fixture' });
    assert.equal((await fetch(`${base}/v1/tujimi-id/current?subject_id=subject-a`)).status, 401);
    assert.equal((await fetch(`${base}/v1/tujimi-id/current?subject_id=subject-a&account_id=forged`, {
      headers: { authorization: 'Bearer valid-test-token' },
    })).status, 400);
    assert.equal(commands.length, 0, '重新核验不能变成登记写命令');
    const claimed = await fetch(`${base}/v1/tujimi-id/claims`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer valid-test-token',
        'content-type': 'application/json',
        'idempotency-key': 'claim-request-000001',
      },
      body: JSON.stringify({ subject_id: 'subject-a', handle: 'alice_01' }),
    });
    assert.equal(claimed.status, 200);
    assert.deepEqual(await claimed.json(), {
      receipt: 'signed.receipt.fixture',
      replayed: false,
    });
    assert.deepEqual(commands[0], {
      operation: 'claim',
      idempotencyKey: 'claim-request-000001',
      subjectId: 'subject-a',
      handle: 'alice_01',
    });

    const forgedAccount = await fetch(`${base}/v1/tujimi-id/claims`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer valid-test-token',
        'content-type': 'application/json',
        'idempotency-key': 'claim-request-000002',
      },
      body: JSON.stringify({
        account_id: 'forged-account',
        subject_id: 'subject-b',
        handle: 'alice_02',
      }),
    });
    assert.equal(forgedAccount.status, 400);
    const error = await forgedAccount.json() as {
      error?: { code?: string; request_id?: string };
    };
    assert.equal(error.error?.code, 'CONTRACT_INVALID');
    assert.equal(typeof error.error?.request_id, 'string');
    assert.equal(commands.length, 1);

    const invalidToken = await fetch(`${base}/v1/tujimi-id/claims`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer invalid-test-token',
        'content-type': 'application/json',
        'idempotency-key': 'claim-request-000003',
      },
      body: JSON.stringify({ subject_id: 'subject-c', handle: 'alice_03' }),
    });
    assert.equal(invalidToken.status, 401);
    assert.equal(JSON.stringify(await invalidToken.json()).includes('invalid token detail'), false);

    const unavailable = await fetch(`${base}/v1/tujimi-id/claims`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer valid-test-token',
        'content-type': 'application/json',
        'idempotency-key': 'claim-request-000004',
      },
      body: JSON.stringify({ subject_id: 'subject-d', handle: 'crash_01' }),
    });
    assert.equal(unavailable.status, 503);
    const unavailableBody = JSON.stringify(await unavailable.json());
    assert.equal(unavailableBody.includes('database connection detail'), false);
    assert.equal(unavailableBody.includes('SERVICE_UNAVAILABLE'), true);
  } finally {
    await new Promise<void>((resolve, reject) =>
      relay.server.close((error) => error ? reject(error) : resolve()),
    );
  }
});
