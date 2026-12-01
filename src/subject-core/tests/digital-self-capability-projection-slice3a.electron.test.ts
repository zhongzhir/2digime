import test from 'node:test';
import assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  launchDigitalMeElectron,
  skipWelcomeAndEnterShell,
} from '../../runtime/tests/electron-harness';

const STUB_ENV = { DIGITALME_V2_DIGITAL_SELF_STUB: '1' };

test('我的以网络身份和实名认证为主，隐藏未成立与无需配置的入口', { timeout: 240_000 }, async () => {
  const launched = await launchDigitalMeElectron({ extraEnv: STUB_ENV });
  try {
    const { page } = launched;
    await skipWelcomeAndEnterShell(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('#nav-subject').click();
    await page.locator('#digital-self-page').waitFor({ state: 'visible' });
    await page.locator('#ds-capability-panel').waitFor({ state: 'hidden' });
    await page.locator('#nav-settings').click();
    await page.locator('#view-settings').waitFor({ state: 'visible' });
    await page.locator('#ds-capability-panel').waitFor({ state: 'visible' });
    await page.waitForFunction(`(() => {
      const text = document.getElementById('ds-identity-name')?.textContent || '';
      return Boolean(text && text !== '正在读取…');
    })()`);

    const identityName = await page.locator('#ds-identity-name').innerText();
    const institutionState = await page.locator('#ds-institution-state').innerText();
    assert.ok(identityName.trim());
    assert.equal(institutionState, '尚未认证');
    const myCopy = await page.locator('#view-settings').innerText();
    assert.match(myCopy, /网络身份/);
    assert.match(myCopy, /实名认证/);
    assert.match(myCopy, /AI 能力/);
    assert.match(myCopy, /本机与数据/);
    assert.equal(/机构服务（演示）|文件授权|0 项协作|0 项自动化|联网发现|中继服务地址/.test(myCopy), false);
    assert.equal((await page.locator('#ds-capability-panel').innerText()).includes('A2A'), false);
    assert.equal((await page.locator('#ds-capability-panel').innerText()).includes('workflow'), false);
    const coreCardBoxes = await page.locator('#view-settings .my-core-card').evaluateAll((cards) => cards.map((card) => {
      const box = card.getBoundingClientRect();
      return { width: box.width, height: box.height };
    }));
    assert.equal(coreCardBoxes.length, 4);
    assert.equal(Math.max(...coreCardBoxes.map((box) => box.height)) - Math.min(...coreCardBoxes.map((box) => box.height)) < 1, true);
    assert.equal(Math.max(...coreCardBoxes.map((box) => box.width)) - Math.min(...coreCardBoxes.map((box) => box.width)) < 1, true);
    await page.locator('#btn-ds-edit-identity').click();
    await page.locator('#ds-identity-display-input').fill('张三');
    await page.locator('#ds-identity-bio-input').fill('愿意与可信伙伴协作。');
    await page.locator('#btn-ds-save-identity').click();
    await page.waitForFunction(`document.getElementById('ds-identity-name')?.textContent === '张三'`);
    assert.equal(await page.locator('#ds-identity-username').innerText(), '兔机米号：尚未开通');
    assert.match(await page.locator('#ds-identity-detail').innerText(), /公开身份/);
    await page.locator('#btn-ds-start-verification').click();
    await page.locator('#ds-verification-note').waitFor({ state: 'visible' });
    assert.match(await page.locator('#ds-verification-note').innerText(), /安全认证服务/);
    await page.locator('#nav-chat').click();
    await page.locator('#nav-settings').click();
    await page.waitForFunction(`document.getElementById('ds-identity-name')?.textContent === '张三'`);
    assert.equal(await page.locator('#ds-capability-panel').evaluate((node) => node.parentElement?.id), 'my-profile-slot');
    await page.evaluate(`(() => {
      for (const node of Array.from(document.querySelectorAll('*'))) {
        if (node instanceof HTMLElement && node.scrollTop) node.scrollTop = 0;
      }
    })()`);
    await page.screenshot({
      path: path.join(os.tmpdir(), 'my-slice3a-identity-authorization.png'),
      fullPage: true,
    });

    assert.equal(await page.locator('#filesystem-grant-list').count(), 1);
    assert.equal(await page.locator('#institution-status').count(), 1);
    assert.equal(await page.locator('#institution-status').isHidden(), true);
    assert.equal(await page.locator('#settings-advanced').isHidden(), true);
  } finally {
    await launched.close();
  }
});
