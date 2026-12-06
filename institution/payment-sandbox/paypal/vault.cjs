'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const local = path.join(root, 'build/local-services/payment-sandbox/paypal');
const evidence = path.join(root, 'build/evidence/product-foundation-b4-2b');
const { validSecret, createPreflight, validateConfig } = require('./sandbox.cjs');
const report = data => console.log(JSON.stringify(data));

async function main() {
  const command = process.argv.slice(2).filter(x => x !== '--vault-worker')[0];
  if (!['--import', '--probe', '--check', '--init-quote-key', '--quote-server', '--merchant-server', '--webhook-events', '--webhook-resend', '--webhook-server', '--webhook-register', '--webhook-delete', '--reconcile'].includes(command)) throw new Error('paypal_preflight:invalid_command');
  if (!process.versions.electron) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_DEBUG;
    const child = require('node:child_process').spawn(require('electron'), [__filename, '--vault-worker', command],
      { env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (command === '--quote-server' || command === '--merchant-server' || command === '--webhook-server') {
      process.on('exit', () => {
        try {
          const file = path.join(local, 'merchant-quote-listener.json');
          const meta = JSON.parse(fsSync.readFileSync(file, 'utf8'));
          if (meta.pid === child.pid) fsSync.rmSync(file, { force: true });
        } catch { /* listener may already be gone */ }
      });
    }
    let pending = '';
    child.stdout.on('data', chunk => {
      pending += chunk.toString();
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
        try { const value = JSON.parse(line); if (value.tool === 'tujimi_paypal_preflight') report(value); } catch { /* no raw SDK/Chromium logs */ }
      }
    });
    child.on('error', () => { report({ tool: 'tujimi_paypal_preflight', error: 'worker_start_failed' }); process.exitCode = 1; });
    child.on('exit', async code => {
    if (command === '--quote-server' || command === '--merchant-server') await fs.rm(path.join(local, 'merchant-quote-listener.json'), { force: true }).catch(() => {});
    if (command === '--webhook-server') await fs.rm(path.join(local, 'real-webhook-listener.json'), { force: true }).catch(() => {});
      process.exitCode = Number.isInteger(code) ? code : 1;
    });
    const stopWorker = () => {
      if (command === '--quote-server' || command === '--merchant-server') {
        try {
          const file = path.join(local, 'merchant-quote-listener.json');
          const meta = JSON.parse(fsSync.readFileSync(file, 'utf8'));
          if (meta.pid === child.pid) fsSync.rmSync(file, { force: true });
        } catch { /* listener may already be gone */ }
      }
      child.kill();
    };
    process.on('SIGINT', stopWorker);
    process.on('SIGTERM', stopWorker);
    return;
  }
  const { app, safeStorage } = require('electron');
  app.setPath('userData', path.join(local, 'os-key-profile'));
  await app.whenReady();
  if (!safeStorage.isEncryptionAvailable()) throw new Error('paypal_preflight:os_encryption_unavailable');
  const { FileSecretStore } = require(path.join(root, 'dist/infrastructure/secret-store.js'));
  const { createElectronSafeStorageCipherAdapter } = require(path.join(root, 'dist/infrastructure/electron-safe-storage-cipher.js'));
  const { atomicWriteFile } = require(path.join(root, 'dist/infrastructure/fs-atomic.js'));
  const store = new FileSecretStore({ filePath: path.join(local, 'merchant-secrets.json'), cipher: createElectronSafeStorageCipherAdapter(safeStorage) });
  const configPath = path.join(local, 'config.json');
  if (command === '--reconcile') {
    const config = validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
    const secret = await store.get(config.clientSecretRef);
    if (!validSecret(secret)) throw new Error('paypal_preflight:secret_unavailable');
    const { MerchantOrderJournal } = require('./merchant-order.cjs');
    const journal = new MerchantOrderJournal(path.join(local, 'merchant-orders'));
    const { reconcileSandboxPurchases } = require('./merchant-reconciliation.cjs');
    const result = await reconcileSandboxPurchases({ config, secret, journal });
    const file = path.join(root, 'build/evidence/product-foundation-b4-3b/reconciliation.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await atomicWriteFile(file, JSON.stringify(result, null, 2));
    report({ tool: 'tujimi_paypal_preflight', status: 'sandbox_transaction_reconciled',
      paidOrders: result.paidOrders, refundedOrders: result.refundedOrders,
      anomalies: result.anomalies, settlementStatementVerified: false });
    app.exit(result.anomalies ? 1 : 0); return;
  }
  if (['--webhook-server', '--webhook-register', '--webhook-delete'].includes(command)) {
    const config = validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
    const secret = await store.get(config.clientSecretRef);
    if (!validSecret(secret)) throw new Error('paypal_preflight:secret_unavailable');
    const bindingPath = path.join(local, 'real-webhook-config.json');
    if (command === '--webhook-server') {
      await require('./real-webhook.cjs').startRealWebhook({ config, secret, local, atomicWriteFile, report, app });
      return;
    }
    const { sandboxRequest, accessToken } = require('./webhook-admin.cjs');
    const token = await accessToken(config, secret);
    if (command === '--webhook-register') {
      const listener = JSON.parse(await fs.readFile(path.join(local, 'real-webhook-listener.json'), 'utf8'));
      const publicUrl = new URL(process.env.DIGITALME_SANDBOX_WEBHOOK_URL || 'http://invalid/');
      if (publicUrl.protocol !== 'https:' || !/^[a-z0-9-]+\.trycloudflare\.com$/.test(publicUrl.hostname) ||
          publicUrl.pathname !== listener.route || publicUrl.search || publicUrl.hash || publicUrl.port) throw Error('paypal_webhook:public_url_rejected');
      const created = await sandboxRequest('/v1/notifications/webhooks', { token, method: 'POST', body: {
        url: publicUrl.href, event_types: [{ name: 'PAYMENT.CAPTURE.COMPLETED' }] } });
      if (!/^[A-Z0-9]{8,32}$/.test(created.id || '')) throw Error('paypal_webhook:registration_invalid');
      await atomicWriteFile(bindingPath, JSON.stringify({ webhookId: created.id, route: listener.route, publicUrl: publicUrl.href }));
      report({ tool: 'tujimi_paypal_preflight', status: 'real_sandbox_webhook_registered', webhookIdSuffix: created.id.slice(-6) });
    } else {
      const binding = JSON.parse(await fs.readFile(bindingPath, 'utf8'));
      if (!/^[A-Z0-9]{8,32}$/.test(binding.webhookId || '')) throw Error('paypal_webhook:registration_invalid');
      await sandboxRequest(`/v1/notifications/webhooks/${binding.webhookId}`, { token, method: 'DELETE' });
      await fs.rm(bindingPath, { force: true });
      report({ tool: 'tujimi_paypal_preflight', status: 'real_sandbox_webhook_deleted' });
    }
    app.exit(0); return;
  }
  if (command === '--webhook-events' || command === '--webhook-resend') {
    const config = validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
    const secret = await store.get(config.clientSecretRef);
    if (!validSecret(secret)) throw new Error('paypal_preflight:secret_unavailable');
    const { sandboxRequest, accessToken } = require('./webhook-admin.cjs');
    const token = await accessToken(config, secret);
    const result = await sandboxRequest('/v1/notifications/webhooks-events?page_size=50', { token });
    const subscriptions = await sandboxRequest('/v1/notifications/webhooks', { token });
    const binding = await fs.readFile(path.join(local, 'real-webhook-config.json'), 'utf8')
      .then(JSON.parse, () => null);
    const journalDir = path.join(local, 'merchant-orders');
    const results = (await fs.readdir(journalDir)).filter(name => /^[a-f0-9]{64}\.result\.json$/.test(name));
    const captures = new Set();
    for (const name of results) {
      const receipt = JSON.parse(await fs.readFile(path.join(journalDir, name), 'utf8'));
      if (typeof receipt.captureId === 'string') captures.add(receipt.captureId);
    }
    const events = Array.isArray(result.events) ? result.events : [];
    const matches = events.filter(event => event.event_type === 'PAYMENT.CAPTURE.COMPLETED' && captures.has(event.resource?.id));
    if (command === '--webhook-resend') {
      if (!binding || matches.length !== 1 || !/^[A-Za-z0-9-]{8,80}$/.test(matches[0].id || '') ||
          !Array.isArray(subscriptions.webhooks) || !subscriptions.webhooks.some(hook => hook.id === binding.webhookId && hook.url === binding.publicUrl)) {
        throw Error('paypal_webhook:resend_not_allowed');
      }
      await sandboxRequest(`/v1/notifications/webhooks-events/${matches[0].id}/resend`, {
        token, method: 'POST', body: { webhook_ids: [binding.webhookId] } });
      report({ tool: 'tujimi_paypal_preflight', status: 'sandbox_webhook_resend_requested' });
      app.exit(0); return;
    }
    report({ tool: 'tujimi_paypal_preflight', status: 'sandbox_webhook_events_checked', total: events.length,
      registered: !!binding && Array.isArray(subscriptions.webhooks) && subscriptions.webhooks.some(hook => hook.id === binding.webhookId && hook.url === binding.publicUrl),
      webhookIdSuffixes: Array.isArray(subscriptions.webhooks) ? subscriptions.webhooks.map(hook => String(hook.id || '').slice(-6)) : [],
      matches: matches.map(event => ({ eventId: event.id, captureIdSuffix: event.resource.id.slice(-6) })) });
    app.exit(0); return;
  }
  if (command === '--init-quote-key' || command === '--quote-server' || command === '--merchant-server') {
    const config = validateConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
    const quote = require('./merchant-quote.cjs');
    const ref = quote.signingKeyRef(config);
    let encoded = await store.get(ref);
    let created = false;
    if (!encoded && command === '--init-quote-key') {
      const jose = await import('jose');
      const pair = await jose.generateKeyPair('ES256', { extractable: true });
      encoded = JSON.stringify(await jose.exportJWK(pair.privateKey));
      await store.put(ref, encoded);
      created = true;
    }
    if (!encoded) throw new Error('paypal_preflight:quote_key_missing');
    const privateJwk = JSON.parse(encoded);
    const trust = await quote.publicTrust(config, privateJwk);
    await atomicWriteFile(path.join(local, 'merchant-trust.json'), JSON.stringify(trust, null, 2));
    if (command === '--merchant-server') {
      const secret = await store.get(config.clientSecretRef);
      if (!validSecret(secret)) throw new Error('paypal_preflight:secret_unavailable');
      const { startMerchantServer } = require('./merchant-server.cjs');
      await startMerchantServer({ config, secret, privateJwk, trust, local, atomicWriteFile, report, app });
      return;
    }
    if (command === '--quote-server') {
      const route = `/quote/${crypto.randomBytes(24).toString('hex')}`;
      const listenerFile = path.join(local, 'merchant-quote-listener.json');
      let origin, served = 0;
      const server = http.createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        const reject = status => { res.writeHead(status); res.end('Rejected'); };
        if (!origin || req.headers.host !== new URL(origin).host || req.headers.origin ||
            req.method !== 'POST' || req.url !== route ||
            !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reject(403);
        try {
          if (++served > 20) throw new Error('limit');
          const chunks = []; let size = 0;
          for await (const chunk of req) { size += chunk.length; if (size > 2048) throw new Error('too_large'); chunks.push(chunk); }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || Object.keys(body).length !== 1) throw new Error('invalid_request');
          const signed = await quote.createSignedSandboxQuote({ config, privateJwk, buyerSubjectId: body.buyerSubjectId });
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.writeHead(200); res.end(JSON.stringify({ compactJws: signed.compactJws, display: signed.display }));
        } catch { reject(400); }
      });
      server.requestTimeout = 10000; server.headersTimeout = 10000; server.maxConnections = 8;
      server.listen(0, '127.0.0.1', async () => {
        origin = `http://127.0.0.1:${server.address().port}`;
        await atomicWriteFile(listenerFile, JSON.stringify({
          pid: process.pid, url: `${origin}${route}`, trust,
        }, null, 2));
        report({ tool: 'tujimi_paypal_preflight', status: 'sandbox_quote_listener_ready',
          port: server.address().port, merchantId: config.merchantId, keyId: trust.publicKeys[0].kid,
          osEncryptedStorage: true, paymentReady: false });
      });
      const stop = () => { server.closeAllConnections(); server.close(() => {
        void fs.rm(listenerFile, { force: true }).finally(() => app.quit());
      }); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
      setTimeout(stop, 10 * 60 * 1000).unref();
      return;
    }
    report({ tool: 'tujimi_paypal_preflight', status: created ? 'sandbox_quote_key_created' : 'sandbox_quote_key_reused',
      merchantId: config.merchantId, keyId: trust.publicKeys[0].kid, osEncryptedStorage: true, paymentReady: false });
    app.exit(0); return;
  }
  if (command !== '--import') {
    const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const preflight = await createPreflight(config, store.accessor());
    const result = { tool: 'tujimi_paypal_preflight', at: new Date().toISOString(), ...preflight.summary,
      osEncryptedStorage: true, ...(command === '--probe' ? { probe: await preflight.probe() } : {}) };
    if (command === '--probe') await atomicWriteFile(path.join(evidence, 'paypal-api-probe.json'), JSON.stringify(result, null, 2));
    report(result);
    const failed = command === '--probe' && (result.probe.oauth !== 'passed' || result.probe.orderQuery !== 'authenticated_resource_not_found');
    app.exit(failed ? 1 : 0); return;
  }
  // Local-only, one-use browser intake. No credentials in CLI arguments, URLs,
  // tool responses, browser storage or plaintext files. Never tunnel this port.
  const observed = JSON.parse(await fs.readFile(path.join(local, 'observed-console-config.json'), 'utf8'));
  validateConfig(observed);
  const nonce = crypto.randomBytes(32).toString('hex');
  let consumed = false, origin;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // Preserve a same-origin Origin on POST; no-referrer can produce Origin:null.
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reject = status => { res.writeHead(status); res.end('Request rejected'); };
    if (req.headers.host !== new URL(origin).host || consumed) return reject(403);
    if (req.method === 'GET' && req.url === `/${nonce}`) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(`<!doctype html><html lang="zh"><title>兔机米测试凭据</title><h1>保存测试凭据</h1><p>仅保存到本机加密存储。</p><form method="post" action="/${nonce}" autocomplete="off"><label>Client ID<input name="clientId" required autocomplete="off"></label><label>Secret<input name="secret" type="password" required autocomplete="off"></label><button>加密保存</button></form></html>`);
    }
    if (req.method !== 'POST' || req.url !== `/${nonce}` || req.headers.origin !== origin || !/^application\/x-www-form-urlencoded(?:;|$)/.test(req.headers['content-type'] || '')) {
      report({ tool: 'tujimi_paypal_preflight', status: 'intake_request_rejected', methodValid: req.method === 'POST', routeValid: req.url === `/${nonce}`, originValid: req.headers.origin === origin, originAbsentOrNull: !req.headers.origin || req.headers.origin === 'null', contentTypeValid: /^application\/x-www-form-urlencoded(?:;|$)/.test(req.headers['content-type'] || '') });
      return reject(403);
    }
    consumed = true;
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 4096) throw new Error('too_large'); chunks.push(chunk); }
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const clientId = form.get('clientId'), secret = form.get('secret');
      // Bind to the application and account observed in this provisioning session.
      if (clientId !== observed.clientId || !validSecret(secret)) throw new Error('invalid_credential');
      const config = observed;
      const existing = await store.get(config.clientSecretRef);
      if (existing && existing !== secret) throw new Error('existing_credential_preserved');
      if (!existing) await store.put(config.clientSecretRef, secret);
      await atomicWriteFile(configPath, JSON.stringify(config, null, 2));
      res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<h1>已加密保存</h1><p>本次入口已关闭。</p>');
      report({ tool: 'tujimi_paypal_preflight', status: 'credentials_encrypted', paymentReady: false });
    } catch { reject(400); report({ tool: 'tujimi_paypal_preflight', error: 'import_failed', paymentReady: false }); }
    finally { server.close(() => app.quit()); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  server.listen(0, '127.0.0.1', () => {
    origin = `http://127.0.0.1:${server.address().port}`;
    report({ tool: 'tujimi_paypal_preflight', status: 'one_time_local_intake_ready', url: `${origin}/${nonce}` });
  });
  setTimeout(() => { server.closeAllConnections(); server.close(() => app.quit()); }, 20 * 60 * 1000).unref();
}

main().catch(error => {
  report({ tool: 'tujimi_paypal_preflight', error: /^paypal_preflight:[a-z_]+$/.test(error.message) ? error.message : 'paypal_preflight:failed', paymentReady: false });
  if (process.versions.electron) require('electron').app.exit(1); else process.exitCode = 1;
});
