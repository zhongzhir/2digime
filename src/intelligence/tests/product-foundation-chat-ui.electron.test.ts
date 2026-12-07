import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  launchDigitalMeElectron,
  REPO_ROOT,
  sendChat,
  skipWelcomeAndEnterShell,
} from '../../runtime/tests/electron-harness';

type LayoutSnapshot = {
  innerWidth: number;
  documentScrollWidth: number;
  panelDisplay: string;
  panelGridColumns: string;
  panelGridRows: string;
  asideBottom: number;
  mainTop: number;
  turnsTop: number;
  sidebarVisible: boolean;
  sidebarWidth: number;
  sessionListVisible: boolean;
  streamClientHeight: number;
  streamScrollHeight: number;
  turnsClientHeight: number;
  turnsScrollHeight: number;
  turnsClientWidth: number;
  turnWidth: number;
  composerVisible: boolean;
  composerBottom: number;
  inputVisible: boolean;
  sendVisible: boolean;
};

async function layoutSnapshot(page: import('playwright').Page): Promise<LayoutSnapshot> {
  return page.evaluate(`(() => {
    const visible = (node) => !!node && getComputedStyle(node).display !== 'none' && node.getBoundingClientRect().width > 0;
    const sidebar = document.getElementById('chat-session-aside');
    const panel = document.getElementById('panel-chat');
    const sessions = document.getElementById('chat-session-list');
    const main = document.querySelector('.chat-main');
    const stream = document.querySelector('.chat-stream');
    const turns = document.getElementById('chat-turns');
    const turn = document.querySelector('.chat-turn');
    const composer = document.querySelector('.chat-composer');
    const input = document.getElementById('chat-input');
    const send = document.getElementById('btn-chat-send');
    const sidebarBox = sidebar ? sidebar.getBoundingClientRect() : { width: 0 };
    const mainBox = main ? main.getBoundingClientRect() : { top: 0 };
    const turnsBox = turns ? turns.getBoundingClientRect() : { top: 0 };
    const turnBox = turn ? turn.getBoundingClientRect() : { width: 0 };
    const composerBox = composer ? composer.getBoundingClientRect() : { bottom: 0 };
    const panelStyle = panel ? getComputedStyle(panel) : null;
    return {
      innerWidth: window.innerWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      panelDisplay: panelStyle ? panelStyle.display : '',
      panelGridColumns: panelStyle ? panelStyle.gridTemplateColumns : '',
      panelGridRows: panelStyle ? panelStyle.gridTemplateRows : '',
      asideBottom: sidebar ? sidebar.getBoundingClientRect().bottom : 0,
      mainTop: mainBox.top,
      turnsTop: turnsBox.top,
      sidebarVisible: visible(sidebar),
      sidebarWidth: sidebarBox.width,
      sessionListVisible: visible(sessions),
      streamClientHeight: stream ? stream.clientHeight : 0,
      streamScrollHeight: stream ? stream.scrollHeight : 0,
      turnsClientHeight: turns ? turns.clientHeight : 0,
      turnsScrollHeight: turns ? turns.scrollHeight : 0,
      turnsClientWidth: turns ? turns.clientWidth : 0,
      turnWidth: turnBox.width,
      composerVisible: visible(composer),
      composerBottom: composerBox.bottom,
      inputVisible: visible(input),
      sendVisible: visible(send),
    };
  })()`);
}

