'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { verifyWebhook } = require('./webhook-verification.cjs');
const { MerchantOrderJournal, createMerchantOrderService } = require('./merchant-order.cjs');

async function acceptCaptureEvent({ raw, headers, webhookId, config, secret, journal, verify = verifyWebhook, service }) {
  const checked = await verify(raw, headers, webhookId);
  const event = JSON.parse(raw.toString('utf8'));
  if (event.event_type !== 'PAYMENT.CAPTURE.COMPLETED' || !/^[A-Za-z0-9-]{8,80}$/.test(event.id || '')) throw Error('paypal_webhook:event_rejected');
  const resource = event.resource;
  const orderId = resource?.supplementary_data?.related_ids?.order_id;
  const captureId = resource?.id;
  if (!/^[A-Z0-9]{8,30}$/.test(orderId || '') || !/^[A-Z0-9]{8,30}$/.test(captureId || '') ||
      resource.status !== 'COMPLETED' || resource.amount?.currency_code !== 'USD' || resource.amount?.value !== '1.00' ||
      resource.payee?.merchant_id !== config.merchantId) throw Error('paypal_webhook:resource_mismatch');
  const files = (await fs.readdir(journal.dir)).filter(name => /^[a-f0-9]{64}\.created\.json$/.test(name));
  let key, buyerSubjectId;
  for (const name of files) {
    const candidate = name.slice(0, 64);
    const created = await journal.read(candidate, 'created');
    if (created.paypalOrderId !== orderId) continue;
    if (key) throw Error('paypal_webhook:ambiguous_order');
    const intent = await journal.read(candidate, 'intent');
    const result = await journal.read(candidate, 'result');
    if (!intent || !result || result.captureId !== captureId) throw Error('paypal_webhook:unsettled_order');
    key = candidate; buyerSubjectId = intent.buyerSubjectId;
  }
  if (!key) throw Error('paypal_webhook:unknown_order');
  const orderService = service || createMerchantOrderService({ config, secret, journal, authorize: async () => false });
  const inspected = await orderService.inspect({ orderKey: key, buyerSubjectId });
  if (inspected.status !== 'paid' || inspected.captureId !== captureId) throw Error('paypal_webhook:provider_mismatch');
  const record = { eventId: event.id, captureId, paypalOrderId: orderId,
    transmissionId: checked.transmissionId, bodySha256: checked.bodySha256, at: new Date().toISOString() };
  let duplicate = false;
  try { await journal.writeOnce(key, 'webhook', record); }
  catch (error) {
    if (!/journal_conflict/.test(error.message || '')) throw error;
    const prior = await journal.read(key, 'webhook');
    if (prior?.eventId !== event.id || prior.captureId !== captureId) throw Error('paypal_webhook:conflict');
    duplicate = true;
  }
  return { accepted: true, duplicate, orderKeySuffix: key.slice(-8) };
}

async function startRealWebhook({ config, secret, local, atomicWriteFile, report, app }) {
  const journal = new MerchantOrderJournal(path.join(local, 'merchant-orders'));
  const route = `/webhook/${crypto.randomBytes(24).toString('hex')}`;
  const listenerFile = path.join(local, 'real-webhook-listener.json');
  const configFile = path.join(local, 'real-webhook-config.json');
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reject = status => { res.writeHead(status); res.end('Rejected'); };
    if (req.method !== 'POST' || req.url !== route || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reject(404);
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 65536) throw Error('too_large'); chunks.push(chunk); }
      const raw = Buffer.concat(chunks);
      const binding = JSON.parse(await fs.readFile(configFile, 'utf8'));
      if (!/^[A-Z0-9]{8,32}$/.test(binding.webhookId || '') || binding.route !== route) throw Error('unbound');
      const result = await acceptCaptureEvent({ raw, headers: req.headers, webhookId: binding.webhookId,
        config, secret, journal });
      report({ tool: 'tujimi_paypal_preflight', status: 'real_sandbox_webhook_accepted', orderKeySuffix: result.orderKeySuffix });
      res.writeHead(204); res.end();
    } catch (error) {
      const code = /^paypal_webhook:[a-z_]+$/.test(error.message || '') ? error.message : 'paypal_webhook:rejected';
      report({ tool: 'tujimi_paypal_preflight', status: 'sandbox_webhook_rejected', code });
      reject(400);
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 15000; server.maxConnections = 8;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await atomicWriteFile(listenerFile, JSON.stringify({ pid: process.pid, port: server.address().port, route }));
  report({ tool: 'tujimi_paypal_preflight', status: 'real_sandbox_webhook_listener_ready', port: server.address().port });
  const stop = () => { server.closeAllConnections(); server.close(() => { void fs.rm(listenerFile, { force: true }).finally(() => app.quit()); }); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  setTimeout(stop, 60 * 60 * 1000).unref();
}

module.exports = { acceptCaptureEvent, startRealWebhook };
