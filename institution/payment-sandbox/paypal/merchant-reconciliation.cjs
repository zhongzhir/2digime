'use strict';

// Transaction-level Sandbox reconciliation, not a PayPal settlement statement.
const fs = require('node:fs/promises');
const { Client, Environment, PaymentsController } = require('@paypal/paypal-server-sdk');
const { validateConfig, validSecret } = require('./sandbox.cjs');
const { refundAdapter, verifyRefund } = require('./merchant-refund.cjs');

function usdMinor(value) {
  if (value?.currencyCode !== 'USD' || !/^\d+\.\d{2}$/.test(value.value || '')) return null;
  return Math.round(Number(value.value) * 100);
}

async function reconcileSandboxPurchases({ config, secret, journal, dispatch }) {
  validateConfig(config);
  if (!validSecret(secret)) throw Error('paypal_reconcile:secret_unavailable');
  const client = new Client({ environment: Environment.Sandbox, timeout: 15000,
    clientCredentialsAuthCredentials: { oAuthClientId: config.clientId, oAuthClientSecret: secret },
    unstable_httpClientOptions: { adapter: refundAdapter(dispatch), maxRedirects: 0, proxy: false } });
  const payments = new PaymentsController(client);
  const names = (await fs.readdir(journal.dir)).filter(name => /^[a-f0-9]{64}\.result\.json$/.test(name));
  const rows = [];
  for (const name of names) {
    const key = name.slice(0, 64);
    const anomalies = [];
    const created = await journal.read(key, 'created');
    const result = await journal.read(key, 'result');
    const refund = await journal.read(key, 'refund-result');
    let capture;
    try { capture = (await payments.getCapturedPayment({ captureId: result.captureId })).result; }
    catch { anomalies.push('capture_query_failed'); }
    if (capture && (capture.id !== result.captureId ||
      !['COMPLETED', 'REFUNDED'].includes(capture.status) ||
      capture.amount?.currencyCode !== 'USD' || capture.amount?.value !== '1.00' ||
      capture.payee?.merchantId !== config.merchantId ||
      (capture.customId && capture.customId !== key) ||
      (capture.supplementaryData?.relatedIds?.orderId &&
        capture.supplementaryData.relatedIds.orderId !== created?.paypalOrderId))) {
      anomalies.push('capture_mismatch');
    }
    let refundResource;
    if (refund) {
      if (refund.captureId !== result.captureId || refund.amountMinor !== 100 || refund.currency !== 'USD') {
        anomalies.push('refund_journal_mismatch');
      } else {
        try {
          refundResource = (await payments.getRefund({ refundId: refund.refundId })).result;
          if (verifyRefund(refundResource, { refundId: refund.refundId, merchantId: config.merchantId,
            orderKey: key }).status !== 'refunded') anomalies.push('refund_not_completed');
        } catch { anomalies.push('refund_query_or_match_failed'); }
      }
    } else if (capture?.status === 'REFUNDED') anomalies.push('unrecorded_refund');
    const breakdown = capture?.sellerReceivableBreakdown;
    const grossMinor = usdMinor(breakdown?.grossAmount);
    const feeMinor = usdMinor(breakdown?.paypalFee);
    const providerNetMinor = usdMinor(breakdown?.netAmount);
    if (breakdown && grossMinor !== null && feeMinor !== null && providerNetMinor !== null
      && (grossMinor !== 100 || grossMinor - feeMinor !== providerNetMinor)) {
      anomalies.push('capture_breakdown_mismatch');
    }
    const refundBreakdown = refundResource?.sellerPayableBreakdown;
    const refundGrossMinor = usdMinor(refundBreakdown?.grossAmount);
    const refundFeeMinor = usdMinor(refundBreakdown?.paypalFee);
    const refundNetMinor = usdMinor(refundBreakdown?.netAmount);
    if (refundBreakdown && refundGrossMinor !== null && refundFeeMinor !== null
      && refundNetMinor !== null && (refundGrossMinor !== 100
      || refundGrossMinor - refundFeeMinor !== refundNetMinor)) {
      anomalies.push('refund_breakdown_mismatch');
    }
    rows.push({ orderKeySuffix: key.slice(-8), paidGrossMinor: 100,
      refundMinor: refund ? 100 : 0, afterRefundMinor: refund ? 0 : 100,
      feeMinor, providerNetMinor, refundFeeMinor, refundNetMinor,
      breakdownComplete: !breakdown || [grossMinor, feeMinor, providerNetMinor].every(value => value !== null),
      refundBreakdownComplete: !refundBreakdown || [refundGrossMinor, refundFeeMinor, refundNetMinor].every(value => value !== null),
      anomalies });
  }
  return { environment: 'sandbox', scope: 'transaction_queries_only', currency: 'USD',
    paidOrders: rows.length, refundedOrders: rows.filter(row => row.refundMinor === 100).length,
    anomalies: rows.reduce((sum, row) => sum + row.anomalies.length, 0),
    settlementStatementVerified: false, rows };
}

module.exports = { reconcileSandboxPurchases };
