'use strict';

// Disposable reachability probe, NOT a payment webhook processor. Untrusted
// simulator input never creates an order, receipt, identity or paid status.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const EVENT = 'PAYMENT.CAPTURE.COMPLETED';

function observation(raw, headers) {
  const body = JSON.parse(raw.toString('utf8'));
  if (body.event_type !== EVENT) throw new Error('unexpected_test_event');
  return { receivedAt: new Date().toISOString(), eventType: EVENT,
    bodySha256: crypto.createHash('sha256').update(raw).digest('hex'),
    transmissionHeadersPresent: ['paypal-transmission-id', 'paypal-transmission-time', 'paypal-transmission-sig', 'paypal-cert-url', 'paypal-auth-algo'].every(k => typeof headers[k] === 'string' && headers[k].length > 0),
    signatureVerified: false, associatedWithApp: false, financialFactAccepted: false, paymentReady: false };
}

function createListener({ route, save, verify }) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST' || req.url !== route || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      res.writeHead(404); return res.end();
    }
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 64 * 1024) throw new Error('too_large'); chunks.push(chunk); }
      const result = observation(Buffer.concat(chunks), req.headers);
      if (verify) {
        const proof = await verify(Buffer.concat(chunks), req.headers);
        if (!proof || proof.verified !== true || proof.bodySha256 !== result.bodySha256) throw new Error('invalid_signature');
        result.signatureVerified = true;
      }
      await save(result); // Durably record only redacted test evidence before ACK.
      res.writeHead(200); res.end('Sandbox reachability observed');
    } catch { res.writeHead(400); res.end('Rejected'); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  server.maxConnections = 8;
  return server;
}

if (require.main === module) {
  const root = path.resolve(__dirname, '../../..');
  const out = path.join(root, 'build/evidence/product-foundation-b4-2b');
  const { atomicWriteFile } = require(path.join(root, 'dist/infrastructure/fs-atomic.js'));
  const route = `/sandbox-reachability/${crypto.randomBytes(24).toString('hex')}`;
  let count = 0;
  const verifiedMode = process.argv.includes('--verify-simulator');
  const server = createListener({ route, ...(verifiedMode ? { verify: (raw, headers) =>
    require('./webhook-verification.cjs').verifyWebhook(raw, headers, 'WEBHOOK_ID', { allowSimulator: true }) } : {}), save: async result => {
    count += 1;
    if (count > 8) throw new Error('probe_limit');
    await atomicWriteFile(path.join(out, `paypal-callback-${count}.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ status: 'test_callback_received', count, ...result }));
  } });
  server.listen(0, '127.0.0.1', async () => {
    const status = { status: 'isolated_listener_ready', port: server.address().port, route,
      verification: verifiedMode ? 'official_simulator_signature' : 'reachability_only', paymentReady: false };
    await fs.mkdir(out, { recursive: true });
    await atomicWriteFile(path.join(out, 'paypal-callback-listener.json'), JSON.stringify(status));
    console.log(JSON.stringify(status));
  });
  const stop = () => { server.closeAllConnections(); server.close(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  setTimeout(stop, 20 * 60 * 1000).unref();
}

module.exports = { observation, createListener };
