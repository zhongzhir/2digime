'use strict';

// Local, explicitly enabled Sandbox fixture. The buyer never receives merchant credentials.
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { createSignedSandboxQuote, createSignedSandboxPaymentResult,
  createSignedSandboxRefundResult } = require('./merchant-quote.cjs');
const { verifySandboxPurchaseProof } = require('./merchant-purchase.cjs');
const { MerchantOrderJournal, createMerchantOrderService } = require('./merchant-order.cjs');
const { createSandboxRefundService } = require('./merchant-refund.cjs');

async function startMerchantServer({ config, secret, privateJwk, trust, local, atomicWriteFile, report, app, dispatch }) {
  const nonce = crypto.randomBytes(24).toString('hex');
  const quoteRoute = `/quote/${nonce}`;
  const purchaseRoute = `/purchase/${nonce}`;
  const statusRoute = `/status/${nonce}`;
  const refundRoute = `/refund/${nonce}`;
  const refundStatusRoute = `/refund-status/${nonce}`;
  const listenerFile = path.join(local, 'merchant-quote-listener.json');
  const journal = new MerchantOrderJournal(path.join(local, 'merchant-orders'));
  let origin;
  let quotesServed = 0;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const reject = (status = 403) => { res.writeHead(status); res.end('Rejected'); };
    if (!origin || req.headers.host !== new URL(origin).host || req.headers.origin) return reject();
    const pathname = new URL(req.url || '/', origin).pathname;
    if (req.method === 'GET' && (pathname === '/paypal/return' || pathname === '/paypal/cancel')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.writeHead(200);
      return res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><title>兔机米测试支付</title><p>请回到兔机米，点击「检查付款结果」。</p></html>');
    }
    if (req.method !== 'POST' || ![quoteRoute, purchaseRoute, statusRoute, refundRoute, refundStatusRoute].includes(req.url)
      || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reject();
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 48_000) throw Error('oversize');
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (req.url === quoteRoute) {
        if (++quotesServed > 20 || !payload || Object.keys(payload).join(',') !== 'buyerSubjectId') throw Error('invalid_quote_request');
        const signed = await createSignedSandboxQuote({ config, privateJwk, buyerSubjectId: payload.buyerSubjectId });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.writeHead(200);
        return res.end(JSON.stringify({ compactJws: signed.compactJws, display: signed.display }));
      }
      if (req.url === refundRoute || req.url === refundStatusRoute) {
        if (!payload || Object.keys(payload).sort().join(',') !==
            'attempt,buyerSubjectId,compactJws,grant,proofThread,refundRequest,resultEvidence') throw Error('invalid_refund_payload');
        const proof = { attempt: payload.attempt, buyerSubjectId: payload.buyerSubjectId,
          compactJws: payload.compactJws, grant: payload.grant, proofThread: payload.proofThread };
        const verified = await verifySandboxPurchaseProof({ payload: proof, trust,
          now: new Date().toISOString(), allowRevoked: true });
        const contract = require(path.resolve(__dirname, '../../../dist/authorization/payment-contract.js'));
        const paid = await contract.verifySandboxPaymentResult({ compactJws: payload.resultEvidence,
          trust, subjectId: verified.buyerSubjectId, now: new Date().toISOString() });
        const saved = await journal.read(verified.orderKey, 'result');
        const request = payload.refundRequest;
        if (!saved || saved.compactJws !== payload.resultEvidence ||
            paid.claims.status !== 'paid' || paid.claims.orderKey !== verified.orderKey ||
            paid.claims.transactionId !== saved.captureId ||
            paid.claims.quoteDigest !== contract.paymentQuoteDigest(verified.quote.claims) ||
            !request || Object.keys(request).sort().join(',') !== 'amountMinor,captureId,currency,orderKey,requestedAt' ||
            request.orderKey !== verified.orderKey || request.captureId !== saved.captureId ||
            request.amountMinor !== 100 || request.currency !== 'USD' ||
            !Number.isFinite(Date.parse(request.requestedAt))) throw Error('refund_binding_invalid');
        const authorizeRefund = async info => info.action === 'refund' && info.orderKey === verified.orderKey
          && info.buyerSubjectId === verified.buyerSubjectId && info.amountMinor === 100
          && info.confirmed === true;
        const refundService = createSandboxRefundService({ config, secret, journal,
          authorize: authorizeRefund, dispatch });
        let refund = req.url === refundRoute
          ? await refundService.request({ orderKey: verified.orderKey,
            buyerSubjectId: verified.buyerSubjectId, confirmed: true })
          : await refundService.inspect({ orderKey: verified.orderKey,
            buyerSubjectId: verified.buyerSubjectId });
        if (refund.status === 'refunded') {
          const old = await journal.read(verified.orderKey, 'refund-evidence');
          let recorded = old;
          if (!recorded) {
            const compactJws = await createSignedSandboxRefundResult({ config, privateJwk,
              buyerSubjectId: verified.buyerSubjectId, request, refundId: refund.refundId,
              occurredAt: new Date().toISOString() });
            try { await journal.writeOnce(verified.orderKey, 'refund-evidence', { refundId: refund.refundId, compactJws }); }
            catch (error) { if (!/journal_conflict/.test(error.message || '')) throw error; }
            recorded = await journal.read(verified.orderKey, 'refund-evidence');
          }
          if (recorded?.refundId !== refund.refundId) throw Error('refund_evidence_conflict');
          refund = { status: 'refunded', refundEvidence: recorded.compactJws };
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.writeHead(200);
        return res.end(JSON.stringify(refund));
      }
      const verified = await verifySandboxPurchaseProof({ payload, trust,
        now: new Date().toISOString(), requireCurrent: req.url === purchaseRoute,
        allowRevoked: req.url === statusRoute });
      const consent = async info => info.orderKey === verified.orderKey
        && info.buyerSubjectId === verified.buyerSubjectId && info.amountMinor === 100
        && info.confirmed === true && verified.grant.status === 'granted'
        && Date.parse(verified.grant.expiresAt || '') > Date.now();
      const service = createMerchantOrderService({ config, secret, journal, authorize: consent, dispatch });
      let result;
      if (req.url === purchaseRoute) {
        result = await service.start({ orderKey: verified.orderKey,
          buyerSubjectId: verified.buyerSubjectId, amountMinor: 100, confirmed: true,
          returnUrl: `${origin}/paypal/return`, cancelUrl: `${origin}/paypal/cancel` });
      } else {
        try {
          result = await service.inspect({ orderKey: verified.orderKey,
            buyerSubjectId: verified.buyerSubjectId });
          if (result.status === 'approved' && await consent({ action: 'capture_order',
            orderKey: verified.orderKey, buyerSubjectId: verified.buyerSubjectId,
            amountMinor: 100, confirmed: true })) {
            result = await service.capture({ orderKey: verified.orderKey,
              buyerSubjectId: verified.buyerSubjectId, confirmed: true });
          }
        } catch (error) {
          if (!/paypal_order:unknown_order/.test(error.message || '')) throw error;
          result = { status: 'unknown', financialFactAccepted: false };
        }
        if (result.status === 'paid' && result.captureId) {
          let recorded = await journal.read(verified.orderKey, 'result');
          if (!recorded) {
            const compactJws = await createSignedSandboxPaymentResult({ config, privateJwk,
              quote: verified.quote.claims, orderKey: verified.orderKey,
              captureId: result.captureId, occurredAt: new Date().toISOString() });
            try { await journal.writeOnce(verified.orderKey, 'result', { captureId: result.captureId, compactJws }); }
            catch (error) { if (!/journal_conflict/.test(error.message || '')) throw error; }
            recorded = await journal.read(verified.orderKey, 'result');
          }
          if (!recorded || recorded.captureId !== result.captureId) throw Error('payment_result_conflict');
          result = { status: 'paid', resultEvidence: recorded.compactJws };
        } else if (result.status === 'awaiting_buyer') {
          const created = await journal.read(verified.orderKey, 'created');
          if (created?.approvalUrl) result = { ...result, approvalUrl: created.approvalUrl };
        }
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.writeHead(200);
      return res.end(JSON.stringify(result));
    } catch { return reject(400); }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 15_000;
  server.maxConnections = 8;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  await atomicWriteFile(listenerFile, JSON.stringify({ pid: process.pid,
    url: `${origin}${quoteRoute}`, purchaseUrl: `${origin}${purchaseRoute}`,
    statusUrl: `${origin}${statusRoute}`, refundUrl: `${origin}${refundRoute}`,
    refundStatusUrl: `${origin}${refundStatusRoute}`, trust }, null, 2));
  report({ tool: 'tujimi_paypal_preflight', status: 'sandbox_merchant_listener_ready',
    port: server.address().port, merchantId: config.merchantId,
    osEncryptedStorage: true, paymentReady: true });
  let stopping;
  const stop = () => {
    if (stopping) return stopping;
    stopping = new Promise(resolve => {
      server.closeAllConnections();
      server.close(async () => {
        await fs.rm(listenerFile, { force: true }).catch(() => {});
        app.quit();
        resolve();
      });
    });
    return stopping;
  };
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  setTimeout(() => { void stop(); }, 20 * 60 * 1000).unref();
  return { origin, quoteUrl: `${origin}${quoteRoute}`, purchaseUrl: `${origin}${purchaseRoute}`,
    statusUrl: `${origin}${statusRoute}`, refundUrl: `${origin}${refundRoute}`,
    refundStatusUrl: `${origin}${refundStatusRoute}`, close: stop };
}

module.exports = { startMerchantServer };
