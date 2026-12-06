'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { ORIGIN, secretRef, validateConfig, guardedAdapter, createPreflight } = require('./sandbox.cjs');
const { observation, createListener } = require('./callback.cjs');
const clientId = 'synthetic-client-'.padEnd(80, 'x');
const secret = 'synthetic-secret-'.padEnd(500, 's') + '+/=';
const config = { provider: 'paypal', environment: 'sandbox', apiOrigin: ORIGIN, appName: 'tujimi-b42b', clientId,
  clientSecretRef: secretRef(clientId), merchantId: 'TESTMERCHANT1', merchantEmail: 'sb-test@business.example.com', buyerEmail: 'sb-test@personal.example.com' };
const secrets = { get: async ref => ref === config.clientSecretRef ? secret : null };

test('reject production, wrong app, mixed secret reference and inline secrets', () => {
  assert.equal(validateConfig(config), config);
  for (const changed of [{ environment: 'live' }, { apiOrigin: 'https://api-m.paypal.com' }, { appName: 'Default Application' }, { clientSecretRef: 'other-project.secret' }, { clientSecret: secret }]) {
    assert.throws(() => validateConfig({ ...config, ...changed }), /^Error: paypal_preflight:/);
  }
});
test('missing secret fails before any network dispatch', async () => {
  let calls = 0;
  await assert.rejects(createPreflight(config, { get: async () => null }, { dispatch: () => calls++ }), /secret_unavailable/);
  assert.equal(calls, 0);
});
test('final transport denies Live, unrelated domains, mutations and wrong orders', async () => {
  let calls = 0;
  const adapter = guardedAdapter('PROBE', async () => { calls++; return { status: 200 }; });
  for (const request of [
    { method: 'post', url: 'https://api-m.paypal.com/v1/oauth2/token' },
    { method: 'post', url: 'https://example.com/v1/oauth2/token' },
    { method: 'post', url: `${ORIGIN}/v2/checkout/orders` },
    { method: 'post', url: `${ORIGIN}/v2/payments/captures/CAPTURE/refund` },
    { method: 'get', url: `${ORIGIN}/v2/checkout/orders/OTHER` },
    { method: 'get', url: `${ORIGIN}/v2/checkout/orders/PROBE?extra=1` },
    { method: 'get', url: `https://user@api-m.sandbox.paypal.com/v2/checkout/orders/PROBE` },
  ]) await assert.rejects(adapter(request), /endpoint_rejected/);
  assert.equal(calls, 0);
});
test('transport disables redirects, proxies and unbounded requests', async () => {
  const adapter = guardedAdapter('PROBE', async request => {
    assert.equal(request.maxRedirects, 0); assert.equal(request.proxy, false); assert.equal(request.timeout, 15000);
    return { status: 302, headers: { location: 'https://api-m.paypal.com' } };
  });
  await assert.rejects(adapter({ method: 'post', url: `${ORIGIN}/v1/oauth2/token` }), /redirect_rejected/);
});
test('official SDK OAuth and negative order query expose no secret, token or paid fact', async () => {
  const calls = [];
  const dispatch = async request => {
    calls.push(request.url);
    if (request.url.endsWith('/token')) {
      assert.ok(String(request.headers.get('Authorization')).startsWith('Basic '));
      return { status: 200, headers: {}, data: JSON.stringify({ access_token: 'private-access-token', token_type: 'Bearer', expires_in: 300,
        scope: 'https://uri.paypal.com/services/payments/payment/authcapture https://api.paypal.com/v1/payments/.* https://uri.paypal.com/services/applications/webhooks' }) };
    }
    return { status: 404, headers: {}, data: JSON.stringify({ name: 'RESOURCE_NOT_FOUND' }) };
  };
  const preflight = await createPreflight(config, secrets, { dispatch });
  const probe = await preflight.probe();
  assert.equal(probe.oauth, 'passed'); assert.equal(probe.orderQuery, 'authenticated_resource_not_found');
  assert.equal(probe.refundScopeDeclared, true); assert.equal(probe.paymentReady, false);
  assert.equal(probe.paymentsScopeDeclared, true);
  assert.equal(preflight.summary.identity.realNameVerified, false);
  assert.equal(preflight.summary.actualRefundTested, false);
  assert.ok(calls.some(url => /\/orders\/TJ[A-F0-9]{15}$/.test(new URL(url).pathname)));
  const output = JSON.stringify({ ...preflight.summary, probe });
  for (const credential of [secret, 'private-access-token', Buffer.from(`${clientId}:${secret}`).toString('base64')]) assert.equal(output.includes(credential), false);
});
test('SDK network failures cannot leak credential-bearing errors', async () => {
  const preflight = await createPreflight(config, secrets, { dispatch: async () => { throw new Error(secret); } });
  const probe = await preflight.probe();
  assert.equal(probe.oauth, 'failed'); assert.equal(JSON.stringify(probe).includes(secret), false);
});
test('mock callbacks remain unverified and cannot create financial identity or facts', () => {
  const result = observation(Buffer.from(JSON.stringify({ event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { status: 'COMPLETED', payer: { private: 'never-copy-this' } } })), {});
  assert.equal(result.financialFactAccepted, false); assert.equal(result.signatureVerified, false); assert.equal(result.associatedWithApp, false);
  assert.equal(JSON.stringify(result).includes('never-copy-this'), false);
  assert.throws(() => observation(Buffer.from('{'), {}));
  assert.throws(() => observation(Buffer.from('{"event_type":"OTHER"}'), {}));
});
test('callback listener exposes only bounded POST probe and awaits evidence before ACK', async () => {
  const saved = [];
  const server = createListener({ route: '/test-only', save: async value => saved.push(value) });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${url}/test-only`)).status, 404);
    assert.equal((await fetch(`${url}/config.json`)).status, 404);
    assert.equal((await fetch(`${url}/test-only`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(65537) })).status, 400);
    assert.equal((await fetch(`${url}/test-only`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"event_type":"PAYMENT.CAPTURE.COMPLETED"}' })).status, 200);
    assert.equal(saved.length, 1); assert.equal(saved[0].paymentReady, false);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('verified callback refuses forged notices before storing evidence', async () => {
  const saved=[];
  const server=createListener({route:'/verified',save:async value=>saved.push(value),verify:async(raw)=>({verified:true,bodySha256:require('node:crypto').createHash('sha256').update(raw).digest('hex')})});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const url=`http://127.0.0.1:${server.address().port}/verified`,body='{"event_type":"PAYMENT.CAPTURE.COMPLETED"}';
  try {const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body});
    assert.equal(response.status,200);assert.equal(saved[0].signatureVerified,true);assert.equal(saved[0].financialFactAccepted,false);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  const rejected=[];const forged=createListener({route:'/verified',save:async value=>rejected.push(value),verify:async()=>{throw Error('invalid_signature')}});
  forged.listen(0,'127.0.0.1');await once(forged,'listening');
  try {const response=await fetch(`http://127.0.0.1:${forged.address().port}/verified`,{method:'POST',headers:{'content-type':'application/json'},body});
    assert.equal(response.status,400);assert.equal(rejected.length,0);
  } finally {forged.closeAllConnections();await new Promise(resolve=>forged.close(resolve));}
});
