#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const CALLBACK = 'http://127.0.0.1:43121/callback';
const AUDIENCE = 'https://identity.tujimi.example/registry';
const RECEIPT_AUDIENCE = 'digitalme-desktop';
const LOCAL = process.argv.includes('--local');
const SYSTEM_BROWSER = process.argv.includes('--system-browser');
const EVIDENCE = path.join(ROOT, 'build', 'evidence', (LOCAL
  ? 'product-foundation-b3-2c-local' : 'product-foundation-b3-2c-auth0')
  + (SYSTEM_BROWSER ? '-system-browser' : ''));
const POSTGRES_IMAGE = 'postgres:17-alpine';

function requiredEnvironment(name) {
  const value = String(process.env[name] || '').trim();
  if (!value) throw new Error(`set ${name} before running the B3.2C external gate`);
  return value;
}

function canonicalIssuer(value) {
  const issuer = new URL(value);
  if (issuer.protocol !== 'https:') throw new Error('Auth0 issuer must use HTTPS');
  if (issuer.username || issuer.password || issuer.search || issuer.hash) {
    throw new Error('Auth0 issuer must not contain credentials, query, or fragment');
  }
  if (issuer.pathname !== '/' && issuer.pathname !== '') {
    throw new Error('Auth0 issuer must be an origin URL');
  }
  issuer.pathname = '/';
  return issuer.href;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(label, probe, timeoutMs, intervalMs = 250, retryErrors = true) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      if (!retryErrors) throw error;
      lastError = error;
    }
    await wait(intervalMs);
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ''}`);
}

function docker(args, options = {}) {
  return execFileSync('docker', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: options.quiet ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

function safeRemoveContainer(containerId) {
  if (!containerId) return;
  if (!/^[a-f0-9]{64}$/.test(containerId)) {
    throw new Error('refusing to remove an unexpected Docker container');
  }
  docker(['rm', '-f', containerId]);
}

async function waitForPostgres(databaseUrl) {
  // 必须通过宿主 TCP 连到最终实例；容器初始化期间的临时 Unix socket 不能代表就绪。
  const probePool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 1000 });
  try {
    await waitFor('temporary PostgreSQL host connection', async () => {
      await probePool.query('SELECT 1');
      return true;
    }, 60_000, 500);
  } finally {
    await probePool.end();
  }
}

async function closeServer(server) {
  if (!server || !server.listening) return;
  await new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function openDigitalSelf(page) {
  await page.locator('#nav-subject').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#nav-subject').click();
  await page.locator('#digital-self-page').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#nav-settings').click();
  await page.locator('#view-settings').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#ds-capability-panel').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#ds-identity-username').waitFor({ state: 'visible', timeout: 20_000 });
}

async function scanPersistedText(root) {
  const findings = [];
  async function walk(dir) {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const stat = await fs.promises.stat(full);
      if (stat.size > 2_000_000) continue;
      if (!/\.(?:json|txt|log|md)$/i.test(entry.name)) continue;
      const text = await fs.promises.readFile(full, 'utf8').catch(() => '');
      if (/access_token|refresh_token|id_token|code_verifier/i.test(text)) {
        findings.push(path.relative(root, full));
      }
    }
  }
  await walk(root);
  return findings;
}

async function main() {
  let issuer = LOCAL ? '' : canonicalIssuer(requiredEnvironment('DIGITALME_TUJIMI_OIDC_ISSUER'));
  let clientId = LOCAL ? '' : requiredEnvironment('DIGITALME_TUJIMI_OIDC_CLIENT_ID');
  const expectedAudience = String(
    process.env.DIGITALME_TUJIMI_OIDC_AUDIENCE || AUDIENCE,
  ).trim();
  assert.equal(expectedAudience, AUDIENCE, 'external gate audience must match the created Auth0 API');
  // 值来自管理页已核实的独立合成账号；只比对摘要，不把账号标识写入证据。
  const expectedSyntheticSubjectHash = String(process.env.DIGITALME_GATE_SYNTHETIC_SUBJECT_SHA256 || '').trim();
  if (expectedSyntheticSubjectHash) assert.match(expectedSyntheticSubjectHash, /^[a-f0-9]{64}$/);

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'digitalme-b3-2c-auth0-'));
  const userData = path.join(tempRoot, 'user-data');
  const relayData = path.join(tempRoot, 'relay-data');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(relayData, { recursive: true });
  const containerName = `digitalme-b3c-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const databasePassword = crypto.randomBytes(24).toString('base64url');
  const databasePort = await freePort();
  let relayPort = await freePort();
  while (relayPort === databasePort || relayPort === 43121) relayPort = await freePort();
  const handle = `gate_${Date.now().toString(36).slice(-8)}`;
  const receiptIssuer = `http://127.0.0.1:${relayPort}`;
  let relay;
  let harness;
  let restarted;
  let pool;
  let localProvider;
  let containerId;
  let registryRuntime;
  let currentReceiptRefreshVerified = false;
  const databaseUrl = `postgresql://postgres:${encodeURIComponent(databasePassword)}` +
    `@127.0.0.1:${databasePort}/tujimi_gate`;

  try {
    if (LOCAL) {
      let providerPort = await freePort();
      while ([databasePort, relayPort, 43121].includes(providerPort)) providerPort = await freePort();
      localProvider = await require('./local-tujimi-provider.cjs').startLocalTujimiProvider({
        port: providerPort, callback: CALLBACK, audience: AUDIENCE,
      });
      ({ issuer, clientId } = localProvider);
    }
    containerId = docker([
      'run', '--name', containerName, '--rm',
      '-e', `POSTGRES_PASSWORD=${databasePassword}`,
      '-e', 'POSTGRES_DB=tujimi_gate',
      '-p', `127.0.0.1:${databasePort}:5432`,
      '-d', POSTGRES_IMAGE,
    ], { quiet: true });
    await waitForPostgres(databaseUrl);
    if (LOCAL && process.argv.includes('--registry-regression')) {
      const setup = new Pool({ connectionString: databaseUrl, max: 1 });
      try { await setup.query('CREATE DATABASE tujimi_b32b_test'); }
      finally { await setup.end(); }
      const regressionUrl = new URL(databaseUrl);
      regressionUrl.pathname = '/tujimi_b32b_test';
      execFileSync(process.execPath, ['--test', 'dist/relay-service/tests/tujimi-identity-registry-postgres-b3-2b.test.js'], {
        cwd: ROOT, stdio: 'inherit', timeout: 180_000,
        env: { ...process.env, TUJIMI_REGISTRY_TEST_DATABASE_URL: regressionUrl.href },
      });
    }

    const jose = await import('jose');
    const { privateKey, publicKey } = await jose.generateKeyPair('ES256', { extractable: true });
    const kid = `b3c-${crypto.randomBytes(8).toString('hex')}`;
    const privateJwk = { ...(await jose.exportJWK(privateKey)), kid, alg: 'ES256', use: 'sig' };
    const publicJwk = { ...(await jose.exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
    const receiptJwks = JSON.stringify({ keys: [publicJwk] });

    const relayEnvironment = {
      RELAY_HOST: '127.0.0.1',
      RELAY_PORT: String(relayPort),
      RELAY_DATA_DIR: relayData,
      TUJIMI_IDENTITY_REGISTRY_DATABASE_URL: databaseUrl,
      TUJIMI_IDENTITY_REGISTRY_OIDC_ISSUER: issuer,
      TUJIMI_IDENTITY_REGISTRY_OIDC_AUDIENCE: AUDIENCE,
      TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_URI: localProvider?.jwksUri || `${issuer}.well-known/jwks.json`,
      TUJIMI_IDENTITY_REGISTRY_RECEIPT_ISSUER: receiptIssuer,
      TUJIMI_IDENTITY_REGISTRY_RECEIPT_AUDIENCE: RECEIPT_AUDIENCE,
      TUJIMI_IDENTITY_REGISTRY_RECEIPT_PRIVATE_JWK_JSON: JSON.stringify(privateJwk),
      TUJIMI_IDENTITY_REGISTRY_STRONG_ACR_VALUES: 'urn:tujimi:strong-auth:not-used-for-initial-claim',
    };
    const relayModule = require(path.join(ROOT, 'dist', 'relay-service', 'server.js'));
    registryRuntime = await relayModule.resolveTujimiIdentityRegistryRuntime(relayEnvironment);
    assert.ok(registryRuntime, 'identity registry runtime must be configured');
    const relayService = relayModule.createRelayServer({
      store: new relayModule.FileRelayStore(relayData),
      networkItems: new relayModule.FileNetworkItemStore(relayData),
      host: '127.0.0.1',
      port: relayPort,
      identityRegistry: registryRuntime.gateway,
    });
    await relayService.start();
    relay = { server: relayService.server, registryRuntime, logs: [] };
    await waitFor('local identity registry', async () => {
      const response = await fetch(`${receiptIssuer}/health`);
      return response.ok;
    }, 60_000, 400);

    const {
      launchDigitalMeElectron,
      skipWelcomeAndEnterShell,
    } = require(path.join(ROOT, 'dist', 'runtime', 'tests', 'electron-harness.js'));
    const electronEnv = {
      DIGITALME_V2_SEARCH_ENABLED: '0',
      DIGITALME_V2_ALLOW_DEV_CREDENTIAL: '0',
      DIGITALME_TUJIMI_OIDC_ISSUER: issuer,
      DIGITALME_TUJIMI_OIDC_CLIENT_ID: clientId,
      DIGITALME_TUJIMI_OIDC_AUDIENCE: AUDIENCE,
      DIGITALME_TUJIMI_OIDC_REDIRECT_URI: CALLBACK,
      DIGITALME_TUJIMI_REGISTRY_URL: receiptIssuer,
      DIGITALME_TUJIMI_RECEIPT_ISSUER: receiptIssuer,
      DIGITALME_TUJIMI_RECEIPT_AUDIENCE: RECEIPT_AUDIENCE,
      DIGITALME_TUJIMI_RECEIPT_JWKS_JSON: receiptJwks,
    };

    harness = await launchDigitalMeElectron({ userData, realProduct: true, extraEnv: electronEnv });
    await harness.page.setViewportSize({ width: 1280, height: 900 });
    await harness.app.evaluate(({ shell }, { systemBrowser, freshLogin }) => {
      global.__tujimiExternalGateUrls = [];
      const original = shell.openExternal.bind(shell);
      shell.openExternal = async (url) => {
        const dispatched = new URL(String(url));
        // 仅验收脚本首次登录强制显示账号页，避免浏览器已有真实账号会话自动被采用。
        if (freshLogin && !global.__tujimiExternalGateUrls.length) dispatched.searchParams.set('prompt', 'login');
        global.__tujimiExternalGateUrls.push(dispatched.href);
        if (systemBrowser) await original(dispatched.href);
      };
    }, { systemBrowser: SYSTEM_BROWSER, freshLogin: Boolean(expectedSyntheticSubjectHash) });
    await skipWelcomeAndEnterShell(harness.page);
    await openDigitalSelf(harness.page);
    assert.match(await harness.page.locator('#ds-identity-username').innerText(), /尚未开通/);
    await harness.page.locator('#btn-ds-open-tujimi-id').click();
    await harness.page.locator('#ds-tujimi-id-input').fill(handle);
    if (LOCAL && !SYSTEM_BROWSER) {
      await harness.page.locator('#btn-ds-claim-tujimi-id').click();
      await waitFor('cancelable login', () => harness.app.evaluate(() => global.__tujimiExternalGateUrls.length > 0), 30_000);
      await harness.page.locator('#btn-ds-cancel-tujimi-id').click();
      assert.equal(await harness.page.locator('#ds-tujimi-id-form').isHidden(), true);
      assert.match(await harness.page.locator('#ds-identity-username').innerText(), /尚未开通/);
      await harness.page.locator('#btn-ds-open-tujimi-id').click();
      await harness.app.evaluate(() => { global.__tujimiExternalGateUrls = []; });
    }
    await harness.page.locator('#btn-ds-claim-tujimi-id').click();
    const authorizationUrl = await waitFor('Auth0 authorization URL', async () => {
      return harness.app.evaluate(() => global.__tujimiExternalGateUrls?.at(-1) || '');
    }, 30_000);
    const parsed = new URL(authorizationUrl);
    assert.equal(parsed.origin, new URL(issuer).origin);
    assert.equal(parsed.searchParams.get('client_id'), clientId);
    assert.equal(parsed.searchParams.get('audience'), AUDIENCE);
    assert.equal(parsed.searchParams.get('redirect_uri'), CALLBACK);
    assert.equal(parsed.searchParams.get('response_type'), 'code');
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(parsed.searchParams.get('code_challenge'));
    assert.ok(parsed.searchParams.get('state'));
    assert.ok(parsed.searchParams.get('nonce'));
    if (!LOCAL && !SYSTEM_BROWSER) process.stdout.write(`B3_2C_AUTHORIZATION_URL=${authorizationUrl}\n`);
    process.stdout.write(`B3_2C_SYNTHETIC_HANDLE=${handle}\n`);
    process.stdout.write(LOCAL ? 'B3_2C_WAITING_FOR_SYNTHETIC_LOGIN\n' : 'B3_2C_WAITING_FOR_AUTHORIZED_LOGIN\n');
    if (LOCAL && !SYSTEM_BROWSER) await localProvider.authorize(authorizationUrl, 35_000);

    await waitFor('formal Electron identity projection', async () => {
      const label = await harness.page.locator('#ds-identity-username').innerText();
      if (label.includes(handle) && await harness.page.locator('#ds-identity-username').getAttribute('data-state') === 'active') return label;
      const notice = await harness.page.locator('#ds-tujimi-id-notice').innerText();
      const claimDisabled = await harness.page.locator('#btn-ds-claim-tujimi-id').isDisabled();
      const stillWaiting = /正在准备安全登录|请在系统浏览器使用合成账号完成登录/.test(notice);
      if (!claimDisabled && notice && !stillWaiting) {
        throw new Error(`formal Electron claim failed: ${notice.slice(0, 300)}`);
      }
      return '';
    }, 5 * 60_000, 400, false);
    assert.equal(await harness.page.locator('#ds-identity-username').getAttribute('data-environment'), 'development_sandbox');
    if (LOCAL || SYSTEM_BROWSER) {
      await harness.page.locator('#btn-ds-refresh-tujimi-id').click();
      const refreshUrl = await waitFor('refresh authorization URL', async () => {
        const url = await harness.app.evaluate(() => global.__tujimiExternalGateUrls.at(-1));
        return url !== authorizationUrl ? url : '';
      }, 30_000);
      if (LOCAL && !SYSTEM_BROWSER) {
        await localProvider.authorize(refreshUrl, 0);
      } else {
        process.stdout.write('B3_2C_WAITING_FOR_CURRENT_RECEIPT_REFRESH\n');
      }
      await harness.page.locator('#ds-tujimi-id-form').waitFor({ state: 'hidden', timeout: 5 * 60_000 });
      assert.match(await harness.page.locator('#ds-tujimi-id-notice').innerText(), /已更新/);
      assert.match(await harness.page.locator('#ds-identity-username').innerText(), new RegExp(handle));
      currentReceiptRefreshVerified = true;
    }
    fs.mkdirSync(EVIDENCE, { recursive: true });
    await harness.page.screenshot({ path: path.join(EVIDENCE, 'formal-electron-opened.png') });
    await harness.close();
    harness = null;

    restarted = await launchDigitalMeElectron({ userData, realProduct: true, extraEnv: electronEnv });
    await restarted.page.setViewportSize({ width: 1280, height: 900 });
    await skipWelcomeAndEnterShell(restarted.page);
    await openDigitalSelf(restarted.page);
    const restartedLabel = await restarted.page.locator('#ds-identity-username').innerText();
    assert.match(restartedLabel, new RegExp(handle));
    assert.equal(await restarted.page.locator('#ds-identity-username').getAttribute('data-state'), 'active');
    assert.equal(await restarted.page.locator('#ds-identity-username').getAttribute('data-environment'), 'development_sandbox');
    await restarted.close();
    restarted = null;

    pool = new Pool({ connectionString: databaseUrl, max: 1 });
    const authority = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM tujimi_accounts) AS accounts,
        (SELECT count(*)::int FROM tujimi_auth_bindings WHERE revoked_at IS NULL) AS auth_bindings,
        (SELECT count(*)::int FROM tujimi_handle_registry WHERE state = 'active') AS active_handles,
        (SELECT count(*)::int FROM tujimi_subject_bindings WHERE status = 'active') AS subject_bindings,
        (SELECT count(*)::int FROM tujimi_identity_commands) AS mutations,
        (SELECT current_handle FROM tujimi_accounts LIMIT 1) AS current_handle`,
    );
    assert.deepEqual(authority.rows[0], {
      accounts: 1,
      auth_bindings: 1,
      active_handles: 1,
      subject_bindings: 1,
      mutations: 1,
      current_handle: handle,
    });
    if (expectedSyntheticSubjectHash) {
      const binding = await pool.query('SELECT issuer, subject FROM tujimi_auth_bindings WHERE revoked_at IS NULL');
      assert.equal(binding.rows.length, 1);
      assert.equal(binding.rows[0].issuer, issuer);
      const actualHash = crypto.createHash('sha256').update(binding.rows[0].subject).digest('hex');
      assert.ok(actualHash === expectedSyntheticSubjectHash, 'registered identity must match the dashboard-verified synthetic account');
    }
    await pool.end();
    pool = null;

    const persistedTokenMarkers = await scanPersistedText(userData);
    assert.deepEqual(persistedTokenMarkers, []);
    const receiptPath = path.join(
      userData,
      'subjects',
      'default',
      'identity',
      'tujimi-id-receipt.v1.json',
    );
    const receiptRaw = fs.readFileSync(receiptPath, 'utf8');
    assert.doesNotMatch(receiptRaw, /access_token|refresh_token|id_token|code_verifier/i);
    assert.doesNotMatch(receiptRaw, new RegExp(handle, 'i'));

    const report = {
      task: 'PRODUCT-FOUNDATION-B3.2C',
      result: LOCAL ? 'LOCAL_OIDC_FORMAL_ELECTRON_GATE_PASS' : 'AUTH0_EXTERNAL_FORMAL_ELECTRON_GATE_PASS',
      at: new Date().toISOString(),
      provider: {
        implementation: LOCAL ? 'local standard oidc-provider synthetic fixture' : 'Auth0 Owner development tenant',
        issuerOrigin: new URL(issuer).origin,
        clientIdFingerprint: crypto.createHash('sha256').update(clientId).digest('hex'),
        audience: AUDIENCE,
        flow: 'authorization_code',
        pkce: 'S256',
        clientAuthentication: 'none',
        callback: CALLBACK,
        accessTokenLifetimeSeconds: 600,
      },
      registry: {
        transport: 'loopback HTTP development sandbox',
        authority: 'temporary PostgreSQL 17',
        signedReceipt: 'ES256',
        accountCount: 1,
        activeHandleCount: 1,
        activeSubjectBindingCount: 1,
      },
      formalElectron: {
        realProductMode: true,
        openedFromUserFacingEntry: true,
        projectedOnlyVerifiedReceipt: true,
        persistedAcrossRestart: true,
        isolatedUserData: true,
        authorizationWaitSeconds: LOCAL && !SYSTEM_BROWSER ? 35 : 'human_interaction',
        browserDispatch: SYSTEM_BROWSER ? 'original OS shell.openExternal invoked; browser tab observation recorded separately'
          : 'captured shell.openExternal URL; not an OS dispatch acceptance test',
        cancellationAndRefresh: LOCAL && !SYSTEM_BROWSER,
        currentReceiptRefreshVerified,
        freshLoginRequestedByHarness: Boolean(expectedSyntheticSubjectHash),
      },
      privacy: {
        syntheticIdentityOnly: LOCAL || expectedSyntheticSubjectHash ? true : 'not_verified_by_gate',
        realContactUsed: LOCAL || expectedSyntheticSubjectHash ? false : 'not_verified_by_gate',
        dashboardVerifiedSyntheticSubjectMatched: Boolean(expectedSyntheticSubjectHash),
        syntheticSubjectSha256: expectedSyntheticSubjectHash || null,
        clientSecretReadOrStored: false,
        accessOrRefreshTokenPersisted: false,
        receiptPrivateKeyPersisted: false,
      },
      cost: {
        paymentMethodAdded: false,
        paidResourceCreated: false,
        feeIncurred: false,
      },
      limitations: [
        'Development identity provider and temporary local PostgreSQL are not production infrastructure',
        'This gate does not prove real-name verification or financial KYC; external synthetic provenance requires a dashboard-verified subject hash',
        'Owner visual acceptance and production CIAM/database authorization remain separate gates',
      ],
    };
    fs.writeFileSync(
      path.join(EVIDENCE, 'external-gate-report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    fs.mkdirSync(EVIDENCE, { recursive: true });
    if (harness) {
      const diagnostics = {
        at: new Date().toISOString(),
        identityLabel: await harness.page.locator('#ds-identity-username').innerText().catch(() => ''),
        notice: await harness.page.locator('#ds-tujimi-id-notice').innerText().catch(() => ''),
        relayLogs: relay?.logs || [],
      };
      fs.writeFileSync(
        path.join(EVIDENCE, 'external-gate-failure.json'),
        `${JSON.stringify(diagnostics, null, 2)}\n`,
      );
      await harness.page.screenshot({
        path: path.join(EVIDENCE, 'formal-electron-failure.png'),
      }).catch(() => undefined);
    }
    throw error;
  } finally {
    if (pool) await pool.end().catch(() => undefined);
    if (restarted) await restarted.close().catch(() => undefined);
    if (harness) await harness.close().catch(() => undefined);
    await closeServer(relay?.server);
    if (registryRuntime) await registryRuntime.close().catch(() => undefined);
    if (localProvider) await localProvider.close();
    safeRemoveContainer(containerId);
    assert.equal(path.dirname(fs.realpathSync(tempRoot)).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase());
    assert.match(path.basename(tempRoot), /^digitalme-b3-2c-auth0-/);
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
