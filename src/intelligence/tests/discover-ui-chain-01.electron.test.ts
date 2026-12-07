/**
 * 发现页完整界面链路（不需要任何密钥，不依赖联网成功）。
 *
 * 为什么要有它：此前 open-web-discovery-01.electron.test 需要 GEMINI_API_KEY 和 Owner 的加密密钥副本，
 * 缺任何一个就整条 skip；而且它只直接调用 IPC 取数，没有走页面自己的 refresh → apply → render 链路。
 * renderView 里的 savedScroll 作用域错误（ReferenceError）因此一直没被发现。
 * 这里在真实 Electron 页面里：
 *  1. 监听 pageerror，任何未捕获异常都让测试失败；
 *  2. 用合成卡片真实渲染（含音频、视频、文章），检查单一阅读流和卡片内播放器的展开/收起；
 *  3. 跑页面自己的 refresh() 与搜索框提交，要求都落到真实终态（状态条与取消键消失）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { launchDigitalMeElectron, skipWelcomeAndEnterShell } from '../../runtime/tests/electron-harness';

const CARDS = [
  { itemId: 'c1', title: '一篇较早的文章', url: 'https://example.invalid/a', source: 'example.invalid', contentType: 'article', reason: '依据：测试', text: '摘要一', publishedAt: '2026-10-01T08:00:00.000Z' },
  { itemId: 'c2', title: '一档播客', url: 'https://example.invalid/p', source: 'example.invalid', contentType: 'audio', mediaUrl: 'https://example.invalid/ep.mp3', mimeType: 'audio/mpeg', text: '摘要二' },
  { itemId: 'c3', title: '一个视频', url: 'https://example.invalid/v', source: 'example.invalid', contentType: 'video', mediaUrl: 'https://example.invalid/v.mp4', mimeType: 'video/mp4', text: '摘要三' },
  { itemId: 'c4', title: '只有节目页', url: 'https://example.invalid/show', source: 'example.invalid', contentType: 'video', text: '摘要四：没有媒体直链也是有效推荐' },
  { itemId: 'c5', title: '最新的一篇文章', url: 'https://example.invalid/b', source: 'example.invalid', contentType: 'article', text: '摘要五 {"entityMap":{},"blocks":[{"text":"编辑器尾料"}]}', publishedAt: '2026-11-20T08:00:00.000Z' },
  { itemId: 'c6', title: '再一篇文章', url: 'https://example.invalid/c', source: 'example.invalid', contentType: 'article', text: '摘要六' },
  { itemId: 'c7', title: '有真实图片的图文推荐', url: 'https://example.invalid/image', source: 'example.invalid', contentType: 'image', thumbnailUrl: 'https://example.invalid/cover.png', text: '图片与文字共同构成首条推荐。', publishedAt: '2026-11-18T08:00:00.000Z' },
];

test('发现页：真实渲染、编辑式阅读流、卡片内播放，且页面链路不抛未捕获异常', { timeout: 300_000 }, async () => {
  const harness = await launchDigitalMeElectron({ extraEnv: { DIGITALME_V2_TALK_STUB: '1' } });
  const { page } = harness;
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));
  try {
    let coverBody = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAFElEQVR42mNkYGD4z8DAwMDEAAUADikBAklXiWQAAAAASUVORK5CYII=', 'base64');
    let coverType = 'image/png';
    try {
      coverBody = await fs.readFile(path.join(process.env.WINDIR || 'C:\\Windows', 'Web', 'Wallpaper', 'Windows', 'img0.jpg'));
      coverType = 'image/jpeg';
    } catch {
      /* 非 Windows 测试环境继续使用最小有效图片。 */
    }
    await page.route('https://example.invalid/cover.png', (route) => route.fulfill({
      status: 200,
      contentType: coverType,
      body: coverBody,
    }));
    const settled = async (label: string) => {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        const s = (await page.evaluate(`(() => {
          const st = document.getElementById('content-discover-status');
          const cancel = document.getElementById('btn-discover-cancel');
          return { status: !!st && !st.hidden, cancel: !!cancel && !cancel.hidden };
        })()`)) as { status: boolean; cancel: boolean };
        if (!s.status && !s.cancel) return;
        await page.waitForTimeout(1000);
      }
      assert.fail(`${label}：超过 120 秒仍停在加载态`);
    };
    await skipWelcomeAndEnterShell(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('#nav-discover').click();
    await page.locator('#panel-discover').waitFor({ state: 'visible', timeout: 15_000 });
    await settled('initial refresh');

    // 1) 合成视图真实渲染；renderView 内部任何 ReferenceError 都会让 evaluate 抛出
    await page.evaluate(`(() => {
      window.ContentDiscoverPage.renderView(${JSON.stringify({ headline: '发现', lead: '', cards: CARDS, preferences: [], notice: '', feedMode: 'default' })});
    })()`);
    const list = page.locator('#content-discover-list > li');
    await list.first().waitFor({ timeout: 10_000 });
    assert.equal(await list.count(), CARDS.length);
    assert.match(await list.first().innerText(), /有真实图片的图文推荐/, '已有真实图片时首条应优先成为图文推荐');
    assert.equal(await list.first().locator('.content-discover-cover').count(), 1, '首条图文推荐应显示真实图片');
    assert.match(await list.nth(1).innerText(), /最新的一篇文章/, '其余个人推荐仍应按可信日期从新到旧展示');
    assert.doesNotMatch(await list.nth(1).innerText(), /entityMap|编辑器尾料/, '摘要不应显示来源编辑器的结构化尾料');
    await page.waitForFunction(
      "Boolean(document.querySelector('#content-discover-list img') && document.querySelector('#content-discover-list img').complete && document.querySelector('#content-discover-list img').naturalWidth)",
      undefined,
      { timeout: 10_000 },
    );
    await page.screenshot({
      path: path.join(process.cwd(), 'docs/design/discover-0.4.0-settings-closed.png'),
      fullPage: false,
    });

    assert.equal(await page.locator('.discover-toolbar').count(), 0, '顶部不再显示独立工具条');
    assert.equal(await page.locator('#btn-discover-refresh').isVisible(), true, '换一批必须在内容现场直接可见');
    assert.equal(await page.locator('#btn-discover-refresh').innerText(), '换一批');
    await page.locator('.discover-settings > summary').click();
    assert.equal(await page.locator('.discover-settings-menu #btn-discover-refresh').count(), 0, '设置不重复放置临时换内容动作');
    assert.equal(await page.locator('.discover-settings-menu').getByText('推荐偏好', { exact: true }).isVisible(), true);
    assert.equal(await page.locator('.discover-settings-menu').getByText('你的内容', { exact: true }).isVisible(), true);
    assert.equal(await page.locator('.discover-settings-menu').getByText('来源', { exact: true }).isVisible(), true);
    assert.equal(await page.locator('.discover-settings-menu').getByText('近期影响', { exact: true }).isVisible(), true);
    assert.equal(await page.locator('button[data-discover-section="later"]').isVisible(), true, '设置中可以找到稍后看');
    assert.equal(await page.locator('.discover-settings-menu #content-discover-status').count(), 0, '运行状态不应混进长期设置');
    await page.screenshot({
      path: path.join(process.cwd(), 'docs/design/discover-0.4.0-settings-open.png'),
      fullPage: false,
    });
    await page.setViewportSize({ width: 560, height: 900 });
    const narrowSettingsBox = await page.locator('.discover-settings-menu').boundingBox();
    assert.ok(narrowSettingsBox && narrowSettingsBox.x >= 0 && narrowSettingsBox.x + narrowSettingsBox.width <= 560, '窄屏设置不能横向溢出');
    assert.ok(narrowSettingsBox && narrowSettingsBox.y >= 0 && narrowSettingsBox.y + narrowSettingsBox.height <= 900, '窄屏设置不能纵向溢出');
    assert.equal(await page.locator('#btn-discover-settings-close').isVisible(), true, '窄屏设置必须有明确关闭入口');
    await page.screenshot({
      path: path.join(process.cwd(), 'docs/design/discover-0.4.0-settings-open-narrow.png'),
      fullPage: false,
    });
    await page.locator('#btn-discover-settings-close').click();
    assert.equal(await page.locator('.discover-settings').getAttribute('open'), null);
    await page.setViewportSize({ width: 1280, height: 900 });

    // 2) 标签区分：可在这里播放 / 去原站
    const texts = await page.locator('#content-discover-list').innerText();
    assert.match(texts, /音频 · 可在这里播放/);
    assert.match(texts, /视频 · 可在这里播放/);
    assert.match(texts, /视频 · 去原站/);
    assert.match(texts, /没有媒体直链也是有效推荐/, '没有直链的节目页仍然是一张有效卡片');
    assert.match(texts, /较早内容/, '超过 30 天的内容必须明确标为较早内容');
    const imageCard = page.locator('#content-discover-list > li', { hasText: '有真实图片的图文推荐' });
    assert.equal(await imageCard.locator('button', { hasText: /^打开原文$/ }).isVisible(), true, '图文卡片统一使用“打开原文”');
    assert.doesNotMatch(await imageCard.innerText(), /打开原页/);
    const pageOnlyCard = page.locator('#content-discover-list > li', { hasText: '只有节目页' });
    assert.equal(await pageOnlyCard.locator('button').filter({ hasText: /^去原站观看$/ }).isVisible(), true, '打开原站应是明确可见的主动作');
    assert.equal((await pageOnlyCard.innerText()).includes('浏览器'), false, '用户侧不显示浏览器工程文案');
    await pageOnlyCard.locator('summary[aria-label="更多操作"]').click();
    assert.equal(await pageOnlyCard.locator('button', { hasText: '稍后看' }).isVisible(), true);

    // 搜索失败不能清空已有推荐；恢复动作应直接出现在失败现场。
    await page.evaluate(`(() => {
      window.ContentDiscoverPage.renderView({
        headline: '发现', feedMode: 'intent', searchQuery: '失败测试', searchGenerationId: 'sg_failure_test',
        cards: [], preferences: [], notice: '推荐主链调用失败；未退回旧候选链。',
        responseText: '这次搜索没有在可用时间内完成。'
      });
    })()`);
    assert.equal(await page.locator('#content-discover-list > li').count(), CARDS.length, '失败后应保留原推荐而不是空白页');
    const recoveryState = await page.evaluate(`(() => {
      return ['content-discover-recovery', 'btn-discover-retry', 'btn-discover-personal'].map((id) => {
        const node = document.getElementById(id);
        const rect = node.getBoundingClientRect();
        return { id, hidden: node.hidden, display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility, width: rect.width, height: rect.height, x: rect.x, y: rect.y };
      });
    })()`);
    assert.equal(await page.locator('#content-discover-recovery').isVisible(), true, JSON.stringify(recoveryState));
    assert.equal(await page.locator('#btn-discover-retry').isVisible(), true, JSON.stringify(recoveryState));
    assert.equal(await page.locator('#btn-discover-personal').isVisible(), true, JSON.stringify(recoveryState));
    assert.doesNotMatch(await page.locator('#content-discover-notice').innerText(), /主链|候选链|RSS/);
    await page.screenshot({
      path: path.join(process.cwd(), 'docs/design/discover-0.4.0-search-recovery.png'),
      fullPage: false,
    });
    await page.evaluate(`window.ContentDiscoverPage.renderView(${JSON.stringify({ headline: '发现', lead: '', cards: CARDS, preferences: [], notice: '', feedMode: 'default' })})`);

    // 3) 宽屏和窄屏都保持单一阅读流；真实有封面的首条由 CSS 进入封面 + 正文布局
    const layout = async () =>
      (await page.evaluate(`(() => {
        const items = Array.from(document.querySelectorAll('#content-discover-list > li')).map((n) => n.getBoundingClientRect());
        const columns = new Set(items.map((r) => Math.round(r.left / 8))).size;
        let overlaps = 0;
        for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) {
          const a = items[i], b = items[j];
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps += 1;
        }
        return { columns, overlaps };
      })()`)) as { columns: number; overlaps: number };
    await page.waitForTimeout(500);
    const wide = await layout();
    assert.equal(wide.columns, 1, '宽屏也应保持一条连续阅读流');
    assert.equal(wide.overlaps, 0);
    const rhythm = (await page.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('#content-discover-list > li'));
      const covers = cards.map((n) => {
        const el = n.querySelector('.content-discover-cover');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.height ? Number((r.width / r.height).toFixed(2)) : null;
      }).filter((n) => n);
      const list = document.getElementById('content-discover-list');
      const first = cards[0];
      const listRect = list && list.getBoundingClientRect();
      const firstRect = first && first.getBoundingClientRect();
      return {
        covers,
        listDisplay: list ? getComputedStyle(list).display : '',
        firstWidthDelta: listRect && firstRect ? Math.abs(listRect.width - firstRect.width) : 999,
      };
    })()`)) as { covers: number[]; listDisplay: string; firstWidthDelta: number };
    assert.equal(rhythm.listDisplay, 'block');
    assert.ok(rhythm.firstWidthDelta <= 2, `首条推荐应占满阅读列，宽度差 ${rhythm.firstWidthDelta}px`);
    for (const ratio of rhythm.covers) {
      assert.ok(Math.abs(ratio - 16 / 9) < 0.08, `封面比例应为 16:9，实际 ${ratio}`);
    }
    await page.setViewportSize({ width: 560, height: 900 });
    await page.waitForTimeout(500);
    const narrow = await layout();
    assert.equal(narrow.columns, 1, '窄屏应为单列');
    assert.equal(narrow.overlaps, 0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(500);

    // 4) 卡片内播放器：点击前不存在播放器，点击后只在这张卡片内展开，再点收起
    const audioCard = page.locator('#content-discover-list > li', { hasText: '一档播客' });
    assert.equal(await audioCard.locator('audio, video').count(), 0, '未点击前不得先摆出播放器');
    await audioCard.locator('button', { hasText: '在这里收听' }).click();
    assert.equal(await audioCard.locator('.content-discover-player').isVisible(), true);
    assert.equal(await page.locator('#content-discover-list audio, #content-discover-list video').count(), 1, '只在被点的卡片里出现播放器');
    await audioCard.locator('button', { hasText: '收起' }).click();
    assert.equal(await audioCard.locator('.content-discover-player').isVisible(), false);
    assert.equal(await audioCard.locator('audio').count(), 0);

    // 5) 页面自己的 refresh 与搜索，必须落到真实终态
    // 搜索一开始取消键就必须可见（最长的等待发生在第一批结果之前），点击后落到真实终态
    const cancelVisibleAtStart = await page.evaluate(`(() => {
      void window.ContentDiscoverPage.seek('取消测试查询');
      return !document.getElementById('btn-discover-cancel').hidden;
    })()`);
    assert.equal(cancelVisibleAtStart, true, '搜索刚开始时取消键应已出现');
    await page.evaluate(`(() => { const b = document.getElementById('btn-discover-cancel'); if (b && !b.hidden) b.click(); })()`);
    await settled('cancel');
    await page.evaluate(`window.ContentDiscoverPage.refresh()`);
    await settled('refresh');
    await page.locator('#content-discover-query').fill('适合通勤听的科技播客');
    await page.locator('#content-discover-query').press('Enter');
    await settled('seek');

    assert.deepEqual(pageErrors, [], `页面出现未捕获异常：${pageErrors.join(' | ')}`);
  } finally {
    await harness.close();
  }
});
