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
    assert.equal(institutionState, '未认证');
    const myCopy = await page.locator('#view-settings').innerText();
    assert.match(myCopy, /个人资料/);
    assert.match(myCopy, /实名认证/);
    assert.match(myCopy, /AI 服务/);
    assert.match(myCopy, /隐私与数据/);
    assert.equal(/机构服务（演示）|文件授权|0 项协作|0 项自动化|联网发现|中继服务地址/.test(myCopy), false);
    assert.equal((await page.locator('#ds-capability-panel').innerText()).includes('A2A'), false);
    assert.equal((await page.locator('#ds-capability-panel').innerText()).includes('workflow'), false);
    assert.equal(await page.locator('#btn-ds-start-verification').count(), 0);
    assert.equal(await page.locator('.ds-identity-technical').getAttribute('open'), null);
    assert.equal(await page.locator('.ds-private-contacts').getAttribute('open'), null);
    await page.screenshot({ path: path.join(process.cwd(), 'build/evidence/product-foundation-b3-3/account-after.png') });
    await page.locator('#btn-ds-edit-identity').click();
    await page.locator('#ds-identity-display-input').fill('张三');
    await page.locator('#ds-identity-bio-input').fill('愿意与可信伙伴协作。');
    await page.locator('#ds-identity-email-input').fill('zhangsan@example.com');
    await page.locator('#ds-identity-phone-input').fill('+86 138 0000 0000');
    await page.locator('#btn-ds-save-identity').click();
    await page.waitForFunction(`document.getElementById('ds-identity-name')?.textContent === '张三'`);
    assert.match(await page.locator('#ds-identity-username').innerText(), /暂未开放/);
    await page.locator('.ds-private-contacts > summary').click();
    assert.equal(await page.locator('#ds-identity-email').innerText(), 'z***@example.com · 未验证');
    assert.equal(await page.locator('#ds-identity-phone').innerText(), '***0000 · 未验证');
    assert.equal(await page.locator('#ds-identity-detail').isHidden(), true);
    const subjectId = (await page.locator('#ds-identity-subject-id').textContent()) || '';
    assert.ok(subjectId.trim());
    assert.equal(subjectId.includes('zhangsan'), false);
    await page.locator('.ds-identity-technical > summary').click();
    assert.match(await page.locator('.ds-identity-technical').innerText(), /本机主体编号/);
    await page.locator('#btn-ds-copy-subject-id').click();
    await page.waitForFunction(`document.getElementById('ds-capability-notice')?.textContent?.includes('已复制本机主体编号')`);
    await page.locator('#nav-chat').click();
    await page.locator('#nav-settings').click();
    await page.waitForFunction(`document.getElementById('ds-identity-name')?.textContent === '张三'`);
    assert.equal(await page.locator('#ds-institution-state').innerText(), '未认证');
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

    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 720, height: 820 },
    ]) {
      await page.setViewportSize(viewport);
      const overflow = await page.evaluate(`(() => ({
        document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        body: document.body.scrollWidth - document.body.clientWidth,
        app: document.getElementById('app')?.scrollWidth - document.getElementById('app')?.clientWidth,
      }))()`) as { document?: number; body?: number; app?: number };
      assert.equal(Math.max(overflow.document || 0, overflow.body || 0, overflow.app || 0) <= 1, true);
      assert.equal(await page.locator('#btn-ds-edit-identity').isVisible(), true);
      assert.equal(await page.locator('#ds-institution-state').isVisible(), true);
      await page.screenshot({
        path: path.join(process.cwd(), `build/evidence/product-foundation-b3-3/account-${viewport.width}.png`),
        fullPage: true,
      });
    }

    assert.equal(await page.locator('#filesystem-grant-list').count(), 1);
    assert.equal(await page.locator('#institution-status').count(), 1);
    assert.equal(await page.locator('#institution-status').isHidden(), true);
    assert.equal(await page.locator('#settings-advanced').isHidden(), true);
  } finally {
    await launched.close();
  }
});
