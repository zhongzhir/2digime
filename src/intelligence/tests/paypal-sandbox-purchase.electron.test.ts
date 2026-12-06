import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { launchDigitalMeElectron, REPO_ROOT, sendChat, skipWelcomeAndEnterShell } from '../../runtime/tests/electron-harness';

test('one explicit Talk click creates only a PayPal Sandbox order',
  { timeout: 120_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_CREATE_ORDER !== '1' },
  async t => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const round = process.env.DIGITALME_PAYPAL_SANDBOX_ORDER_ROUND || 'v2';
    assert.match(round, /^v[2-9]$/);
    const marker = path.join(evidenceDir, `sandbox-order-click-started-${round}.json`);
    await fs.mkdir(evidenceDir, { recursive: true });
    try { await fs.access(marker); t.skip('This one-shot Sandbox order test has already started.'); return; }
    catch { /* first run */ }
    const listener = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-quote-listener.json');
    const connection = JSON.parse(await fs.readFile(listener, 'utf8')) as { purchaseUrl?: string };
    assert.equal(typeof connection.purchaseUrl, 'string');
    const journal = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-orders');
    const createdBefore = (await fs.readdir(journal)).filter(file => file.endsWith('.created.json')).length;
    const captureBefore = (await fs.readdir(journal)).filter(file => file.endsWith('.capture-intent.json')).length;
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      await sendChat(harness.page, '沙箱测试文件报价验收：请向测试商家取得报价。');
      const offer = harness.page.getByRole('listitem', { name: '沙箱报价' });
      await offer.waitFor({ state: 'visible', timeout: 20_000 });
      assert.match(await offer.innerText(), /USD 1\.00/);
      const pay = offer.getByRole('button', { name: '前往测试付款' });
      await pay.waitFor({ state: 'visible' });
      await fs.writeFile(marker, JSON.stringify({ startedAt: new Date().toISOString(),
        userData: harness.userData, scope: 'PayPal Sandbox only' }, null, 2));
      await pay.click();
      await harness.page.waitForFunction("!/正在准备测试收银台/.test(document.querySelector('#chat-status')?.textContent || '')",
        undefined, { timeout: 40_000 });
      assert.match(await harness.page.locator('#chat-status').innerText(), /已准备沙箱订单/);
      await harness.page.getByRole('button', { name: '检查付款结果' }).waitFor({ state: 'visible', timeout: 30_000 });
      assert.match(await harness.page.getByRole('listitem', { name: '沙箱订单' }).innerText(), /沙箱订单/);
      await harness.page.screenshot({ path: path.join(evidenceDir, `sandbox-order-${round}-after-click.png`) });
      const files = await fs.readdir(journal);
      assert.equal(files.filter(file => file.endsWith('.created.json')).length, createdBefore + 1);
      assert.equal(files.filter(file => file.endsWith('.capture-intent.json')).length, captureBefore);
      await harness.page.screenshot({ path: path.join(evidenceDir, `sandbox-order-${round}-created.png`) });
    } finally { await harness.close(); }
  });

test('reopening the same Talk checks the original Sandbox order without creating or capturing another',
  { timeout: 120_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_REOPEN !== '1' },
  async () => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const journal = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-orders');
    const createdBefore = (await fs.readdir(journal)).filter(file => file.endsWith('.created.json')).length;
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      const check = harness.page.getByRole('button', { name: '检查付款结果' });
      await check.waitFor({ state: 'visible', timeout: 20_000 });
      await check.click();
      await harness.page.waitForFunction("/测试收银台|暂不确定/.test(document.querySelector('#chat-status')?.textContent || '')",
        undefined, { timeout: 20_000 });
      const files = await fs.readdir(journal);
      assert.equal(files.filter(file => file.endsWith('.created.json')).length, createdBefore);
      assert.equal(files.filter(file => file.endsWith('.capture-intent.json')).length, 0);
      await harness.page.screenshot({ path: path.join(evidenceDir, 'sandbox-order-reopened.png') });
    } finally { await harness.close(); }
  });

test('the original approved Sandbox order is captured once and delivers the sample file in Talk',
  { timeout: 120_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_CAPTURE !== '1' },
  async () => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const journal = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-orders');
    const createdBefore = (await fs.readdir(journal)).filter(file => file.endsWith('.created.json')).length;
    const captureBefore = (await fs.readdir(journal)).filter(file => file.endsWith('.capture-intent.json')).length;
    const resultBefore = (await fs.readdir(journal)).filter(file => file.endsWith('.result.json')).length;
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      const check = harness.page.getByRole('button', { name: '检查付款结果' });
      await check.waitFor({ state: 'visible', timeout: 20_000 });
      await check.click();
      await harness.page.waitForFunction("/测试付款已核实|订单结果暂不确定|这笔沙箱订单已关闭/.test(document.querySelector('#chat-status')?.textContent || '')",
        undefined, { timeout: 45_000 });
      assert.match(await harness.page.locator('#chat-status').innerText(), /测试付款已核实/);
      const files = await fs.readdir(journal);
      assert.equal(files.filter(file => file.endsWith('.created.json')).length, createdBefore);
      assert.equal(files.filter(file => file.endsWith('.capture-intent.json')).length, captureBefore + 1);
      assert.equal(files.filter(file => file.endsWith('.result.json')).length, resultBefore + 1);
      await harness.page.screenshot({ path: path.join(evidenceDir, 'sandbox-paid-delivered.png') });
    } finally { await harness.close(); }
  });

