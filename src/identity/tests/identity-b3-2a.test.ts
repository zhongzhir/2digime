import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type * as Jose from 'jose';
import { createAesGcmCipherAdapter } from '../../infrastructure/secret-store';
import {
  ConsumerAccountOidcService,
  consumerAccountProviderFingerprint,
  type ConsumerAccountOidcProvider,
  validateConsumerAccountProvider,
} from '../consumer-account-oidc';
import { projectIdentityLayers } from '../identity-layers';
import type {
  AuthorizationStart,
  InstitutionOidcAdapter,
} from '../openid-client-adapter';
import {
  TUJIMI_ID_RECEIPT_TYPE,
  normalizeTujimiId,
  validateTujimiId,
  verifyTujimiIdReceipt,
} from '../tujimi-id-receipt';
import {
  TujimiIdentityRegistryError,
  TujimiIdentityRegistryHttpClient,
} from '../tujimi-identity-registry';
import type {
  InstitutionIdentityProvider,
  OidcAuthorizationTransaction,
  VerifiedFederatedIdentity,
} from '../types';

type JoseModule = typeof Jose;
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

async function tempRoot(): Promise<string> {
  return fs.mkdtemp(path.join(tmpdir(), 'digitalme-consumer-identity-'));
}

const consumerProvider: ConsumerAccountOidcProvider = {
  id: 'consumer-ciam-dev',
  displayName: 'Consumer CIAM Dev',
  issuer: 'https://accounts.example.test',
  clientId: 'digitalme-native',
  redirectUri: 'http://127.0.0.1:43119/account/callback',
  scopes: ['openid', 'email', 'phone'],
  clientAuthentication: { method: 'none' },
  securityProfile: 'oidc-code-pkce',
  allowLoopbackRedirect: true,
};

class ConsumerProtocolFixture implements InstitutionOidcAdapter {
  readonly state = 'consumer-state-with-test-entropy-0001';
  completeCalls = 0;

  async startAuthorization(
    provider: InstitutionIdentityProvider,
    now: string,
  ): Promise<AuthorizationStart> {
    const transaction: OidcAuthorizationTransaction = {
      providerId: provider.id,
      providerFingerprint: consumerAccountProviderFingerprint(consumerProvider),
      state: this.state,
      nonce: 'consumer-nonce-with-test-entropy-0001',
      codeVerifier: 'consumer-verifier-with-test-entropy-0001',
      redirectUri: provider.redirectUri,
      createdAt: now,
      expiresAt: new Date(Date.parse(now) + 600_000).toISOString(),
    };
    return {
      authorizationUrl: `${provider.issuer}/authorize?state=${this.state}`,
      transaction,
    };
  }

  async completeAuthorization(input: {
    provider: InstitutionIdentityProvider;
    callbackUrl: string;
    transaction: OidcAuthorizationTransaction;
    verifiedAt: string;
  }): Promise<VerifiedFederatedIdentity> {
    this.completeCalls += 1;
    assert.equal(new URL(input.callbackUrl).searchParams.get('state'), input.transaction.state);
    return {
      providerId: input.provider.id,
      issuer: input.provider.issuer,
      subject: 'ciam-user-001',
      acr: 'urn:test:loa:2',
      amr: ['pwd', 'otp'],
      authenticatedAt: input.verifiedAt,
      email: 'person@example.com',
      emailVerified: true,
      phoneNumber: '+8613800138000',
      phoneNumberVerified: true,
      grantedScopes: input.provider.scopes,
      verifiedAt: input.verifiedAt,
    };
  }
}

test('B3.2A 消费账号 OIDC 复用协议适配器，但拒绝 Native client secret', () => {
  assert.doesNotThrow(() => validateConsumerAccountProvider(consumerProvider));
  assert.throws(
    () => validateConsumerAccountProvider({
      ...consumerProvider,
      clientAuthentication: {
        method: 'client_secret_basic',
        clientSecret: 'must-not-enter-desktop',
      },
    } as unknown as ConsumerAccountOidcProvider),
    /无客户端密钥/,
  );
});

