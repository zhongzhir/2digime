'use strict';

const crypto = require('node:crypto');
const crc32 = require('buffer-crc32');

function certificateUrl(value) {
  if (typeof value !== 'string' || value.length > 220) throw new Error('paypal_webhook:bad_certificate_url');
  let url;
  try { url = new URL(value); } catch { throw new Error('paypal_webhook:bad_certificate_url'); }
  if (url.protocol !== 'https:' || url.hostname !== 'api.sandbox.paypal.com' || url.port || url.username || url.password ||
      url.search || url.hash || !/^\/v1\/notifications\/certs\/CERT-[A-Za-z0-9-]{8,100}$/.test(url.pathname)) {
    throw new Error('paypal_webhook:bad_certificate_url');
  }
  return url.href;
}

async function fetchCertificate(url, fetchImpl = fetch) {
  const response = await fetchImpl(certificateUrl(url), { redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/x-pem-file, text/plain' } });
  if (response.status !== 200) throw new Error('paypal_webhook:certificate_unavailable');
  const claimedLength = Number(response.headers?.get('content-length'));
  if (Number.isFinite(claimedLength) && claimedLength > 16384) throw new Error('paypal_webhook:bad_certificate');
  const pieces = []; let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 16384) throw new Error('paypal_webhook:bad_certificate');
    pieces.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(pieces);
  if (bytes.length > 16384 || bytes.length < 200) throw new Error('paypal_webhook:bad_certificate');
  const pem = bytes.toString('utf8');
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) throw new Error('paypal_webhook:bad_certificate');
  return pem;
}

async function verifyWebhook(raw, headers, webhookId, options = {}) {
  const validWebhookId = webhookId === 'WEBHOOK_ID'
    ? options.allowSimulator === true
    : /^[A-Z0-9]{8,32}$/.test(webhookId || '');
  if (!Buffer.isBuffer(raw) || raw.length > 65536 || !validWebhookId) throw new Error('paypal_webhook:invalid_input');
  const id = headers['paypal-transmission-id'];
  const time = headers['paypal-transmission-time'];
  const sig = headers['paypal-transmission-sig'];
  const algo = headers['paypal-auth-algo'];
  const cert = headers['paypal-cert-url'];
  if (!/^[A-Za-z0-9-]{8,100}$/.test(id || '') || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(time || '') ||
      !/^[A-Za-z0-9+/=]{100,1024}$/.test(sig || '') || algo !== 'SHA256withRSA') throw new Error('paypal_webhook:invalid_headers');
  const timestamp = Date.parse(time);
  const now = options.now ?? Date.now();
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > 5 * 60 * 1000) throw new Error('paypal_webhook:stale');
  const trustedUrl = certificateUrl(cert);
  const pem = await (options.getCertificate ? options.getCertificate(trustedUrl) : fetchCertificate(trustedUrl));
  const crc = crc32.unsigned(raw);
  const message = `${id}|${time}|${webhookId}|${crc}`;
  if (!crypto.verify('sha256', Buffer.from(message), pem, Buffer.from(sig, 'base64'))) throw new Error('paypal_webhook:invalid_signature');
  return { verified: true, transmissionId: id, receivedAt: new Date(now).toISOString(),
    bodySha256: crypto.createHash('sha256').update(raw).digest('hex') };
}

module.exports = { certificateUrl, fetchCertificate, verifyWebhook };
