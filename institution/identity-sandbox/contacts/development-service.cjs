'use strict';
// Loopback-only synthetic service. Stable keys, database volume and relay files survive restart.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');
const ROOT = path.resolve(__dirname, '../../..');
const docker = args => {
  try { return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error(`Local Docker ${args[0]} failed`); } // Never print command arguments containing development secrets.
};
const audience = 'https://identity.tujimi.example/registry';

async function startDevelopmentService({ directory = path.join(ROOT, 'build/local-services/b3-3b'), ports = [43231,43232,43233,43234] } = {}) {
  const resolved = path.resolve(directory), base = path.join(ROOT, 'build/local-services') + path.sep;
  if (!resolved.startsWith(base)) throw new Error('Development files must stay in ignored build/local-services');
  await fs.mkdir(resolved, { recursive: true });
  const jose = await import('jose');
  const configPath = path.join(resolved, 'private-config.json');
  let config;
  try { config = JSON.parse(await fs.readFile(configPath, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const receipt = await jose.generateKeyPair('ES256', { extractable: true });
    const oidc = await jose.generateKeyPair('RS256', { extractable: true });
    const suffix = crypto.randomBytes(6).toString('hex');
    config = { ports, container: `tujimi-b33b-${suffix}`, volume: `tujimi-b33b-${suffix}-data`, password: crypto.randomBytes(24).toString('hex'),
      receiptPrivate: { ...await jose.exportJWK(receipt.privateKey), kid: 'b33b-receipt', alg: 'ES256', use: 'sig' },
      receiptPublic: { ...await jose.exportJWK(receipt.publicKey), kid: 'b33b-receipt', alg: 'ES256', use: 'sig' },
      oidcPrivate: { ...await jose.exportJWK(oidc.privateKey), kid: 'local-oidc-b32c', alg: 'RS256', use: 'sig' } };
    await fs.writeFile(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
  }
  if (!/^tujimi-b33b-[a-f0-9]{12}$/.test(config.container) || config.volume !== config.container + '-data') throw new Error('Unexpected development container');
  let exists = false;
  try { docker(['inspect', '--format', '{{.Name}}', config.container]); exists = true; } catch {}
  if (exists) docker(['start', config.container]);
  else docker(['run', '-d', '--name', config.container, '--label', 'tujimi.scope=b33b-synthetic-development',
    '-p', `127.0.0.1:${config.ports[0]}:5432`, '-v', `${config.volume}:/var/lib/postgresql/data`,
    '-e', `POSTGRES_PASSWORD=${config.password}`, '-e', 'POSTGRES_DB=tujimi_contacts', 'postgres:17-alpine']);
  const databaseUrl = `postgresql://postgres:${config.password}@127.0.0.1:${config.ports[0]}/tujimi_contacts`;
  const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1000 });
  let provider, runtime, server;
  async function close() {
    if (server?.listening) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    await runtime?.close(); await provider?.close(); await pool.end();
    docker(['stop', config.container]); // Deliberately retain container and named volume.
  }
  try {
    const deadline = Date.now() + 60_000;
    while (true) {
      try { await pool.query('SELECT 1'); break; } catch (error) {
        if (Date.now() >= deadline) throw new Error('Local development database did not become ready');
        await new Promise(r => setTimeout(r, 400));
      }
    }
    const callback = `http://127.0.0.1:${config.ports[3]}/callback`;
    provider = await require('../auth0/local-tujimi-provider.cjs').startLocalTujimiProvider({
      port: config.ports[1], callback, audience, privateJwk: config.oidcPrivate,
      accountIds: ['synthetic-alice', 'synthetic-bob', 'synthetic-carol', 'synthetic-ui-alice', 'synthetic-ui-bob'],
    });
    const { FileRelayStore, createRelayServer, resolveTujimiIdentityRegistryRuntime } = require(path.join(ROOT, 'dist/relay-service/server'));
    const baseUrl = `http://127.0.0.1:${config.ports[2]}`, store = new FileRelayStore(path.join(resolved, 'relay'));
    const receiptIssuer = 'https://development.tujimi.example';
    runtime = await resolveTujimiIdentityRegistryRuntime({
      TUJIMI_IDENTITY_REGISTRY_DATABASE_URL: databaseUrl, TUJIMI_IDENTITY_REGISTRY_OIDC_ISSUER: provider.issuer,
      TUJIMI_IDENTITY_REGISTRY_OIDC_AUDIENCE: audience, TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_URI: provider.jwksUri,
      TUJIMI_IDENTITY_REGISTRY_STRONG_AMR_VALUES: 'otp', TUJIMI_IDENTITY_REGISTRY_RECEIPT_ISSUER: receiptIssuer,
      TUJIMI_IDENTITY_REGISTRY_RECEIPT_AUDIENCE: 'digitalme-desktop',
      TUJIMI_IDENTITY_REGISTRY_RECEIPT_PRIVATE_JWK_JSON: JSON.stringify(config.receiptPrivate),
      TUJIMI_CONTACTS_ENABLED: '1', TUJIMI_CONTACTS_RELAY_URL: baseUrl,
    }, store);
    ({ server } = createRelayServer({ host: '127.0.0.1', port: config.ports[2], store, identityRegistry: runtime.gateway }));
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.ports[2], '127.0.0.1', resolve); });
    const registry = { baseUrl, expectedReceiptIssuer: receiptIssuer, expectedReceiptAudience: 'digitalme-desktop',
      trustedReceiptPublicKeys: [config.receiptPublic], allowInsecureLoopback: true };
    const electronEnv = { DIGITALME_TUJIMI_CONTACTS_ENABLED: '1', DIGITALME_TUJIMI_REGISTRY_URL: baseUrl,
      DIGITALME_TUJIMI_RECEIPT_ISSUER: receiptIssuer, DIGITALME_TUJIMI_RECEIPT_AUDIENCE: 'digitalme-desktop',
      DIGITALME_TUJIMI_RECEIPT_JWKS_JSON: JSON.stringify({ keys: [config.receiptPublic] }),
      DIGITALME_TUJIMI_OIDC_ISSUER: provider.issuer, DIGITALME_TUJIMI_OIDC_CLIENT_ID: provider.clientId,
      DIGITALME_TUJIMI_OIDC_REDIRECT_URI: callback, DIGITALME_TUJIMI_OIDC_AUDIENCE: audience };
    // Public client settings only; no database credentials or private signing keys.
    await fs.writeFile(path.join(resolved, 'desktop-env.json'), JSON.stringify(electronEnv, null, 2));
    return { directory: resolved, config, pool, store, provider, registry, electronEnv, close,
      async accessToken(accountId) {
        if (!/^synthetic-(alice|bob|carol)$/.test(accountId)) throw new Error('Only synthetic integration accounts');
        return new jose.SignJWT({ amr: ['pwd','otp'], auth_time: Math.floor(Date.now()/1000) })
          .setProtectedHeader({ alg: 'RS256', kid: config.oidcPrivate.kid }).setIssuer(provider.issuer)
          .setAudience(audience).setSubject(accountId).setIssuedAt().setExpirationTime('10m')
          .sign(await jose.importJWK(config.oidcPrivate, 'RS256'));
      } };
  } catch (error) { await close(); throw error; }
}
module.exports = { startDevelopmentService };
if (require.main === module) {
  startDevelopmentService().then(service => {
    console.log('B3.3B synthetic development service ready on loopback. Ctrl+C stops services and preserves data.');
    const stop = async () => { await service.close(); process.exit(0); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  }).catch(() => { console.error('Local development service failed; check Docker and loopback port availability.'); process.exitCode = 1; });
}
