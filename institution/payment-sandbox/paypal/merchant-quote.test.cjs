'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSignedSandboxQuote } = require('./merchant-quote.cjs');
const { ORIGIN, secretRef } = require('./sandbox.cjs');
const { verifySandboxPaymentQuote } = require('../../../dist/authorization/payment-contract.js');

const clientId = 'synthetic-client-'.padEnd(80, 'x');
const config = { provider:'paypal', environment:'sandbox', apiOrigin:ORIGIN, appName:'tujimi-b42b',
  clientId, clientSecretRef:secretRef(clientId), merchantId:'TESTMERCHANT1',
  merchantEmail:'sb-test@business.example.com', buyerEmail:'sb-test@personal.example.com' };

test('merchant signed fixed sandbox offer verifies in buyer contract without exposing a signing key', async () => {
  const jose = await import('jose');
  const keys = await jose.generateKeyPair('ES256', { extractable: true });
  const privateJwk = await jose.exportJWK(keys.privateKey);
  const now = new Date('2026-12-05T00:01:00.000Z');
  const offer = await createSignedSandboxQuote({ config, privateJwk, buyerSubjectId:'subject-1', now });
  const verified = await verifySandboxPaymentQuote({ compactJws:offer.compactJws, trust:offer.trust,
    subjectId:'subject-1', now:now.toISOString() });
  assert.equal(verified.claims.amountMinor, 100);
  assert.equal(verified.claims.currency, 'USD');
  assert.equal(verified.claims.applicationId, clientId);
  assert.equal(verified.claims.serviceId, 'sandbox-sample-file');
  assert.equal(JSON.stringify(offer).includes(privateJwk.d), false);
  assert.equal(offer.trust.publicKeys[0].d, undefined);
  await assert.rejects(verifySandboxPaymentQuote({ compactJws:offer.compactJws,
    trust:{...offer.trust, merchantId:'OTHER'}, subjectId:'subject-1', now:now.toISOString() }));
  await assert.rejects(verifySandboxPaymentQuote({ compactJws:offer.compactJws,
    trust:offer.trust, subjectId:'subject-2', now:now.toISOString() }));
  await assert.rejects(createSignedSandboxQuote({ config:{...config, environment:'live'}, privateJwk,
    buyerSubjectId:'subject-1', now }), /sandbox_required/);
});
