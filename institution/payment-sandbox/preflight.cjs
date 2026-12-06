'use strict';

// Isolated merchant secrets reuse FileSecretStore + OS-backed Electron safeStorage.
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const local = path.join(root, 'build/local-services/payment-sandbox/alipay');
const configPath = path.join(local, 'config.json');

async function main() {
  const args = process.argv.slice(2).filter(x => x !== '--vault-worker');
  const prepare = args[0] === '--prepare-key';
  if (prepare ? args.length !== 2 || !/^\d{16}$/.test(args[1]) : args.length > 1 || (args[0] && args[0] !== '--probe')) {
    throw new Error('sandbox_preflight:invalid_arguments');
  }
  if (!prepare) {
    try { await fs.access(configPath); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('sandbox_preflight:config_unreadable');
      console.log(JSON.stringify({ status: 'awaiting_sandbox_configuration', paymentReady: false, externalProbeExecuted: false }));
      return;
    }
  }
  if (!process.versions.electron) {
    const { spawnSync } = require('node:child_process');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_DEBUG;
    const child = spawnSync(require('electron'), [__filename, '--vault-worker', ...args], {
      env, windowsHide: true, encoding: 'utf8', timeout: 30_000,
    });
    if (child.status !== 0) {
      // Preserve only our own fixed failure codes, never raw Chromium/SDK messages.
      const errorLine = child.stderr?.trim().split(/\r?\n/).findLast(s => s.startsWith('{'));
      let code;
      try { code = JSON.parse(errorLine).error; } catch { /* no trusted report */ }
      throw new Error(/^sandbox_preflight:[a-z_]+$/.test(code || '') ? code : 'sandbox_preflight:isolated_worker_failed');
    }
    // Only the small whitelist report is forwarded; never forward SDK/Chromium stderr.
    const line = child.stdout.trim().split(/\r?\n/).findLast(s => s.startsWith('{'));
    if (!line) throw new Error('sandbox_preflight:worker_report_missing');
    console.log(line);
    return;
  }
  const { app, safeStorage } = require('electron');
  app.setPath('userData', path.join(local, 'os-key-profile'));
  await app.whenReady();
  try {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('sandbox_preflight:os_encryption_unavailable');
    const { FileSecretStore } = require(path.join(root, 'dist/infrastructure/secret-store.js'));
    const { createElectronSafeStorageCipherAdapter } = require(path.join(root, 'dist/infrastructure/electron-safe-storage-cipher.js'));
    const secrets = new FileSecretStore({ filePath: path.join(local, 'merchant-secrets.json'),
      cipher: createElectronSafeStorageCipherAdapter(safeStorage) });
    if (prepare) {
      const appId = args[1]; const ref = `payment.alipay.sandbox.${appId}.privateKey`;
      const crypto = require('node:crypto');
      // Preserve any existing key; rotating the application's signing key requires a separate decision.
      const existing = await secrets.get(ref);
      const key = existing ? crypto.createPrivateKey(existing) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
      if (!existing) await secrets.put(ref, key.export({ format: 'pem', type: 'pkcs8' }));
      await fs.writeFile(path.join(local, `application-public-key-${appId}.pem`), crypto.createPublicKey(key).export({ format: 'pem', type: 'spki' }));
      console.log(JSON.stringify({ status: 'local_key_prepared', appId, externalConfigurationChanged: false }));
    } else {
      let config;
      try { config = JSON.parse(await fs.readFile(configPath, 'utf8')); }
      catch { throw new Error('sandbox_preflight:config_unreadable'); }
      const { createSandboxPreflight } = require('./alipay-sandbox.cjs');
      const client = await createSandboxPreflight(config, secrets.accessor());
      console.log(JSON.stringify({ status: 'local_configuration_checked', ...client.summary,
        externalProbeExecuted: args[0] === '--probe', ...(args[0] === '--probe' ? { probe: await client.probe() } : {}) }));
    }
  } finally { app.quit(); }
}

main().catch(error => {
  const code = /^sandbox_preflight:[a-z_]+$/.test(error.message) ? error.message : 'sandbox_preflight:failed';
  console.error(JSON.stringify({ error: code, paymentReady: false }));
  if (process.versions.electron) require('electron').app.exit(1);
  else process.exitCode = 1;
});
