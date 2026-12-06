'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const crc32 = require('buffer-crc32');
const { verifyWebhook, certificateUrl } = require('./webhook-verification.cjs');
const certUrl = 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-12345678-abcd';
test('rejects certificate URL injection before fetching or accepting any event', async () => {
  for (const url of ['https://api.paypal.com/v1/notifications/certs/CERT-12345678', 'https://api.sandbox.paypal.com.evil.test/v1/notifications/certs/CERT-12345678', 'http://api.sandbox.paypal.com/v1/notifications/certs/CERT-12345678', 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-12345678?x=1']) assert.throws(() => certificateUrl(url), /bad_certificate_url/);
});
test('accepts exact raw bytes signed by the sandbox certificate; refuses tampering, wrong ID and stale event', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const body = Buffer.from('{"event_type":"PAYMENT.CAPTURE.COMPLETED"}');
  const time = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const id = 'TEST-TRANSMISSION-1234', webhookId = 'WH12345678';
  const sig = crypto.sign('sha256', Buffer.from(`${id}|${time}|${webhookId}|${crc32.unsigned(body)}`), privateKey).toString('base64');
  const headers = { 'paypal-transmission-id': id, 'paypal-transmission-time': time, 'paypal-transmission-sig': sig,
    'paypal-cert-url': certUrl, 'paypal-auth-algo': 'SHA256withRSA' };
  const getCertificate = async url => { assert.equal(url, certUrl); return publicKey.export({ type: 'spki', format: 'pem' }); };
  assert.equal((await verifyWebhook(body, headers, webhookId, { getCertificate })).verified, true);
  await assert.rejects(verifyWebhook(Buffer.concat([body, Buffer.from(' ')]), headers, webhookId, { getCertificate }), /invalid_signature/);
  await assert.rejects(verifyWebhook(body, headers, 'WH87654321', { getCertificate }), /invalid_signature/);
  await assert.rejects(verifyWebhook(body, headers, webhookId, { getCertificate, now: Date.now() + 6 * 60 * 1000 }), /stale/);
  await assert.rejects(verifyWebhook(body, headers, 'WEBHOOK_ID', { getCertificate }), /invalid_input/);
});
