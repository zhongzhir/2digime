import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type * as Jose from 'jose';
import { createAesGcmCipherAdapter } from '../../infrastructure/secret-store';
import type { ConsumerAccountOidcService } from '../consumer-account-oidc';
import { ConfiguredTujimiIdentityDesktopClient } from '../tujimi-identity-desktop';
import { TUJIMI_ID_RECEIPT_TYPE, verifyTujimiIdReceipt, verifyCachedTujimiIdReceipt } from '../tujimi-id-receipt';

type JoseModule = typeof Jose;
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

async function tempRoot(): Promise<string> {
  return fs.mkdtemp(path.join(tmpdir(), 'digitalme-b3-2c-'));
}

for (const scenario of [
  { name: '立即回调', loginSeconds: 0, registrySeconds: 0, futureSeconds: 0 },
  { name: '等待用户授权 65 秒', loginSeconds: 65, registrySeconds: 0, futureSeconds: 0 },
  { name: '登记请求等待 12 秒', loginSeconds: 0, registrySeconds: 12, futureSeconds: 0 },
  { name: '未来签发回执仍拒绝', loginSeconds: 0, registrySeconds: 0, futureSeconds: 45 },
  { name: '已有号码重新核验', loginSeconds: 0, registrySeconds: 0, futureSeconds: 0, refresh: true },
  { name: '登记结果丢失后登录恢复原号码', loginSeconds: 0, registrySeconds: 0, futureSeconds: 0, alreadyClaimed: true },
]) {
test(`B3.2C ${scenario.name}：核验当前时间、加密缓存且 token 不落盘`, async (t) => {
  const root = await tempRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const startTime = '2026-12-03T10:00:00.000Z';
  let currentTime = startTime;
  const callbackTime = new Date(Date.parse(startTime) + scenario.loginSeconds * 1000).toISOString();
  const responseTime = new Date(Date.parse(callbackTime) + scenario.registrySeconds * 1000).toISOString();
  const jose = await dynamicImport('jose');
  const pair = await jose.generateKeyPair('ES256', { extractable: true });
  const exported = await jose.exportJWK(pair.publicKey);
  const publicJwk: Jose.JWK = {
    ...exported,
    kid: 'desktop-receipt-2026-01',
    alg: 'ES256',
    use: 'sig',
  };
  const issuedAt = Date.parse(responseTime) / 1000 + scenario.futureSeconds;
  const receipt = await new jose.SignJWT({
    account_id: 'account_external_synthetic_001',
    handle: 'alice_01',
    normalized_handle: 'alice_01',
    status: 'active',
    subject_id: 'subject-b3-2c',
    binding_version: 1,
    operation: scenario.refresh || scenario.alreadyClaimed ? 'refresh' : 'claim',
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'desktop-receipt-2026-01', typ: TUJIMI_ID_RECEIPT_TYPE })
    .setIssuer('https://registry.example.test')
    .setAudience('digitalme-desktop')
    .setJti('receipt-b3-2c-001')
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 600)
    .sign(pair.privateKey);

  let registryCalls = 0;
  const config = {
    environment: 'development_sandbox' as const,
    provider: {
      id: 'auth0-owner-development-consumer',
      displayName: 'Auth0 合成账号开发沙箱',
      issuer: 'https://synthetic.us.auth0.com/',
      clientId: 'synthetic-native-client',
      redirectUri: 'http://127.0.0.1:43129/callback',
      scopes: ['openid', 'profile'],
      clientAuthentication: { method: 'none' as const },
      securityProfile: 'oidc-code-pkce' as const,
      allowLoopbackRedirect: true,
      audience: 'tujimi-identity-registry',
    },
    registry: {
      baseUrl: 'https://registry.example.test',
      expectedReceiptIssuer: 'https://registry.example.test',
      expectedReceiptAudience: 'digitalme-desktop',
      trustedReceiptPublicKeys: [publicJwk],
      fetchImpl: (async (url, init) => {
        registryCalls += 1;
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('authorization'), 'Bearer external-access-token-must-not-persist');
        if (scenario.alreadyClaimed && registryCalls === 1) {
          return new Response(JSON.stringify({ error: { code: 'HANDLE_ALREADY_CLAIMED' } }), { status: 409 });
        }
        if (scenario.refresh || scenario.alreadyClaimed) {
          assert.equal(init?.method, 'GET');
          assert.equal(new URL(String(url)).searchParams.get('subject_id'), 'subject-b3-2c');
          assert.equal(init?.body, undefined);
        } else {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          assert.deepEqual(body, { subject_id: 'subject-b3-2c', handle: 'alice_01' });
        }
        currentTime = responseTime;
        return new Response(JSON.stringify({ receipt }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    },
  };
  const oidc: Pick<ConsumerAccountOidcService, 'start' | 'completeWithAccessToken'> = {
    start: async (provider) => {
      assert.equal(provider.audience, 'tujimi-identity-registry');
      return 'https://synthetic.us.auth0.com/authorize?state=synthetic-state';
    },
    completeWithAccessToken: async ({ callbackUrl, now }) => {
      assert.match(callbackUrl, /code=synthetic-code/);
      assert.equal(now, callbackTime, 'OIDC 事务必须使用授权返回时的时间核验');
      return {
        authentication: {
          authority: 'external_oidc',
          providerId: 'auth0-owner-development-consumer',
          authenticationBinding: {
            issuer: 'https://synthetic.us.auth0.com/',
            subject: 'auth0|synthetic-user',
          },
          assurance: { amr: ['pwd'] },
          contact: { emailVerified: false, phoneVerified: false },
          grantedScopes: ['openid', 'profile'],
          verifiedAt: '2026-12-03T10:00:00.000Z',
        },
        accessToken: 'external-access-token-must-not-persist',
        accessTokenExpiresAt: '2026-12-03T10:10:00.000Z',
      };
    },
  };
  const cipher = createAesGcmCipherAdapter(Buffer.alloc(32, 41));
  const client = new ConfiguredTujimiIdentityDesktopClient(root, cipher, config, oidc, () => currentTime);
  t.after(() => client.close());
  if (scenario.name === '立即回调') {
    const canceled = await client.startLogin({ subjectId: 'subject-b3-2c', now: startTime });
    const waiting = client.finishLogin({ flowId: canceled.flowId, subjectId: 'subject-b3-2c', identity: { displayName: 'Alice' } });
    void waiting.catch(() => undefined);
    await client.cancelLogin({ flowId: canceled.flowId, subjectId: 'subject-b3-2c' });
    await assert.rejects(waiting, /已取消/);
    assert.equal(registryCalls, 0);
    const complete = oidc.completeWithAccessToken;
    let resume!: () => void;
    let entered!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const exchanging = new Promise<void>(resolve => { entered = resolve; });
    oidc.completeWithAccessToken = async input => { entered(); await paused; return complete(input); };
    const late = await client.startLogin({ subjectId: 'subject-b3-2c', now: startTime });
    const lateResult = client.finishLogin({ flowId: late.flowId, subjectId: 'subject-b3-2c', identity: { displayName: 'Alice' } });
    void lateResult.catch(() => undefined);
    const response = await fetch('http://127.0.0.1:43129/callback?code=synthetic-code&state=synthetic-state', { headers: { connection: 'close' } });
    await response.text();
    await exchanging;
    await client.cancelLogin({ flowId: late.flowId, subjectId: 'subject-b3-2c' });
    const replacement = await client.startLogin({ subjectId: 'subject-b3-2c', now: startTime });
    resume();
    await assert.rejects(lateResult, /已取消/);
    assert.equal(registryCalls, 0, '取消后迟到的 token 不得发起登记');
    await client.cancelLogin({ flowId: replacement.flowId, subjectId: 'subject-b3-2c' });
    oidc.completeWithAccessToken = complete;
  }
  const started = await client.startLogin({
    subjectId: 'subject-b3-2c',
    ...(scenario.refresh ? {} : { handle: ' Alice_01 ' }),
    now: '2026-12-03T10:00:00.000Z',
  });
  assert.match(started.authorizationUrl, /^https:\/\/synthetic\.us\.auth0\.com\/authorize/);
  // 与真实 IPC 一致：先开始等待回调，再模拟人操作和网络时间推进。
  const finishing = client.finishLogin({
    flowId: started.flowId,
    subjectId: 'subject-b3-2c',
    identity: { displayName: 'Alice' },
  });
  void finishing.catch(() => undefined);
  currentTime = callbackTime;
  const callback = await fetch('http://127.0.0.1:43129/callback?code=synthetic-code&state=synthetic-state', {
    headers: { connection: 'close' },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(callback.status, 200);
  assert.match(await callback.text(), /已收到登录回调.*查看开通结果/);
  const receiptInput = {
    compactJwt: receipt, trustedPublicKeys: [publicJwk],
    expectedIssuer: config.registry.expectedReceiptIssuer,
    expectedAudience: config.registry.expectedReceiptAudience,
    expectedSubjectId: 'subject-b3-2c', now: currentTime,
  };
  if (scenario.futureSeconds) {
    await assert.rejects(finishing, /CONTRACT_INVALID/);
    await assert.rejects(verifyCachedTujimiIdReceipt(receiptInput), /有效期超出/);
    await assert.rejects(fs.access(path.join(root, 'identity', 'tujimi-id-receipt.v1.json')));
    return;
  }
  const layers = await finishing;
  assert.equal(layers.tujimiId.status, 'active');
  assert.equal(layers.tujimiId.status === 'active' && layers.tujimiId.value, 'alice_01');
  assert.equal(registryCalls, scenario.alreadyClaimed ? 2 : 1);

  const stored = await fs.readFile(path.join(root, 'identity', 'tujimi-id-receipt.v1.json'), 'utf8');
  assert.doesNotMatch(stored, /external-access-token-must-not-persist/);
  assert.doesNotMatch(stored, /account_external_synthetic_001|alice_01/);

  const reopened = new ConfiguredTujimiIdentityDesktopClient(root, cipher, config, oidc);
  const projected = await reopened.project({
    subjectId: 'subject-b3-2c',
    identity: { displayName: 'Alice' },
    now: '2026-12-03T10:02:00.000Z',
  });
  assert.equal(projected.tujimiId.status, 'active');
  const expiredTime = '2026-12-03T10:20:00.000Z';
  const expired = await reopened.project({
    subjectId: 'subject-b3-2c', identity: { displayName: 'Alice' }, now: expiredTime,
  });
  assert.equal(expired.tujimiId.status, 'last_verified');
  assert.equal(expired.tujimiId.searchable, false);
  assert.equal(expired.tujimiId.status === 'last_verified' && expired.tujimiId.value, 'alice_01');
  await fs.access(path.join(root, 'identity', 'tujimi-id-receipt.v1.json'));
  await assert.rejects(verifyTujimiIdReceipt({ ...receiptInput, now: expiredTime }), /exp/);
  await assert.rejects(verifyCachedTujimiIdReceipt({
    ...receiptInput, now: expiredTime, expectedSubjectId: 'another-subject',
  }), /Subject 不匹配/);
  const parts = receipt.split('.');
  parts[2] = (parts[2]![0] === 'a' ? 'b' : 'a') + parts[2]!.slice(1);
  await assert.rejects(verifyCachedTujimiIdReceipt({
    ...receiptInput, now: expiredTime, compactJwt: parts.join('.'),
  }), /signature/);
  await reopened.close();
});
}
