import test from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { launchDigitalMeElectron, skipWelcomeAndEnterShell } from './electron-harness';

test('模型连接设置：目录投影、连接后保存、失败不覆盖与 Anthropic 预设', { timeout: 180_000 }, async () => {
  let requestCount = 0;
  const server = http.createServer(async (req, res) => {
    requestCount += 1;
    for await (const _chunk of req) { /* consume */ }
    if (req.headers.authorization === 'Bearer bad-key') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"bad key"}}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: '好' }, finish_reason: 'stop' }],
      usage: { total_tokens: 3 },
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

  const first = await launchDigitalMeElectron();
  let second: Awaited<ReturnType<typeof launchDigitalMeElectron>> | null = null;
  try {
    await skipWelcomeAndEnterShell(first.page);
    await first.page.locator('#nav-settings').click();
    await first.page.locator('#view-settings').waitFor({ state: 'visible' });
    await first.page.locator('#advanced-ai-capability > summary').click();
    await first.page.locator('#ai-capability-path-byok').check();
    await first.page.locator('#ai-capability-byok-fields').waitFor({ state: 'visible' });

    const options = await first.page.locator('#model-provider option').allTextContents();
    assert.ok(options.includes('智谱 AI（标准 API）'));
    assert.ok(options.includes('Anthropic'));
    assert.ok(options.includes('其他 OpenAI 兼容服务'));
    assert.equal(await first.page.locator('#btn-test-model').count(), 0);
    assert.equal(await first.page.locator('#btn-save-model').innerText(), '连接并保存');

    await first.page.locator('#model-provider').selectOption('openai-compatible');
    await first.page.locator('#model-base-url').fill(baseUrl);
    await first.page.locator('#model-id').fill('good-model');
    await first.page.locator('#model-api-key').fill('good-key');
    await first.page.locator('#btn-save-model').click();
    try {
      await first.page.locator('#model-connection-summary').waitFor({ state: 'visible', timeout: 20_000 });
    } catch (error) {
      const diagnostic = await first.page.evaluate(`(() => ({
        status: document.querySelector('#settings-status')?.textContent || '',
        connection: document.querySelector('#model-connection-state')?.textContent || '',
        saveDisabled: !!document.querySelector('#btn-save-model')?.disabled,
        provider: document.querySelector('#model-provider')?.value || '',
        baseUrl: document.querySelector('#model-base-url')?.value || '',
        model: document.querySelector('#model-id')?.value || ''
      }))()`);
      throw new Error(`连接摘要未出现；requestCount=${requestCount}；ui=${JSON.stringify(diagnostic)}；${String(error)}`);
    }
    assert.match(await first.page.locator('#settings-status').innerText(), /连接成功/);
    assert.match(await first.page.locator('#model-connection-summary-text').innerText(), /good-model 已连接/);

    await first.page.locator('#model-api-key').fill('bad-key');
    await first.page.locator('#btn-save-model').click();
    await first.page.waitForFunction(
      `document.querySelector('#settings-status')?.textContent?.includes('API Key 无效')`,
      undefined,
      { timeout: 20_000 },
    );
    const statusAfterFailure = (await first.page.evaluate(
      `window.digitalMe.getModelStatus()`,
    )) as { status: { model: string; baseUrl: string } };
    assert.equal(statusAfterFailure.status.model, 'good-model');
    assert.equal(statusAfterFailure.status.baseUrl, baseUrl);

    await first.page.locator('#model-provider').selectOption('anthropic');
    assert.equal(await first.page.locator('#model-base-url').inputValue(), 'https://api.anthropic.com/v1');
    assert.equal(await first.page.locator('#model-id').inputValue(), 'claude-sonnet-5');
    assert.match((await first.page.locator('#model-protocol-hint').textContent()) || '', /Anthropic Messages/);

    await first.page.setViewportSize({ width: 800, height: 600 });
    await first.page.evaluate(`document.body.style.zoom = '2'`);
    await first.page.locator('#btn-save-model').scrollIntoViewIfNeeded();
    const primaryReachable = (await first.page.evaluate(`(() => {
      const el = document.getElementById('btn-save-model');
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight;
    })()`)) as boolean;
    assert.equal(primaryReachable, true);
    await first.page.evaluate(`document.body.style.zoom = ''`);

    const userData = first.userData;
    await first.close();
    second = await launchDigitalMeElectron({ userData });
    const persisted = (await second.page.evaluate(
      `window.digitalMe.getModelStatus()`,
    )) as { status: { model: string; baseUrl: string } };
    assert.equal(persisted.status.model, 'good-model');
    assert.equal(persisted.status.baseUrl, baseUrl);
  } finally {
    await first.close();
    if (second) await second.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
