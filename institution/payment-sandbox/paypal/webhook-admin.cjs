'use strict';

// Merchant-only Sandbox Webhooks API. This module never enters the buyer app.
const ORIGIN = 'https://api-m.sandbox.paypal.com';

async function sandboxRequest(path, { clientId, secret, token, method = 'GET', body, fetchImpl = fetch }) {
  if (typeof path !== 'string' || !/^\/v1\/(?:oauth2\/token|notifications\/(?:webhooks(?:\/[A-Z0-9]{8,32})?|webhooks-events(?:\/[A-Za-z0-9-]{8,80}(?:\/resend)?)?))(?:\?page_size=\d{1,2})?$/.test(path)) throw Error('paypal_webhook:route_rejected');
  const url = new URL(path, ORIGIN);
  if (url.origin !== ORIGIN) throw Error('paypal_webhook:route_rejected');
  const auth = path === '/v1/oauth2/token'
    ? `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`
    : `Bearer ${token}`;
  if (typeof auth !== 'string' || auth.endsWith('undefined')) throw Error('paypal_webhook:credential_missing');
  const response = await fetchImpl(url.href, { method, redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { Authorization: auth, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : path === '/v1/oauth2/token' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: body === undefined ? path === '/v1/oauth2/token' ? 'grant_type=client_credentials' : undefined : JSON.stringify(body) });
  if (response.status >= 300 && response.status < 400) throw Error('paypal_webhook:redirect_rejected');
  if (!response.ok) throw Error(`paypal_webhook:http_${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 262144) throw Error('paypal_webhook:response_too_large');
  return bytes.length ? JSON.parse(bytes.toString('utf8')) : {};
}

async function accessToken(config, secret, fetchImpl) {
  const value = await sandboxRequest('/v1/oauth2/token', { clientId: config.clientId, secret, method: 'POST', fetchImpl });
  if (typeof value.access_token !== 'string' || value.access_token.length < 20) throw Error('paypal_webhook:token_missing');
  return value.access_token;
}

module.exports = { sandboxRequest, accessToken };
