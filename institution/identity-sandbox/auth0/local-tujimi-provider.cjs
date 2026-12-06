'use strict';

// 只供隔离验收：使用已有标准 oidc-provider，登录页和 consent 均为本机合成数据。
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function startLocalTujimiProvider({ port, callback, audience, privateJwk, accountIds = ['synthetic-b32c'] }) {
  const jose = await import('jose');
  const { default: Provider } = await import('oidc-provider');
  const signingJwk = privateJwk || await jose.exportJWK((await jose.generateKeyPair('RS256', { extractable: true })).privateKey);
  const issuer = `http://127.0.0.1:${port}`;
  const clientId = 'tujimi-local-native-b32c';
  const kid = 'local-oidc-b32c';
  const provider = new Provider(issuer, {
    jwks: { keys: [{ ...signingJwk, kid, alg: 'RS256', use: 'sig' }] },
    clients: [{
      client_id: clientId,
      application_type: 'native',
      redirect_uris: [callback],
      response_types: ['code'],
      grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'none',
    }],
    claims: { openid: ['sub'], profile: ['name'] },
    findAccount: async (_ctx, id) => {
      assert.ok(accountIds.includes(id));
      return { accountId: id, claims: async () => ({ sub: id, name: 'Synthetic B3.2C' }) };
    },
    pkce: { methods: ['S256'], required: () => true },
    features: {
      devInteractions: { enabled: true },
      // 本 fixture 的 access token 只发给登记服务；身份 claims 来自已验证 ID token。
      userinfo: { enabled: false },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => audience,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resource) => {
          assert.equal(resource, audience);
          return {
            scope: 'openid profile', audience, accessTokenTTL: 600, accessTokenFormat: 'jwt',
            jwt: { sign: { alg: 'RS256', kid } },
          };
        },
      },
    },
  });
  const server = provider.listen(port, '127.0.0.1');
  if (!server.listening) await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const discovery = await fetch(`${issuer}/.well-known/openid-configuration`).then(r => r.json());
  let browser;
  return {
    issuer, clientId, jwksUri: discovery.jwks_uri,
    async authorize(authorizationUrl, delayMs = 0, accountId = accountIds[0]) {
      assert.equal(new URL(authorizationUrl).origin, issuer);
      if (browser) await browser.close();
      browser = await chromium.launch({
        headless: true,
        executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      });
      const page = await browser.newPage();
      await page.goto(authorizationUrl, { waitUntil: 'domcontentloaded' });
      assert.ok(accountIds.includes(accountId));
      await page.locator('input[name="login"]').fill(accountId);
      await page.locator('input[name="password"]').fill('synthetic-local-only');
      // 真实等待超过旧校验的 30 秒容差，走与真人完全相同的异步 IPC 链。
      await new Promise(resolve => setTimeout(resolve, delayMs));
      await page.locator('button[type="submit"]').click();
      await page.waitForLoadState('domcontentloaded');
      if (await page.locator('input[name="prompt"][value="consent"]').count()) {
        await page.locator('button[type="submit"]').click();
      }
      await page.waitForURL(url => url.origin + url.pathname === callback);
      assert.match(await page.locator('body').innerText(), /已收到登录回调.*查看开通结果/);
    },
    async close() {
      if (browser) await browser.close();
      if (server.listening) await new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
      });
    },
  };
}

module.exports = { startLocalTujimiProvider };
