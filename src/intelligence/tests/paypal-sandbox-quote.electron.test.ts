import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { launchDigitalMeElectron, REPO_ROOT, sendChat, skipWelcomeAndEnterShell } from '../../runtime/tests/electron-harness';

test('the formal Talk surface shows only the verified Sandbox quote at wide and narrow widths',
  { timeout: 120_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_QUOTE !== '1' }, async () => {
    const listener = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-quote-listener.json');
    await fs.access(listener);
    const harness = await launchDigitalMeElectron({ extraEnv: {
      DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
      ...(process.env.DIGITALME_PAYPAL_SANDBOX_PURCHASE === '1'
        ? { DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' } : {}),
    } });
    const { page } = harness;
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    try {
      await page.setViewportSize({ width: 1280, height: 820 });
      await skipWelcomeAndEnterShell(page);
      await sendChat(page, '沙箱测试文件报价验收：请向测试商家取得报价。');
      const card = page.locator('.talk-payment-offer');
      try { await card.waitFor({ state: 'visible', timeout: 15_000 }); }
      catch {
        assert.fail(`报价卡片未出现；对话=${(await page.locator('#chat-turns').innerText()).slice(-600)}；状态=${await page.locator('#chat-status').innerText()}`);
      }
      assert.match(await card.innerText(), /USD 1\.00/);
      assert.match(await card.innerText(), /尚未下单/);
      assert.equal(await page.locator('.talk-payment-offer button').count(),
        process.env.DIGITALME_PAYPAL_SANDBOX_PURCHASE === '1' ? 1 : 0);
      assert.equal(await page.evaluate('getComputedStyle(document.querySelector(".talk-payment-offer")).borderTopWidth'), '1px');
      await fs.mkdir(evidenceDir, { recursive: true });
      await page.screenshot({ path: path.join(evidenceDir, 'signed-quote-1280.png') });
      await page.setViewportSize({ width: 720, height: 820 });
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2'), true);
      await page.screenshot({ path: path.join(evidenceDir, 'signed-quote-720.png') });
    } finally { await harness.close(); }
  });
