'use strict';

// Single merchant fixture for B4.3A. Append-only files are a merchant-side
// transaction journal, not a buyer Payment Store or a reusable product ledger.
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client, Environment, OrdersController } = require('@paypal/paypal-server-sdk');
const { validateConfig, validSecret } = require('./sandbox.cjs');

const fail = code => new Error(`paypal_order:${code}`);
function exactOrderKey(value) {
  if (!/^[a-f0-9]{64}$/.test(value || '')) throw fail('invalid_order_key');
  return value;
}
function approvalLink(order) {
  const href = order?.links?.find(link => link.rel === 'approve')?.href;
  if (typeof href !== 'string') return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.hostname === 'www.sandbox.paypal.com'
      && !url.username && !url.password && !url.hash ? url.href : null;
  } catch { return null; }
}
function verifySandboxOrder(order, expected, status) {
  if (!order || order.id !== expected.paypalOrderId || order.status !== status || !Array.isArray(order.purchaseUnits) || order.purchaseUnits.length !== 1) throw fail('order_mismatch');
  const unit = order.purchaseUnits[0];
  if (unit.amount?.currencyCode !== 'USD' || unit.amount?.value !== expected.amount || unit.payee?.merchantId !== expected.merchantId || unit.customId !== expected.orderKey) throw fail('order_mismatch');
  if (status !== 'COMPLETED') return { status: status === 'APPROVED' ? 'approved' : 'awaiting_buyer', financialFactAccepted: false };
  const captures = unit.payments?.captures || [];
  if (captures.length !== 1 || captures[0].status !== 'COMPLETED' || captures[0].amount?.currencyCode !== 'USD' || captures[0].amount?.value !== expected.amount || !/^[A-Z0-9]{8,30}$/.test(captures[0].id || '')) throw fail('capture_mismatch');
  return { status: 'paid', captureId: captures[0].id, financialFactAccepted: true };
}

