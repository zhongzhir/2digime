'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = require('urllib');
const { SANDBOX_GATEWAY, SANDBOX_ORIGIN, validateSandboxConfig, createSandboxPreflight } = require('./alipay-sandbox.cjs');

const appKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const providerKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = key => key.export({ format: 'pem', type: 'spki' });
const config = {
  schemaVersion: 'alipay-sandbox-config/1', environment: 'sandbox', appId: '2021000000000001', sellerId: '2088000000000001',
  gateway: SANDBOX_GATEWAY, applicationPublicKey: pem(appKeys.publicKey), alipayPublicKey: pem(providerKeys.publicKey),
  privateKeyRef: 'payment.alipay.sandbox.2021000000000001.privateKey', notifyUrl: null, returnUrl: null,
};
const secrets = { get: async ref => {
  assert.equal(ref, config.privateKeyRef);
  return appKeys.privateKey.export({ format: 'pem', type: 'pkcs8' });
} };
function signedResponse(data, key = providerKeys.privateKey) {
  const body = JSON.stringify(data);
  return `{"alipay_trade_query_response":${body},"sign":"${crypto.sign('RSA-SHA256', Buffer.from(body), key).toString('base64')}"}`;
}
function notification(patch = {}) {
  const body = { app_id: config.appId, seller_id: config.sellerId, out_trade_no: 'test-only',
    trade_status: 'TRADE_SUCCESS', total_amount: '1.00', ...patch };
  const content = Object.keys(body).sort().map(k => `${k}=${body[k]}`).join('&');
  return { ...body, sign_type: 'RSA2', sign: crypto.sign('RSA-SHA256', Buffer.from(content), providerKeys.privateKey).toString('base64') };
}
async function transport(t) {
  const original = getGlobalDispatcher(); const mock = new MockAgent(); mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => { setGlobalDispatcher(original); await mock.close(); });
  return mock;
}

test('public config and private key are distinct; SDK remains merchant-only and read-only', async () => {
  const client = await createSandboxPreflight(config, secrets);
  assert.equal(client.summary.paymentReady, false);
  assert.equal(client.summary.realName, 'not_verified');
  assert.equal(client.summary.callbacks.notification, 'missing');
  assert.deepEqual(Object.keys(client).sort(), ['probe', 'summary', 'verifyNotificationSignature']);
  assert.ok(!JSON.stringify(client).includes('PRIVATE KEY'));
  assert.ok(Object.isFrozen(validateSandboxConfig(config)));
});

test('production, deceptive, HTTP, partial and unknown config is rejected before reading secrets', async () => {
  let reads = 0;
  for (const patch of [
    { gateway: 'https://openapi.alipay.com/gateway.do' }, { gateway: SANDBOX_GATEWAY + '?gateway=production' },
    { gateway: SANDBOX_GATEWAY.replace('https:', 'http:') }, { gateway: 'https://openapi-sandbox.dl.alipaydev.com.evil.test/gateway.do' },
    { environment: 'production' }, { endpoint: 'https://openapi.alipay.com' },
    { privateKeyRef: 'payment.alipay.live.key' }, { appId: '' }, { alipayPublicKey: '' },
    { alipayPublicKey: config.applicationPublicKey }, { notifyUrl: 'http://127.0.0.1/notify' },
    { returnUrl: 'https://user:secret@example.test/return' },
  ]) await assert.rejects(createSandboxPreflight({ ...config, ...patch }, { get: async () => { reads++; } }));
  assert.equal(reads, 0);
});

test('missing, unreadable and wrong application keys fail without leaking secret data', async () => {
  await assert.rejects(createSandboxPreflight(config, { get: async () => null }), /secret_unavailable/);
  await assert.rejects(createSandboxPreflight(config, { get: async () => { throw new Error('SECRET-MARKER'); } }), /^Error: sandbox_preflight:secret_unavailable$/);
  await assert.rejects(createSandboxPreflight(config, { get: async () => providerKeys.privateKey.export({ format: 'pem', type: 'pkcs8' }) }), /key_pair_mismatch/);
  await assert.rejects(createSandboxPreflight(config, { get: async () => 'SECRET-MARKER' }), /^Error: sandbox_preflight:invalid_private_key$/);
});

