'use strict';

// Merchant-side preflight only. This module is not imported by the buyer desktop.
const crypto = require('node:crypto');
const axios = require('axios');
const { Client, Environment, OrdersController } = require('@paypal/paypal-server-sdk');
const ORIGIN = 'https://api-m.sandbox.paypal.com';
// Provider credentials are opaque, including newer long/encoded key formats.
const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9_.=+/-]{40,2048}$/.test(value);
const fail = code => new Error(`paypal_preflight:${code}`);
const secretRef = clientId => `payment.paypal.sandbox.${crypto.createHash('sha256').update(clientId).digest('hex').slice(0, 24)}.clientSecret`;

function validateConfig(config) {
  if (!config || config.provider !== 'paypal' || config.environment !== 'sandbox' || config.apiOrigin !== ORIGIN) throw fail('sandbox_required');
  if (config.appName !== 'tujimi-b42b' || !/^[A-Za-z0-9_-]{40,120}$/.test(config.clientId || '')) throw fail('invalid_application');
  if (!/^[A-Z0-9]{13}$/.test(config.merchantId || '') || !/^sb-[a-z0-9]+@business\.example\.com$/.test(config.merchantEmail || '') || !/^sb-[a-z0-9]+@personal\.example\.com$/.test(config.buyerEmail || '')) throw fail('sandbox_accounts_required');
  if (config.clientSecretRef !== secretRef(config.clientId) || Object.hasOwn(config, 'clientSecret')) throw fail('secret_reference_required');
  return config;
}

// Axios's official adapter hook is pinned and tested. Re-check the final request,
// prevent redirect credential leakage, and expose no order/create/refund route.
function guardedAdapter(probeId, dispatch = axios.getAdapter('http')) {
  return async request => {
    let url;
    try { url = new URL(request.url); } catch { throw fail('endpoint_rejected'); }
    const method = (request.method || '').toUpperCase();
    if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash || request.baseURL ||
        !((method === 'POST' && url.pathname === '/v1/oauth2/token') ||
          (method === 'GET' && url.pathname === `/v2/checkout/orders/${probeId}`))) throw fail('endpoint_rejected');
    const response = await dispatch({ ...request, proxy: false, maxRedirects: 0, timeout: 15000,
      maxContentLength: 256 * 1024, maxBodyLength: 16 * 1024 });
    if (response.status >= 300 && response.status < 400) throw fail('redirect_rejected');
    return response;
  };
}

async function createPreflight(config, secrets, options = {}) {
  validateConfig(config);
  const value = await secrets.get(config.clientSecretRef);
  if (!validSecret(value)) throw fail('secret_unavailable');
  const probeId = `TJ${crypto.randomBytes(8).toString('hex').toUpperCase().slice(0,15)}`;
  const client = new Client({ environment: Environment.Sandbox, timeout: 15000,
    clientCredentialsAuthCredentials: { oAuthClientId: config.clientId, oAuthClientSecret: value },
    unstable_httpClientOptions: { adapter: guardedAdapter(probeId, options.dispatch), maxRedirects: 0, proxy: false } });
  const summary = { provider: 'paypal', environment: 'sandbox', appName: config.appName,
    clientIdSuffix: config.clientId.slice(-8), merchantId: config.merchantId,
    identity: { kind: 'synthetic_sandbox_merchant', financialKyc: 'unverified', realNameVerified: false },
    paymentReady: false, actualPurchaseTested: false, actualRefundTested: false };
  return { summary, async probe() {
    let token;
    try { token = await client.clientCredentialsAuthManager.fetchToken(); }
    catch { return { oauth: 'failed', orderQuery: 'not_executed', paymentReady: false }; }
    const scopes = new Set((token.scope || '').split(' '));
    const capabilities = {
      // Scopes are configuration evidence, never evidence of a successful transaction.
      paymentsScopeDeclared: scopes.has('https://uri.paypal.com/services/payments/payment/authcapture') || scopes.has('https://uri.paypal.com/services/payments/payment'),
      refundScopeDeclared: scopes.has('https://api.paypal.com/v1/payments/.*'),
      webhooksScopeDeclared: scopes.has('https://uri.paypal.com/services/applications/webhooks'),
    };
    let orderQuery = 'failed';
    try { await new OrdersController(client).getOrder({ id: probeId }); orderQuery = 'unexpected_existing_order'; }
    catch (error) {
      let body;
      try { body = typeof error.body === 'string' ? JSON.parse(error.body) : error.body; } catch { /* untrusted response */ }
      if (error.statusCode === 404 && body?.name === 'RESOURCE_NOT_FOUND') orderQuery = 'authenticated_resource_not_found';
    }
    return { oauth: 'passed', orderQuery, ...capabilities, paymentReady: false };
  } };
}

module.exports = { ORIGIN, secretRef, validSecret, validateConfig, guardedAdapter, createPreflight };
