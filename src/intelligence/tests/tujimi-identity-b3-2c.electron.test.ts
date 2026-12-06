import assert from 'node:assert/strict';
import test from 'node:test';
import type { Page } from 'playwright';
import {
  launchDigitalMeElectron,
  skipWelcomeAndEnterShell,
} from '../../runtime/tests/electron-harness';

async function openDigitalSelf(page: Page): Promise<void> {
  await page.locator('#nav-subject').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#nav-subject').click();
  await page.locator('#digital-self-page').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#nav-settings').click();
  await page.locator('#view-settings').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#ds-capability-panel').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#ds-identity-username').waitFor({ state: 'visible', timeout: 20_000 });
}

test('B3.2C 正式 Electron 只在开发沙箱配置完整时显示真实开通入口', { timeout: 240_000 }, async () => {
  const harness = await launchDigitalMeElectron({
    extraEnv: {
      DIGITALME_V2_DIGITAL_SELF_STUB: '1',
      DIGITALME_TUJIMI_OIDC_ISSUER: 'https://synthetic.us.auth0.com/',
      DIGITALME_TUJIMI_OIDC_CLIENT_ID: 'synthetic-native-client',
      DIGITALME_TUJIMI_OIDC_AUDIENCE: 'tujimi-identity-registry',
      DIGITALME_TUJIMI_REGISTRY_URL: 'https://registry.example.test',
      DIGITALME_TUJIMI_RECEIPT_ISSUER: 'https://registry.example.test',
      DIGITALME_TUJIMI_RECEIPT_AUDIENCE: 'digitalme-desktop',
      DIGITALME_TUJIMI_RECEIPT_JWKS_JSON: JSON.stringify({
        keys: [{
          kty: 'EC',
          crv: 'P-256',
          x: 'useless-test-coordinate-x',
          y: 'useless-test-coordinate-y',
          kid: 'electron-ui-test-only',
          alg: 'ES256',
          use: 'sig',
        }],
      }),
    },
  });
  try {
    const { page } = harness;
    await page.setViewportSize({ width: 1280, height: 900 });
    await skipWelcomeAndEnterShell(page);
    await openDigitalSelf(page);
    assert.match(await page.locator('#ds-identity-username').innerText(), /尚未开通/);
    assert.equal(await page.locator('#btn-ds-open-tujimi-id').isVisible(), true);
    await page.locator('#btn-ds-open-tujimi-id').click();
    assert.equal(await page.locator('#ds-tujimi-id-form').isVisible(), true);
    assert.match(await page.locator('#ds-tujimi-id-form').innerText(), /仅供测试.*测试账号/s);
    assert.equal(
      await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2'),
      true,
    );

    await page.setViewportSize({ width: 720, height: 820 });
    assert.equal(await page.locator('#ds-tujimi-id-form').isVisible(), true);
    assert.equal(
      await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2'),
      true,
    );
    await page.locator('#btn-ds-cancel-tujimi-id').click();
    assert.equal(await page.locator('#ds-tujimi-id-form').isHidden(), true);
  } finally {
    await harness.close();
  }
});