test('insecure TLS and verbose SDK logging block client creation', async t => {
  const tls = process.env.NODE_TLS_REJECT_UNAUTHORIZED; const debug = process.env.NODE_DEBUG;
  t.after(() => { if (tls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = tls;
    if (debug === undefined) delete process.env.NODE_DEBUG; else process.env.NODE_DEBUG = debug; });
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  await assert.rejects(createSandboxPreflight(config, secrets), /tls_verification_required/);
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; process.env.NODE_DEBUG = 'alipay-sdk';
  await assert.rejects(createSandboxPreflight(config, secrets), /debug_logging_must_be_disabled/);
});

test('official SDK validates notification signatures and rejects changed amount/app/seller/algorithm', async () => {
  const client = await createSandboxPreflight(config, secrets);
  const valid = notification();
  assert.equal(client.verifyNotificationSignature(valid), true);
  for (const patch of [{ total_amount: '2.00' }, { app_id: '2021000000000002' }, { seller_id: '2088000000000002' }, { sign_type: 'RSA' }, { sign: 'invalid' }]) {
    assert.equal(client.verifyNotificationSignature({ ...valid, ...patch }), false);
  }
  assert.equal(client.verifyNotificationSignature(notification({ app_id: '2021000000000002' })), false);
  assert.equal(client.verifyNotificationSignature(notification({ seller_id: '2088000000000002' })), false);
  // A valid signature alone deliberately does not change the readiness/KYC projection.
  assert.equal(client.summary.paymentReady, false);
  assert.equal(client.summary.realName, 'not_verified');
});

test('real SDK request/signature parsing works through offline transport; one query, no payment', async t => {
  const mock = await transport(t); let requests = 0;
  mock.get(SANDBOX_ORIGIN).intercept({ path: /\/gateway.do\?/, method: 'POST' }).reply(200, options => {
    requests++;
    const url = new URL(options.path, SANDBOX_ORIGIN);
    assert.equal(url.searchParams.get('method'), 'alipay.trade.query');
    assert.equal(url.searchParams.get('app_id'), config.appId);
    const biz = JSON.parse(new URLSearchParams(options.body).get('biz_content'));
    assert.match(biz.out_trade_no, /^B42B_PREFLIGHT_[a-f0-9]{32}$/);
    assert.deepEqual(Object.keys(biz), ['out_trade_no']);
    return signedResponse({ code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST', msg: 'Business Failed', buyer_logon_id: 'SENSITIVE-MARKER' });
  }, { headers: { 'content-type': 'application/json' } });
  const report = await (await createSandboxPreflight(config, secrets)).probe();
  assert.equal(requests, 1); assert.equal(report.expectedMissingOrder, true);
  assert.equal(report.signedResponseVerified, true); assert.equal(report.paymentReady, false);
  assert.equal(report.accountOwnership, 'not_verified'); assert.equal(report.realName, 'not_verified');
  assert.ok(!JSON.stringify(report).includes('SENSITIVE-MARKER'));
});

test('forged provider response is rejected and raw SDK error body is suppressed', async t => {
  const mock = await transport(t);
  mock.get(SANDBOX_ORIGIN).intercept({ path: /\/gateway.do\?/, method: 'POST' })
    .reply(200, signedResponse({ code: '10000', msg: 'SECRET-MARKER' }, appKeys.privateKey));
  await assert.rejects((await createSandboxPreflight(config, secrets)).probe(), /^Error: sandbox_preflight:query_or_signature_failed$/);
});

for (const target of ['https://openapi.alipay.com/gateway.do?method=alipay.trade.query&app_id=2021000000000001',
  SANDBOX_GATEWAY + '?method=alipay.trade.pay&app_id=2021000000000001']) {
  test(`redirect to disallowed destination or payment API never dispatches: ${new URL(target).searchParams.get('method')}`, async t => {
    const mock = await transport(t); let forbiddenCalls = 0;
    mock.get(SANDBOX_ORIGIN).intercept({ path: /method=alipay.trade.query/, method: 'POST' })
      .reply(307, '', { headers: { location: target } });
    mock.get(new URL(target).origin).intercept({ path: new URL(target).pathname + new URL(target).search, method: 'POST' })
      .reply(200, () => { forbiddenCalls++; return '{}'; });
    await assert.rejects((await createSandboxPreflight(config, secrets)).probe(), /query_or_signature_failed/);
    assert.equal(forbiddenCalls, 0);
  });
}

test('callback URLs are only configured, never considered reachable or verified', async () => {
  const client = await createSandboxPreflight({ ...config, notifyUrl: 'https://merchant.example.test/notify', returnUrl: 'http://127.0.0.1:9234/return' }, secrets);
  assert.equal(client.summary.callbacks.notification, 'configured_not_verified');
  assert.equal(client.summary.callbacks.browserReturn, 'configured_not_verified');
  assert.equal(client.summary.paymentReady, false);
});

test('CLI rejects operations and paths outside this preflight surface', () => {
  assert.throws(() => execFileSync(process.execPath, ['preflight.cjs', '--pay'], { cwd: __dirname, stdio: 'pipe' }), error => {
    assert.match(error.stderr.toString(), /invalid_arguments/); return true;
  });
});