test('B3.2A 消费账号事务加密且单次，只返回登录绑定和脱敏联系方式', async () => {
  const root = await tempRoot();
  const fixture = new ConsumerProtocolFixture();
  const service = new ConsumerAccountOidcService(
    root,
    createAesGcmCipherAdapter(Buffer.alloc(32, 31)),
    fixture,
  );
  const now = '2026-12-03T03:00:00.000Z';
  await service.start(consumerProvider, now);
  const transactionFile = await fs.readFile(
    path.join(root, 'identity', 'consumer-oidc-transactions.v1.json'),
    'utf8',
  );
  assert.doesNotMatch(transactionFile, /consumer-state|consumer-verifier|consumer-nonce/);

  const callbackUrl = `${consumerProvider.redirectUri}?code=test-code&state=${fixture.state}`;
  const authentication = await service.complete({
    provider: consumerProvider,
    callbackUrl,
    now,
  });
  assert.deepEqual(authentication.authenticationBinding, {
    issuer: consumerProvider.issuer,
    subject: 'ciam-user-001',
  });
  assert.deepEqual(authentication.contact, {
    emailHint: 'p***@example.com',
    emailVerified: true,
    phoneHint: '***8000',
    phoneVerified: true,
  });
  assert.equal('accountId' in authentication, false);
  assert.doesNotMatch(JSON.stringify(authentication), /person@example\.com|13800138000/);
  await assert.rejects(
    service.complete({ provider: consumerProvider, callbackUrl, now }),
    /已使用、已过期/,
  );
  assert.equal(fixture.completeCalls, 1);
});

interface ReceiptFixture {
  publicJwk: Jose.JWK;
  privateKey: Awaited<ReturnType<JoseModule['generateKeyPair']>>['privateKey'];
}

async function receiptFixture(): Promise<ReceiptFixture> {
  const jose = await dynamicImport('jose');
  const pair = await jose.generateKeyPair('ES256', { extractable: true });
  const exported = await jose.exportJWK(pair.publicKey);
  return {
    publicJwk: { ...exported, kid: 'receipt-key-2026-01', alg: 'ES256', use: 'sig' },
    privateKey: pair.privateKey,
  };
}

async function signReceipt(input: {
  fixture: ReceiptFixture;
  nowSeconds: number;
  subjectId?: string;
  status?: 'active' | 'frozen';
  operation?: 'claim' | 'rename' | 'freeze' | 'recover' | 'rebind';
  bindingVersion?: number;
  ttlSeconds?: number;
}): Promise<string> {
  const jose = await dynamicImport('jose');
  return new jose.SignJWT({
    account_id: 'account_01HZZZZZZZZZZZZZZZZZZZZZZZ',
    handle: 'alice_01',
    normalized_handle: 'alice_01',
    status: input.status || 'active',
    subject_id: input.subjectId || 'subject-a',
    binding_version: input.bindingVersion || 1,
    operation: input.operation || 'claim',
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'receipt-key-2026-01', typ: TUJIMI_ID_RECEIPT_TYPE })
    .setIssuer('https://identity.tujimi.example')
    .setAudience('digitalme-desktop')
    .setJti(`receipt-${input.nowSeconds}-${input.operation || 'claim'}`)
    .setIssuedAt(input.nowSeconds)
    .setExpirationTime(input.nowSeconds + (input.ttlSeconds || 600))
    .sign(input.fixture.privateKey);
}

test('B3.2A 号码规范化只产生首版 ASCII 兔机米号', () => {
  assert.equal(normalizeTujimiId('  Alice_01  '), 'alice_01');
  assert.equal(validateTujimiId('  Alice_01  '), 'alice_01');
  assert.throws(() => validateTujimiId('张三'), /4–20/);
  assert.throws(() => validateTujimiId('1alice'), /4–20/);
  assert.throws(() => validateTujimiId('abc'), /4–20/);
});

test('B3.2A 只有有效服务签名回执才能投影为可搜索的 active 兔机米号', async () => {
  const fixture = await receiptFixture();
  const issuedAt = Date.parse('2026-12-03T04:00:00.000Z') / 1000;
  const compactJwt = await signReceipt({ fixture, nowSeconds: issuedAt });
  const verified = await verifyTujimiIdReceipt({
    compactJwt,
    trustedPublicKeys: [fixture.publicJwk],
    expectedIssuer: 'https://identity.tujimi.example',
    expectedAudience: 'digitalme-desktop',
    expectedSubjectId: 'subject-a',
    now: '2026-12-03T04:01:00.000Z',
  });
  const layers = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: { displayName: 'Alice' },
    tujimiIdReceipt: verified,
    now: '2026-12-03T04:02:00.000Z',
  });
  assert.deepEqual(layers.tujimiId, {
    status: 'active',
    value: 'alice_01',
    authority: 'tujimi_identity_service',
    visibility: 'public',
    uniqueness: 'service_enforced',
    searchable: true,
    receipt: {
      issuer: 'https://identity.tujimi.example',
      bindingVersion: 1,
      verifiedAt: '2026-12-03T04:01:00.000Z',
      expiresAt: '2026-12-03T04:10:00.000Z',
    },
  });
  assert.equal('accountId' in layers.tujimiId, false);
  assert.throws(
    () => projectIdentityLayers({
      subjectId: 'subject-a',
      identity: { displayName: 'Alice' },
      tujimiIdReceipt: { ...verified } as unknown as typeof verified,
      now: '2026-12-03T04:02:00.000Z',
    }),
    /必须来自已核验/,
  );
});

