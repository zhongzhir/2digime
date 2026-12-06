'use strict';

// Isolated Sandbox merchant refund. The buyer app has no PayPal credential or refund API.
const { Client, Environment, PaymentsController } = require('@paypal/paypal-server-sdk');
const { validateConfig, validSecret } = require('./sandbox.cjs');
const { createMerchantOrderService } = require('./merchant-order.cjs');

const fail = code => new Error(`paypal_refund:${code}`);
const exactId = value => {
  if (!/^[A-Z0-9]{8,30}$/.test(value || '')) throw fail('invalid_provider_id');
  return value;
};
function verifyRefund(resource, expected) {
  if (!resource || resource.id !== expected.refundId || !['PENDING', 'COMPLETED', 'FAILED', 'CANCELLED'].includes(resource.status)
      || resource.amount?.currencyCode !== 'USD' || resource.amount?.value !== '1.00'
      || (resource.payee?.merchantId && resource.payee.merchantId !== expected.merchantId)
      || (resource.customId && resource.customId !== expected.orderKey)) throw fail('refund_mismatch');
  return { status: resource.status === 'COMPLETED' ? 'refunded'
    : resource.status === 'PENDING' ? 'pending' : 'failed', refundId: resource.id,
    amountMinor: 100, currency: 'USD' };
}
function refundAdapter(dispatch) {
  const axios = require('axios');
  const base = dispatch || axios.getAdapter('http');
  return async request => {
    let url; try { url = new URL(request.url); } catch { throw fail('endpoint_rejected'); }
    const method = String(request.method || '').toUpperCase();
    const allowed = (method === 'POST' && url.pathname === '/v1/oauth2/token')
      || (method === 'GET' && /^\/v2\/checkout\/orders\/[A-Z0-9]{8,30}$/.test(url.pathname))
      || (method === 'POST' && /^\/v2\/payments\/captures\/[A-Z0-9]{8,30}\/refund$/.test(url.pathname))
      || (method === 'GET' && /^\/v2\/payments\/captures\/[A-Z0-9]{8,30}$/.test(url.pathname))
      || (method === 'GET' && /^\/v2\/payments\/refunds\/[A-Z0-9]{8,30}$/.test(url.pathname));
    if (url.origin !== 'https://api-m.sandbox.paypal.com' || url.search || url.hash ||
        url.username || url.password || request.baseURL || !allowed) throw fail('endpoint_rejected');
    const result = await base({ ...request, proxy: false, maxRedirects: 0, timeout: 15000,
      maxContentLength: 262144, maxBodyLength: 16384 });
    if (result.status >= 300 && result.status < 400) throw fail('redirect_rejected');
    return result;
  };
}

function createSandboxRefundService({ config, secret, journal, authorize, dispatch }) {
  validateConfig(config);
  if (!validSecret(secret)) throw fail('secret_unavailable');
  if (typeof authorize !== 'function') throw fail('consent_verifier_required');
  const adapter = refundAdapter(dispatch);
  const sdkClient = new Client({ environment: Environment.Sandbox, timeout: 15000,
    clientCredentialsAuthCredentials: { oAuthClientId: config.clientId, oAuthClientSecret: secret },
    unstable_httpClientOptions: { adapter, maxRedirects: 0, proxy: false } });
  const payments = new PaymentsController(sdkClient);
  return {
    async inspect({ orderKey, buyerSubjectId }) {
      const intent = await journal.read(orderKey, 'refund-intent');
      const candidate = await journal.read(orderKey, 'refund-provider-response');
      const purchase = await journal.read(orderKey, 'intent');
      const result = await journal.read(orderKey, 'result');
      if (!purchase || !result || purchase.buyerSubjectId !== buyerSubjectId) throw fail('unknown_purchase');
      if (!intent) return { status: 'not_requested' };
      if (intent.buyerSubjectId !== buyerSubjectId || intent.captureId !== result.captureId) throw fail('intent_mismatch');
      if (!candidate) return { status: 'unknown', retryAllowed: false };
      let refund;
      try { refund = (await payments.getRefund({ refundId: exactId(candidate.refundId) })).result; }
      catch { return { status: 'unknown', retryAllowed: false }; }
      const verified = verifyRefund(refund, { refundId: candidate.refundId,
        merchantId: config.merchantId, orderKey });
      if (verified.status === 'refunded') {
        const old = await journal.read(orderKey, 'refund-result');
        if (!old) {
          try { await journal.writeOnce(orderKey, 'refund-result', { refundId: verified.refundId,
            captureId: result.captureId, amountMinor: 100, currency: 'USD', at: new Date().toISOString() }); }
          catch (error) { if (!/journal_conflict/.test(error.message || '')) throw error; }
        }
        const recorded = await journal.read(orderKey, 'refund-result');
        if (recorded?.refundId !== verified.refundId || recorded.captureId !== result.captureId) throw fail('result_conflict');
      }
      return verified;
    },
    async request({ orderKey, buyerSubjectId, confirmed }) {
      if (!confirmed || await authorize({ action: 'refund', orderKey, buyerSubjectId,
        amountMinor: 100, confirmed }) !== true) throw fail('consent_required');
      const purchase = await journal.read(orderKey, 'intent');
      const captured = await journal.read(orderKey, 'result');
      if (!purchase || !captured || purchase.buyerSubjectId !== buyerSubjectId) throw fail('unknown_purchase');
      const existing = await journal.read(orderKey, 'refund-intent');
      if (existing) return this.inspect({ orderKey, buyerSubjectId });
      const orderService = createMerchantOrderService({ config, secret, journal, dispatch,
        authorize: async () => false });
      const checked = await orderService.inspect({ orderKey, buyerSubjectId });
      if (checked.status !== 'paid' || checked.captureId !== captured.captureId) throw fail('capture_unverified');
      const captureId = exactId(captured.captureId);
      const requestId = `tjr-${orderKey}`;
      await journal.writeOnce(orderKey, 'refund-intent', { buyerSubjectId, captureId,
        amountMinor: 100, currency: 'USD', requestId, at: new Date().toISOString() });
      try {
        const response = (await payments.refundCapturedPayment({ captureId,
          paypalRequestId: requestId, prefer: 'return=representation', body: {} })).result;
        await journal.writeOnce(orderKey, 'refund-provider-response', {
          refundId: exactId(response?.id), at: new Date().toISOString() });
      } catch { return { status: 'unknown', retryAllowed: false }; }
      return this.inspect({ orderKey, buyerSubjectId });
    },
  };
}

module.exports = { createSandboxRefundService, verifyRefund, refundAdapter };