test('reopening a paid Talk shows the delivered file without an older pending order',
  { timeout: 120_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_POST_PAYMENT !== '1' },
  async () => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      await harness.page.getByText('测试付款已核实，文件已交付。').first().waitFor({ state: 'visible', timeout: 20_000 });
      assert.equal(await harness.page.getByRole('button', { name: '检查付款结果' }).count(), 0);
      await harness.page.screenshot({ path: path.join(evidenceDir, 'sandbox-paid-reopened.png') });
    } finally { await harness.close(); }
  });

test('one explicit Talk refund request returns the original Sandbox capture and persists verified result',
  { timeout: 120_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_REFUND !== '1' },
  async t => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const journal = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-orders');
    const filesBefore = await fs.readdir(journal);
    const refundBefore = filesBefore.filter(file => file.endsWith('.refund-intent.json')).length;
    if (refundBefore > 0) { t.skip('The one-shot Sandbox refund has already been requested.'); return; }
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      const button = harness.page.getByRole('button', { name: '申请测试退款' });
      await button.waitFor({ state: 'visible', timeout: 20_000 });
      await button.click();
      await harness.page.waitForFunction("/测试退款已核实|退款结果暂不确定|测试退款未完成/.test(document.querySelector('#chat-status')?.textContent || '')",
        undefined, { timeout: 45_000 });
      assert.match(await harness.page.locator('#chat-status').innerText(), /测试退款已核实/);
      const files = await fs.readdir(journal);
      assert.equal(files.filter(file => file.endsWith('.refund-intent.json')).length, refundBefore + 1);
      assert.equal(files.filter(file => file.endsWith('.refund-result.json')).length, refundBefore + 1);
      await harness.page.screenshot({ path: path.join(evidenceDir, 'sandbox-refunded.png') });
    } finally { await harness.close(); }
  });

test('reopening a requested refund queries the original result without another refund',
  { timeout: 90_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_REFUND_STATUS !== '1' },
  async t => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const journal = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-orders');
    if ((await fs.readdir(journal)).some(file => file.endsWith('.refund-evidence.json'))
      && (await fs.readFile(path.join(evidenceDir, 'sandbox-buyer-userdata-v2/subjects/default/intelligence/threads/conv_mxb5y0yid5b2b092.json'), 'utf8')).includes('refundEvidence')) {
      t.skip('The original Sandbox refund is already recorded in Talk.'); return;
    }
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      const check = harness.page.getByRole('button', { name: '检查退款结果' });
      await check.waitFor({ state: 'visible', timeout: 20_000 });
      await check.click();
      await harness.page.waitForFunction("/测试退款已核实|退款结果暂不确定|测试退款未完成/.test(document.querySelector('#chat-status')?.textContent || '')",
        undefined, { timeout: 15_000 }).catch(() => {});
      const status = await harness.page.locator('#chat-status').innerText();
      await harness.page.screenshot({ path: path.join(evidenceDir, 'sandbox-refund-status-debug.png') });
      if (!/测试退款已核实/.test(status)) {
        const diagnosis = await harness.page.evaluate(async () => {
          const api = (globalThis as unknown as { digitalMe: { invoke: (name: string, value: unknown) => Promise<{
            view: { paymentRefund?: { offerExecutionId: string } } }> } }).digitalMe;
          const current = await api.invoke('talk', {});
          try {
            await api.invoke('talk', { paymentAction: { kind: 'refund_status',
              offerExecutionId: current.view.paymentRefund?.offerExecutionId } });
            return 'retry_ok';
          } catch (error) { return String((error as Error).message || error).slice(0, 300); }
        });
        assert.match(status, /测试退款已核实/, `${status}; diagnosis=${diagnosis}`);
      }
    } finally { await harness.close(); }
  });

test('reopening a refunded Talk preserves the verified result without another refund action',
  { timeout: 90_000, skip: process.env.DIGITALME_PAYPAL_SANDBOX_POST_REFUND !== '1' },
  async () => {
    const evidenceDir = path.join(REPO_ROOT, 'build/evidence/product-foundation-b4-3a');
    const journal = path.join(REPO_ROOT, 'build/local-services/payment-sandbox/paypal/merchant-orders');
    const before = (await fs.readdir(journal)).filter(file => file.endsWith('.refund-intent.json')).length;
    const harness = await launchDigitalMeElectron({
      userData: path.join(evidenceDir, 'sandbox-buyer-userdata-v2'),
      extraEnv: { DIGITALME_V2_TALK_STUB: '1', DIGITALME_PAYPAL_SANDBOX_QUOTE: '1',
        DIGITALME_PAYPAL_SANDBOX_PURCHASE: '1' },
    });
    try {
      await skipWelcomeAndEnterShell(harness.page);
      await harness.page.getByText('测试退款已核实。').first().waitFor({ state: 'visible', timeout: 20_000 });
      assert.equal(await harness.page.getByRole('button', { name: '申请测试退款' }).count(), 0);
      assert.equal(await harness.page.getByRole('button', { name: '检查退款结果' }).count(), 0);
      assert.equal((await fs.readdir(journal)).filter(file => file.endsWith('.refund-intent.json')).length, before);
      await harness.page.screenshot({ path: path.join(evidenceDir, 'sandbox-refunded-reopened.png') });
    } finally { await harness.close(); }
  });