test('B3.2A 冻结号不可搜索；过期缓存只能投影为 last_verified', async () => {
  const fixture = await receiptFixture();
  const issuedAt = Date.parse('2026-12-03T05:00:00.000Z') / 1000;
  const compactJwt = await signReceipt({
    fixture,
    nowSeconds: issuedAt,
    status: 'frozen',
    operation: 'freeze',
    bindingVersion: 2,
  });
  const verified = await verifyTujimiIdReceipt({
    compactJwt,
    trustedPublicKeys: [fixture.publicJwk],
    expectedIssuer: 'https://identity.tujimi.example',
    expectedAudience: 'digitalme-desktop',
    expectedSubjectId: 'subject-a',
    now: '2026-12-03T05:01:00.000Z',
  });
  const current = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: { displayName: 'Alice' },
    tujimiIdReceipt: verified,
    now: '2026-12-03T05:02:00.000Z',
  });
  assert.equal(current.tujimiId.status, 'frozen');
  assert.equal(current.tujimiId.searchable, false);
  const stale = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: { displayName: 'Alice' },
    tujimiIdReceipt: verified,
    now: '2026-12-03T05:11:00.000Z',
  });
  assert.equal(stale.tujimiId.status, 'last_verified');
  assert.equal(stale.tujimiId.searchable, false);
  assert.equal(stale.tujimiId.status === 'last_verified' && stale.tujimiId.lastStatus, 'frozen');
});

test('B3.2A 回执拒绝篡改、错误 Subject、过长有效期和私钥材料', async () => {
  const fixture = await receiptFixture();
  const issuedAt = Date.parse('2026-12-03T06:00:00.000Z') / 1000;
  const compactJwt = await signReceipt({ fixture, nowSeconds: issuedAt });
  const verify = (jwt: string, keys: Jose.JWK[] = [fixture.publicJwk], subjectId = 'subject-a') =>
    verifyTujimiIdReceipt({
      compactJwt: jwt,
      trustedPublicKeys: keys,
      expectedIssuer: 'https://identity.tujimi.example',
      expectedAudience: 'digitalme-desktop',
      expectedSubjectId: subjectId,
      now: '2026-12-03T06:01:00.000Z',
    });
  const parts = compactJwt.split('.');
  const signature = parts[2] || '';
  const tamperAt = Math.floor(signature.length / 2);
  const tamperedSignature = `${signature.slice(0, tamperAt)}${signature[tamperAt] === 'a' ? 'b' : 'a'}${signature.slice(tamperAt + 1)}`;
  await assert.rejects(verify(`${parts[0]}.${parts[1]}.${tamperedSignature}`));
  await assert.rejects(verify(compactJwt, [fixture.publicJwk], 'subject-b'), /Subject 不匹配/);
  await assert.rejects(
    verify(await signReceipt({ fixture, nowSeconds: issuedAt, ttlSeconds: 901 })),
    /有效期超出/,
  );
  await assert.rejects(
    verify(compactJwt, [{ ...fixture.publicJwk, d: 'private-material-must-not-enter-config' }]),
    /只接受.*公钥/,
  );
});

