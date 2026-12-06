'use strict';

// Merchant-side sandbox offer. Only the signed quote crosses to the buyer;
// the signing key and PayPal client secret stay in the isolated merchant process.
const crypto = require('node:crypto');
const path = require('node:path');
const { validateConfig } = require('./sandbox.cjs');

const fail = code => new Error(`paypal_quote:${code}`);
const SERVICE_ID = 'sandbox-sample-file';
const CAPABILITY_ID = 'paypal-sandbox-sample-file';
const signingKeyRef = config => `payment.paypal.sandbox.quote.${crypto.createHash('sha256').update(config.clientId).digest('hex').slice(0, 24)}.privateJwk`;

async function publicTrust(config, privateJwk) {
  validateConfig(config);
  if (!privateJwk || privateJwk.kty !== 'EC' || privateJwk.crv !== 'P-256' ||
      !privateJwk.d || !privateJwk.x || !privateJwk.y) throw fail('signing_key_required');
  const jose = await import('jose');
  const publicJwk = { kty: 'EC', crv: 'P-256', x: privateJwk.x, y: privateJwk.y };
  const kid = await jose.calculateJwkThumbprint(publicJwk);
  return { environment: 'sandbox', provider: 'paypal',
    issuer: `tujimi-paypal-sandbox:${config.merchantId}`,
    merchantId: config.merchantId, applicationId: config.clientId,
    publicKeys: [{ ...publicJwk, kid, alg: 'ES256', use: 'sig' }] };
}

async function createSignedSandboxQuote({ config, privateJwk, buyerSubjectId, orderId = crypto.randomUUID(), now = new Date() }) {
  const trust = await publicTrust(config, privateJwk);
  if (!/^[A-Za-z0-9:_-]{3,128}$/.test(buyerSubjectId || '') ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(orderId || '') ||
      !(now instanceof Date) || !Number.isFinite(now.valueOf())) throw fail('invalid_request');
  const jose = await import('jose');
  const key = await jose.importJWK(privateJwk, 'ES256');
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.valueOf() + 60 * 60 * 1000).toISOString();
  const claims = {
    schemaVersion: 'payment-quote/1', environment: 'sandbox', provider: 'paypal',
    merchantId: config.merchantId, applicationId: config.clientId, orderId,
    buyerSubjectId, capabilityId: CAPABILITY_ID, serviceId: SERVICE_ID,
    serviceVersion: '1', quantity: 1, amountMinor: 100, currency: 'USD',
    issuedAt, expiresAt,
    refundTerms: '沙箱测试订单，可申请全额退款；不涉及真实资金。',
    deliveryTerms: '核实沙箱付款后交付一份测试文本文件。',
  };
  const compactJws = await new jose.CompactSign(Buffer.from(JSON.stringify({ issuer: trust.issuer, claims })))
    .setProtectedHeader({ alg: 'ES256', kid: trust.publicKeys[0].kid,
      typ: 'tujimi-sandbox-payment-quote+jws' })
    .sign(key);
  return { compactJws, trust, display: {
    merchantId: config.merchantId, service: '测试文件', amount: 'USD 1.00（沙箱虚拟资金）',
    refundTerms: claims.refundTerms, deliveryTerms: claims.deliveryTerms, expiresAt,
  } };
}

async function createSignedSandboxPaymentResult({ config, privateJwk, quote, orderKey, captureId, occurredAt }) {
  const trust = await publicTrust(config, privateJwk);
  if (quote.environment !== 'sandbox' || quote.provider !== 'paypal'
    || quote.merchantId !== config.merchantId || quote.applicationId !== config.clientId
    || quote.amountMinor !== 100 || quote.currency !== 'USD'
    || !/^[a-f0-9]{64}$/.test(orderKey || '') || !/^[A-Z0-9]{8,30}$/.test(captureId || '')) {
    throw fail('invalid_result');
  }
  const contract = require(path.resolve(__dirname, '../../../dist/authorization/payment-contract.js'));
  const claims = { schemaVersion: 'payment-result/1', environment: 'sandbox', provider: 'paypal',
    merchantId: config.merchantId, applicationId: config.clientId, orderId: quote.orderId,
    buyerSubjectId: quote.buyerSubjectId, quoteDigest: contract.paymentQuoteDigest(quote),
    orderKey, amountMinor: 100, currency: 'USD',
    receiptId: crypto.createHash('sha256').update(`${orderKey}:${captureId}`).digest('hex'),
    transactionId: captureId, status: 'paid', occurredAt };
  const jose = await import('jose');
  const key = await jose.importJWK(privateJwk, 'ES256');
  return new jose.CompactSign(Buffer.from(JSON.stringify({ issuer: trust.issuer, claims })))
    .setProtectedHeader({ alg: 'ES256', kid: trust.publicKeys[0].kid,
      typ: 'tujimi-sandbox-payment-result+jws' }).sign(key);
}

async function createSignedSandboxRefundResult({ config, privateJwk, buyerSubjectId, request, refundId, occurredAt }) {
  const trust = await publicTrust(config, privateJwk);
  if (!/^[A-Za-z0-9:_-]{3,128}$/.test(buyerSubjectId || '')
    || !/^[a-f0-9]{64}$/.test(request?.orderKey || '')
    || !/^[A-Z0-9]{8,30}$/.test(request?.captureId || '')
    || !/^[A-Z0-9]{8,30}$/.test(refundId || '')
    || request.amountMinor !== 100 || request.currency !== 'USD'
    || !Number.isFinite(Date.parse(request.requestedAt || ''))
    || !Number.isFinite(Date.parse(occurredAt || ''))) throw fail('invalid_refund_result');
  const claims = { schemaVersion: 'payment-refund/1', environment: 'sandbox', provider: 'paypal',
    merchantId: config.merchantId, applicationId: config.clientId, buyerSubjectId,
    ...request, refundId, status: 'refunded', occurredAt };
  const jose = await import('jose');
  const key = await jose.importJWK(privateJwk, 'ES256');
  return new jose.CompactSign(Buffer.from(JSON.stringify({ issuer: trust.issuer, claims })))
    .setProtectedHeader({ alg: 'ES256', kid: trust.publicKeys[0].kid,
      typ: 'tujimi-sandbox-payment-refund+jws' }).sign(key);
}

module.exports = { createSignedSandboxQuote, createSignedSandboxPaymentResult,
  createSignedSandboxRefundResult,
  publicTrust, signingKeyRef, SERVICE_ID, CAPABILITY_ID };