class MerchantOrderJournal {
  constructor(dir) { this.dir = dir; }
  filename(key, stage) { return path.join(this.dir, `${exactOrderKey(key)}.${stage}.json`); }
  async read(key, stage) {
    try { const data = await fs.readFile(this.filename(key, stage), 'utf8'); const value = JSON.parse(data);
      if (value.orderKey !== key || value.stage !== stage || value.version !== 1) throw fail('journal_corrupt');
      return value;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error.message?.startsWith('paypal_order:') ? error : fail('journal_corrupt'); }
  }
  async writeOnce(key, stage, value) {
    await fs.mkdir(this.dir, { recursive: true });
    let handle;
    try { handle = await fs.open(this.filename(key, stage), 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') throw fail('journal_conflict'); throw error; }
    try { await handle.writeFile(JSON.stringify({ version: 1, stage, orderKey: key, ...value })); await handle.sync(); }
    finally { await handle.close(); }
  }
}

function createMerchantOrderService({ config, secret, journal, dispatch, authorize }) {
  validateConfig(config);
  if (!validSecret(secret)) throw fail('secret_unavailable');
  if (typeof authorize !== 'function') throw fail('consent_verifier_required');
  const sdkClient = new Client({ environment: Environment.Sandbox, timeout: 15000,
    clientCredentialsAuthCredentials: { oAuthClientId: config.clientId, oAuthClientSecret: secret },
    unstable_httpClientOptions: { adapter: merchantAdapter(dispatch), maxRedirects: 0, proxy: false } });
  const orders = new OrdersController(sdkClient);
  return {
    async start({ orderKey, buyerSubjectId, amountMinor, confirmed, returnUrl, cancelUrl }) {
      exactOrderKey(orderKey);
      if (await authorize({ action: 'create_order', orderKey, buyerSubjectId, amountMinor, confirmed }) !== true) throw fail('consent_required');
      if (!confirmed || typeof buyerSubjectId !== 'string' || !buyerSubjectId.trim() || amountMinor !== 100 ||
          !/^http:\/\/127\.0\.0\.1:\d+\/paypal\/return$/.test(returnUrl || '') ||
          !/^http:\/\/127\.0\.0\.1:\d+\/paypal\/cancel$/.test(cancelUrl || '')) throw fail('invalid_purchase');
      const old = await journal.read(orderKey, 'intent');
      const requestId = `tj-${orderKey}`;
      if (old && (old.buyerSubjectId !== buyerSubjectId || old.amountMinor !== amountMinor || old.merchantId !== config.merchantId || old.requestId !== requestId)) throw fail('attempt_mismatch');
      const prior = await journal.read(orderKey, 'created');
      if (prior) return { status: 'created', paypalOrderId: prior.paypalOrderId, approvalUrl: prior.approvalUrl, resumed: true };
      if (old) return { status: 'unknown', reason: 'creation_outcome_unknown', retryAllowed: false };
      await journal.writeOnce(orderKey, 'intent', { buyerSubjectId, amountMinor, merchantId: config.merchantId, requestId, at: new Date().toISOString() });
      try {
        const { result } = await orders.createOrder({ paypalRequestId: requestId,
          prefer: 'return=representation',
          body: { intent: 'CAPTURE', purchaseUnits: [{ amount: { currencyCode: 'USD', value: '1.00' },
            payee: { merchantId: config.merchantId }, customId: orderKey, invoiceId: `TJ${orderKey.slice(0,20)}`,
            description: 'Tujimi sandbox sample file' }],
            applicationContext: { returnUrl, cancelUrl, shippingPreference: 'NO_SHIPPING', userAction: 'PAY_NOW' } } });
        if (!/^[A-Z0-9]{8,30}$/.test(result.id || '') || !['CREATED', 'PAYER_ACTION_REQUIRED'].includes(result.status)) {
          throw fail('provider_response_invalid');
        }
        // Keep the provider ID before validating a possibly minimal create response.
        // A later GET can recover this exact order without another POST.
        await journal.writeOnce(orderKey, 'provider-response', { paypalOrderId: result.id,
          approvalUrl: approvalLink(result), at: new Date().toISOString() });
        await this.inspect({ orderKey, buyerSubjectId });
        const created = await journal.read(orderKey, 'created');
        if (!created) throw fail('provider_response_invalid');
        return { status: 'created', paypalOrderId: created.paypalOrderId,
          approvalUrl: created.approvalUrl, resumed: false };
      } catch { return { status: 'unknown', reason: 'creation_outcome_unknown', retryAllowed: false }; }
    },
    async inspect({ orderKey, buyerSubjectId }) {
      const intent = await journal.read(orderKey, 'intent');
      let created = await journal.read(orderKey, 'created');
      const candidate = created || await journal.read(orderKey, 'provider-response');
      if (!intent || !candidate || intent.buyerSubjectId !== buyerSubjectId) throw fail('unknown_order');
      try { const { result } = await orders.getOrder({ id: candidate.paypalOrderId });
        const expected = { paypalOrderId: candidate.paypalOrderId, amount: '1.00', merchantId: config.merchantId, orderKey };
        if (!created && ['CREATED', 'PAYER_ACTION_REQUIRED', 'APPROVED', 'COMPLETED'].includes(result.status)) {
          verifySandboxOrder(result, expected, result.status);
          const approvalUrl = candidate.approvalUrl || approvalLink(result);
          if (!approvalUrl && ['CREATED', 'PAYER_ACTION_REQUIRED'].includes(result.status)) throw fail('approval_url_missing');
          try { await journal.writeOnce(orderKey, 'created', { paypalOrderId: candidate.paypalOrderId,
            approvalUrl, at: new Date().toISOString() }); }
          catch (error) { if (!/journal_conflict/.test(error.message || '')) throw error; }
          created = await journal.read(orderKey, 'created');
        }
        if (result.status === 'APPROVED' || result.status === 'COMPLETED') return verifySandboxOrder(result, expected, result.status);
        if (!['CREATED', 'PAYER_ACTION_REQUIRED', 'VOIDED'].includes(result.status)) throw fail('order_mismatch');
        verifySandboxOrder(result, expected, result.status);
        return { status: result.status === 'VOIDED' ? 'closed' : 'awaiting_buyer', financialFactAccepted: false };
      } catch (error) { if (error.message?.startsWith('paypal_order:')) throw error; return { status: 'unknown', financialFactAccepted: false }; }
    },
    async capture({ orderKey, buyerSubjectId, confirmed }) {
      if (!confirmed || await authorize({ action: 'capture_order', orderKey, buyerSubjectId, amountMinor: 100, confirmed }) !== true) throw fail('consent_required');
      const intent = await journal.read(orderKey, 'intent'); const created = await journal.read(orderKey, 'created');
      if (!intent || !created || intent.buyerSubjectId !== buyerSubjectId) throw fail('unknown_order');
      const before = await this.inspect({ orderKey, buyerSubjectId });
      if (before.status === 'paid') return before;
      if (before.status !== 'approved') return { status: before.status, financialFactAccepted: false };
      if (await journal.read(orderKey, 'capture-intent')) return { status: 'unknown', reason: 'capture_outcome_unknown', retryAllowed: false };
      await journal.writeOnce(orderKey, 'capture-intent', { paypalOrderId: created.paypalOrderId,
        requestId: `tjc-${orderKey}`, at: new Date().toISOString() });
      try { await orders.captureOrder({ id: created.paypalOrderId, paypalRequestId: `tjc-${orderKey}` }); }
      catch { /* Query original order; never blindly send a second capture. */ }
      return this.inspect({ orderKey, buyerSubjectId });
    },
  };
}

function merchantAdapter(dispatch) {
  const axios = require('axios');
  const base = dispatch || axios.getAdapter('http');
  return async request => {
    let url; try { url = new URL(request.url); } catch { throw fail('endpoint_rejected'); }
    const method = String(request.method || '').toUpperCase();
    const allowed = (method === 'POST' && url.pathname === '/v1/oauth2/token') ||
      (method === 'POST' && url.pathname === '/v2/checkout/orders') ||
      (method === 'GET' && /^\/v2\/checkout\/orders\/[A-Z0-9]{8,30}$/.test(url.pathname)) ||
      (method === 'POST' && /^\/v2\/checkout\/orders\/[A-Z0-9]{8,30}\/capture$/.test(url.pathname));
    if (url.origin !== 'https://api-m.sandbox.paypal.com' || url.search || url.hash || url.username || url.password || request.baseURL || !allowed) throw fail('endpoint_rejected');
    const result = await base({ ...request, proxy: false, maxRedirects: 0, timeout: 15000, maxContentLength: 262144, maxBodyLength: 16384 });
    if (result.status >= 300 && result.status < 400) throw fail('redirect_rejected');
    return result;
  };
}

module.exports = { MerchantOrderJournal, createMerchantOrderService, merchantAdapter, verifySandboxOrder };