test('B3.2A 登记 HTTP 合同不提交 account_id，并只返回已核验回执', async () => {
  const fixture = await receiptFixture();
  const issuedAt = Date.parse('2026-12-03T07:00:00.000Z') / 1000;
  const compactJwt = await signReceipt({ fixture, nowSeconds: issuedAt });
  let requestBody: Record<string, unknown> | null = null;
  const client = new TujimiIdentityRegistryHttpClient({
    baseUrl: 'https://identity.tujimi.example',
    expectedReceiptIssuer: 'https://identity.tujimi.example',
    expectedReceiptAudience: 'digitalme-desktop',
    trustedReceiptPublicKeys: [fixture.publicJwk],
    authorization: { accessToken: async () => 'short-lived-account-token' },
    fetchImpl: (async (url, init) => {
      assert.equal(String(url), 'https://identity.tujimi.example/v1/tujimi-id/claims');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('authorization'), 'Bearer short-lived-account-token');
      assert.equal(headers.get('idempotency-key'), 'claim-request-000001');
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ receipt: compactJwt }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  const verified = await client.execute({
    operation: 'claim',
    handle: ' Alice_01 ',
    subjectId: 'subject-a',
    idempotencyKey: 'claim-request-000001',
  }, '2026-12-03T07:01:00.000Z');
  assert.deepEqual(requestBody, { subject_id: 'subject-a', handle: 'alice_01' });
  assert.equal(requestBody && 'account_id' in requestBody, false);
  assert.equal(verified.accountId, 'account_01HZZZZZZZZZZZZZZZZZZZZZZZ');
});

test('B3.2A 登记错误使用稳定代码，不回传服务端敏感 message', async () => {
  const fixture = await receiptFixture();
  const client = new TujimiIdentityRegistryHttpClient({
    baseUrl: 'https://identity.tujimi.example',
    expectedReceiptIssuer: 'https://identity.tujimi.example',
    expectedReceiptAudience: 'digitalme-desktop',
    trustedReceiptPublicKeys: [fixture.publicJwk],
    authorization: { accessToken: async () => 'short-lived-account-token' },
    fetchImpl: (async () => new Response(JSON.stringify({
      error: {
        code: 'HANDLE_TAKEN',
        message: 'internal database detail must not escape',
        request_id: 'request-safe-01',
        retryable: false,
      },
    }), { status: 409 })) as typeof fetch,
  });
  await assert.rejects(
    client.execute({
      operation: 'claim',
      handle: 'alice_01',
      subjectId: 'subject-a',
      idempotencyKey: 'claim-request-000002',
    }, '2026-12-03T08:00:00.000Z'),
    (error: unknown) => {
      assert.ok(error instanceof TujimiIdentityRegistryError);
      assert.equal(error.code, 'HANDLE_TAKEN');
      assert.equal(error.requestId, 'request-safe-01');
      assert.doesNotMatch(error.message, /database detail/);
      return true;
    },
  );
});

test('B3.2A 身份审计导出有版本、可携带，且不能夹带 token、联系方式或 Digital Self', async () => {
  const fixture = await receiptFixture();
  const exported = {
    schema_version: 1,
    exported_at: '2026-12-03T09:00:00.000Z',
    account: {
      account_id: 'account_01HZZZZZZZZZZZZZZZZZZZZZZZ',
      status: 'active',
      created_at: '2026-12-03T07:00:00.000Z',
    },
    auth_bindings: [{
      issuer: 'https://accounts.example.test',
      subject: 'ciam-user-001',
      verified_at: '2026-12-03T07:00:00.000Z',
    }],
    handle_history: [{
      handle: 'alice_01',
      normalized_handle: 'alice_01',
      status: 'active',
      valid_from: '2026-12-03T07:01:00.000Z',
    }],
    subject_bindings: [{
      subject_id: 'subject-a',
      binding_version: 1,
      status: 'active',
      bound_at: '2026-12-03T07:01:00.000Z',
    }],
    audit_events: [{
      event_id: 'event-001',
      operation: 'claim',
      result: 'succeeded',
      at: '2026-12-03T07:01:00.000Z',
      request_id: 'claim-request-000001',
    }],
  };
  const responses = [exported, { ...exported, refresh_token: 'must-not-export' }];
  const client = new TujimiIdentityRegistryHttpClient({
    baseUrl: 'https://identity.tujimi.example',
    expectedReceiptIssuer: 'https://identity.tujimi.example',
    expectedReceiptAudience: 'digitalme-desktop',
    trustedReceiptPublicKeys: [fixture.publicJwk],
    authorization: { accessToken: async () => 'short-lived-account-token' },
    fetchImpl: (async (url, init) => {
      assert.equal(String(url), 'https://identity.tujimi.example/v1/tujimi-identity/export');
      assert.equal(init?.method, 'GET');
      const next = responses.shift();
      return new Response(JSON.stringify(next), { status: 200 });
    }) as typeof fetch,
  });
  const parsed = await client.exportIdentityData();
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.account.accountId, 'account_01HZZZZZZZZZZZZZZZZZZZZZZZ');
  assert.equal(parsed.handleHistory[0]?.handle, 'alice_01');
  assert.equal(JSON.stringify(parsed).includes('short-lived-account-token'), false);
  await assert.rejects(
    client.exportIdentityData(),
    (error: unknown) => error instanceof TujimiIdentityRegistryError &&
      error.code === 'CONTRACT_INVALID',
  );
});
