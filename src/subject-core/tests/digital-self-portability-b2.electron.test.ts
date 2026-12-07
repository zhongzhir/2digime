import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Page } from 'playwright';
import {
  launchDigitalMeElectron,
  skipWelcomeAndEnterShell,
} from '../../runtime/tests/electron-harness';

async function openDigitalSelf(page: Page): Promise<void> {
  await page.locator('#nav-subject').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#nav-subject').click();
  await page.locator('#panel-subject').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#digital-self-page').waitFor({ state: 'visible', timeout: 20_000 });
}

async function tell(page: Page, text: string): Promise<void> {
  await page.locator('#btn-ds-tell').click();
  await page.locator('#ds-tell-input').fill(text);
  await page.locator('#btn-ds-tell-submit').click();
  await page.locator('#ds-tell-form').waitFor({ state: 'hidden', timeout: 20_000 });
}

test('B2 Electron：整体认知居中双栏，并完成下载、预检和隔离恢复', { timeout: 240_000 }, async () => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmv2-ds-b2-'));
  const expectedPackagePath = path.join(workDir, '兔机米-数字之我-测试.json');
  const evidenceDir = path.resolve('build', 'evidence', 'product-foundation-next-01');
  await fs.mkdir(evidenceDir, { recursive: true });
  const harness = await launchDigitalMeElectron({
    extraEnv: {
      DIGITALME_V2_DIGITAL_SELF_STUB: '1',
      DIGITALME_V2_TEST_SAVE_DIR: workDir,
      DIGITALME_V2_TEST_SAVE_FILE: expectedPackagePath,
    },
  });
  try {
    await harness.page.setViewportSize({ width: 1440, height: 900 });
    await skipWelcomeAndEnterShell(harness.page);
    await openDigitalSelf(harness.page);
    await tell(harness.page, '我叫张三');
    await tell(harness.page, '我现在主要在做 A 项目');

    await harness.page.locator('.ds-recognition-card').first().waitFor({ state: 'visible' });
    assert.equal(await harness.page.locator('.ds-recognition-card').count(), 4);
    const cardCopy = await harness.page.locator('.ds-recognition-grid').innerText();
    assert.match(cardCopy, /关于我/);
    assert.match(cardCopy, /关心与目标/);
    assert.match(cardCopy, /偏好与判断/);
    assert.match(cardCopy, /边界/);

    const layout = await harness.page.locator('.digital-self-layout').boundingBox();
    const main = await harness.page.locator('#digital-self-page').boundingBox();
    const aside = await harness.page.locator('#ds-overview-aside').boundingBox();
    assert.ok(layout && main && aside);
    const leftSpace = layout!.x;
    const rightSpace = 1440 - layout!.x - layout!.width;
    assert.ok(Math.abs(leftSpace - rightSpace) < 80, `layout should be centered: ${leftSpace} / ${rightSpace}`);
    assert.ok(main!.width > aside!.width * 1.6, `main ${main!.width} should be wider than aside ${aside!.width}`);
    assert.ok(Math.abs(main!.y - aside!.y) < 20, 'main and identity/data column should start together');
    assert.equal(await harness.page.locator('#btn-ds-export').isVisible(), true);
    assert.equal(await harness.page.locator('#btn-ds-restore').isVisible(), true);

    await harness.page.locator('#btn-ds-import').click();
    await harness.page.locator('#ds-import-panel').waitFor({ state: 'visible' });
    await harness.page.locator('#ds-import-title').scrollIntoViewIfNeeded();
    await harness.page.screenshot({
      path: path.join(evidenceDir, 'digital-self-b2-import-entry-1440x900.png'),
      fullPage: true,
    });
    await harness.page.locator('#ds-import-summary-input').fill('用户明确说过：我喜欢早起处理事情。');
    await harness.page.locator('#btn-ds-preview-import-text').click();
    await harness.page.locator('#ds-import-preview').waitFor({ state: 'visible', timeout: 20_000 });
    assert.match(await harness.page.locator('#ds-import-preview-list').innerText(), /早起/);
    assert.equal(
      (await harness.page.locator('#digital-self-page .ds-text').allTextContents()).some((text) => text.includes('早起')),
      false,
    );
    const importOverflow = await harness.page.evaluate('document.documentElement.scrollWidth - window.innerWidth') as number;
    assert.ok(importOverflow <= 1, `import preview must not overflow horizontally: ${importOverflow}`);
    await harness.page.screenshot({
      path: path.join(evidenceDir, 'digital-self-b2-import-preview-1440x900.png'),
      fullPage: true,
    });
    await harness.page.locator('#btn-ds-cancel-import').click();
    await harness.page.locator('#btn-ds-import-close').click();

    const currentSelfPath = path.join(harness.userData, 'subjects', 'default', 'digital-self', 'self.json');
    const currentBefore = await fs.readFile(currentSelfPath, 'utf8');
    await harness.page.locator('#btn-ds-export').click();
    await harness.page.locator('#ds-portability-note').filter({ hasText: '已下载' }).waitFor({ timeout: 20_000 });
    const packageFiles = (await fs.readdir(workDir)).filter((name) => name.endsWith('.json'));
    assert.equal(packageFiles.length, 1);
    const packagePath = path.join(workDir, packageFiles[0]!);
    assert.equal(packagePath, expectedPackagePath);
    const packageJson = JSON.parse(await fs.readFile(packagePath, 'utf8')) as {
      format?: string;
      digitalSelf?: { understandings?: unknown[] };
      manifest?: { checksum?: string };
    };
    assert.equal(packageJson.format, '2digime-digital-self');
    assert.ok((packageJson.digitalSelf?.understandings?.length || 0) >= 2);
    assert.match(packageJson.manifest?.checksum || '', /^[a-f0-9]{64}$/);

    harness.page.once('dialog', async (dialog) => dialog.accept());
    await harness.page.locator('#ds-restore-file').setInputFiles(packagePath);
    await harness.page.locator('#ds-portability-note').filter({ hasText: '恢复完成' }).waitFor({ timeout: 30_000 });
    const restoredDirs = (await fs.readdir(workDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('兔机米-数字之我恢复-'));
    assert.equal(restoredDirs.length, 1);
    const restoredRoot = path.join(workDir, restoredDirs[0]!.name);
    const restoredManifest = JSON.parse(await fs.readFile(path.join(restoredRoot, 'manifest.json'), 'utf8')) as { id: string };
    const restoredSelf = JSON.parse(await fs.readFile(path.join(restoredRoot, 'digital-self', 'self.json'), 'utf8')) as {
      subjectId: string;
      understandings: unknown[];
    };
    assert.equal(restoredSelf.subjectId, restoredManifest.id);
    assert.deepEqual(restoredSelf.understandings, packageJson.digitalSelf?.understandings);
    assert.equal(await fs.readFile(currentSelfPath, 'utf8'), currentBefore);

    await harness.page.screenshot({
      path: path.join(evidenceDir, 'digital-self-b2-after-1440x900.png'),
      fullPage: true,
    });

    await harness.page.setViewportSize({ width: 1024, height: 768 });
    await harness.page.waitForTimeout(150);
    const mediumOverflow = await harness.page.evaluate('document.documentElement.scrollWidth - window.innerWidth') as number;
    assert.ok(mediumOverflow <= 1, `1024px layout must not overflow horizontally: ${mediumOverflow}`);
    assert.equal(await harness.page.locator('#ds-overview-aside').isVisible(), true);
    await harness.page.screenshot({
      path: path.join(evidenceDir, 'digital-self-b2-after-1024x768.png'),
      fullPage: true,
    });

    await harness.page.setViewportSize({ width: 720, height: 820 });
    await harness.page.waitForTimeout(150);
    const narrowOverflow = await harness.page.evaluate('document.documentElement.scrollWidth - window.innerWidth') as number;
    assert.ok(narrowOverflow <= 1, `720px layout must not overflow horizontally: ${narrowOverflow}`);
    const narrowMain = await harness.page.locator('#digital-self-page').boundingBox();
    const narrowAside = await harness.page.locator('#ds-overview-aside').boundingBox();
    assert.ok(narrowMain && narrowAside && narrowAside.y > narrowMain.y);
    await harness.page.screenshot({
      path: path.join(evidenceDir, 'digital-self-b2-after-720x820.png'),
      fullPage: true,
    });
  } finally {
    await harness.close();
  }
});