test('B1：长对话内容态、真实 UI 发送、新建与切换在桌面和窄窗保持可用', { timeout: 240_000 }, async () => {
  const harness = await launchDigitalMeElectron({
    extraEnv: { DIGITALME_V2_TALK_STUB: '1' },
  });
  const evidenceDir = path.join(REPO_ROOT, 'build', 'evidence', 'product-foundation-next-01');
  const { page } = harness;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await skipWelcomeAndEnterShell(page);

    const prompts = Array.from({ length: 10 }, (_, index) => {
      const number = String(index + 1).padStart(3, '0');
      return `长对话验收-${number}：请把这一轮作为连续对话的一部分，并用简短中文回应。这里加入足够长的正文，用来验证阅读列宽、自动换行、头像、时间和滚动区域都不会挤压输入框。`;
    });
    for (const prompt of prompts) await sendChat(page, prompt);

    assert.equal(await page.locator('.chat-turn-user').count(), prompts.length);
    assert.equal(await page.locator('.chat-turn-assistant').count(), prompts.length);
    assert.ok(await page.locator('.chat-date-divider').count() >= 1);
    assert.equal(await page.locator('.talk-avatar').count(), 0, '对话不应再用头像图标占据正文空间');
    assert.deepEqual(await page.locator('.chat-turn-user .talk-role').allTextContents(), Array(prompts.length).fill('我'));
    assert.deepEqual(await page.locator('.chat-turn-assistant .talk-role').allTextContents(), Array(prompts.length).fill('兔机米'));
    await page.locator('.chat-turn-user').last().scrollIntoViewIfNeeded();

    const desktop = await layoutSnapshot(page);
    assert.equal(desktop.documentScrollWidth <= desktop.innerWidth + 2, true, JSON.stringify(desktop));
    assert.equal(desktop.sidebarVisible, true);
    assert.equal(desktop.sessionListVisible, true);
    assert.equal(desktop.sidebarWidth >= 225 && desktop.sidebarWidth <= 250, true, JSON.stringify(desktop));
    assert.equal(desktop.turnWidth <= 902, true, JSON.stringify(desktop));
    assert.equal(desktop.turnsScrollHeight > desktop.turnsClientHeight, true, JSON.stringify(desktop));
    assert.equal(desktop.composerVisible && desktop.inputVisible && desktop.sendVisible, true, JSON.stringify(desktop));
    assert.equal(desktop.composerBottom <= 900, true, JSON.stringify(desktop));

    await fs.mkdir(evidenceDir, { recursive: true });
    await page.screenshot({
      path: path.join(evidenceDir, 'implementation-chat-populated-1440x900.png'),
      fullPage: false,
    });

    await page.locator('#btn-chat-new').click();
    await page.locator('#chat-status', { hasText: '已开始新对话' }).waitFor({ timeout: 10_000 });
    assert.equal((await page.locator('#chat-turns').innerText()).includes('长对话验收-001'), false);
    await sendChat(page, '第二场对话验收：请确认这是一场独立的新对话。');
    assert.match(await page.locator('#chat-turns').innerText(), /第二场对话验收/);

    const firstSession = page.locator('#chat-session-list .chat-session-title', { hasText: '长对话验收-001' });
    await firstSession.click();
    await page.locator('#chat-turns', { hasText: '长对话验收-010' }).waitFor({ timeout: 15_000 });
    assert.equal(await firstSession.evaluate((node) => node.classList.contains('active')), true);

    await page.setViewportSize({ width: 1024, height: 768 });
    const tablet = await layoutSnapshot(page);
    assert.equal(tablet.documentScrollWidth <= tablet.innerWidth + 2, true, JSON.stringify(tablet));
    assert.equal(tablet.sessionListVisible, true);
    assert.equal(tablet.composerVisible && tablet.inputVisible && tablet.sendVisible, true, JSON.stringify(tablet));
    assert.equal(tablet.composerBottom <= 768, true, JSON.stringify(tablet));
    await page.screenshot({
      path: path.join(evidenceDir, 'implementation-chat-populated-1024x768.png'),
      fullPage: false,
    });

    await page.setViewportSize({ width: 720, height: 820 });
    const narrow = await layoutSnapshot(page);
    assert.equal(narrow.documentScrollWidth <= narrow.innerWidth + 2, true, JSON.stringify(narrow));
    assert.equal(narrow.sidebarVisible, true);
    assert.equal(narrow.sessionListVisible, false);
    assert.equal(narrow.mainTop >= narrow.asideBottom - 1, true, JSON.stringify(narrow));
    assert.equal(narrow.turnsTop >= narrow.asideBottom - 1, true, JSON.stringify(narrow));
    assert.equal(narrow.composerVisible && narrow.inputVisible && narrow.sendVisible, true, JSON.stringify(narrow));
    assert.equal(narrow.composerBottom <= 820, true, JSON.stringify(narrow));
    assert.equal(await page.locator('#btn-chat-new').isVisible(), true);
    await page.screenshot({
      path: path.join(evidenceDir, 'implementation-chat-populated-720x820.png'),
      fullPage: false,
    });
  } finally {
    await harness.close();
  }
});
