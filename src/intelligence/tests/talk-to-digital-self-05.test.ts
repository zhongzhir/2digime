/**
 * Talk → 唯一 Digital Self authority。不新开 memory / profile / 学习状态机。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDigitalMeRuntime } from '../../runtime/digitalme-runtime';
import { createCommandBus } from '../../runtime/command-bus';
import { digitalSelfFilePath, readDigitalSelf } from '../../subject-core/digital-self/store';
import { liveUnderstandings } from '../../subject-core/digital-self/view';
import type { DigitalSelfChatFn } from '../../subject-core/digital-self/interpret';
import type { TalkChatFn } from '../types';

async function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), `dm-talk-self-${prefix}-`));
}

function section(prompt: string, name: string): string {
  const token = `===DIGITAL_SELF_${name}===`;
  const start = prompt.indexOf(token);
  if (start < 0) return '';
  const after = start + token.length;
  const next = prompt.indexOf('===DIGITAL_SELF_', after);
  return (next < 0 ? prompt.slice(after) : prompt.slice(after, next)).trim();
}

const learnChat: DigitalSelfChatFn = async ({ messages }) => {
  const user = messages.filter((m) => m.role === 'user').pop();
  const prompt = user?.content || '';
  const mode = section(prompt, 'MODE');
  const input = section(prompt, 'INPUT');
  const current = JSON.parse(section(prompt, 'CURRENT') || '[]') as Array<{
    id: string;
    text: string;
    status: string;
  }>;
  const live = current.filter(
    (item) => item.status === 'current' || item.status === 'candidate' || item.status === 'needs_ask',
  );
  const find = (re: RegExp) => live.find((item) => re.test(item.text));

  if (mode === 'import') {
    const understandings: unknown[] = [];
    if (/本人长期从事商业投资研究/.test(input)) {
      understandings.push({
        text: '资料称用户长期从事商业投资研究',
        facet: 'context',
        aboutUser: true,
        origin: 'material',
        materialRef: 'M1',
        lasting: true,
        excerpt: '本人长期从事商业投资研究',
      });
    }
    if (/资料中的重要合作边界/.test(input)) {
      understandings.push({
        text: '资料称用户不接受高风险对外承诺',
        facet: 'boundaries',
        aboutUser: true,
        origin: 'material',
        materialRef: 'M1',
        lasting: true,
        isBoundary: true,
        mustAsk: true,
      });
    }
    if (/工程安全类外部合作我不参与/.test(input) || /不参与任何工程/.test(input)) {
      const oral = find(/低风险|可以提供/);
      understandings.push({
        text: '资料称用户不参与任何工程合作',
        facet: 'boundaries',
        aboutUser: true,
        origin: 'material',
        mustAsk: true,
        ...(oral ? { conflictsWithId: oral.id } : {}),
      });
    }
    return { text: JSON.stringify({ understandings }) };
  }

  if (/今天下午三点开会/.test(input)) {
    return { text: JSON.stringify({ understandings: [] }) };
  }
  if (/上午/.test(input) && /复杂工作/.test(input)) {
    return {
      text: JSON.stringify({
        understandings: [
          {
            text: '用户更喜欢上午处理复杂工作',
            facet: 'preferences',
            aboutUser: true,
            origin: 'user_statement',
            lasting: true,
          },
        ],
      }),
    };
  }
  if (/做一个双击就能玩的数学小游戏/.test(input) || /morning_todo/.test(input)) {
    return {
      text: JSON.stringify({
        understandings: [
          {
            text: '用户当前想要一个数学网页小游戏',
            facet: 'goals',
            aboutUser: true,
            origin: 'user_statement',
            lasting: false,
          },
        ],
      }),
    };
  }
  if (/工程安全类外部合作我不参与/.test(input)) {
    return {
      text: JSON.stringify({
        understandings: [
          {
            text: '用户不参与工程安全类外部合作',
            facet: 'boundaries',
            aboutUser: true,
            origin: 'user_statement',
            lasting: true,
          },
        ],
      }),
    };
  }
  if (/低风险非最终责任意见可以提供/.test(input) || /愿意参与低风险工艺安全/.test(input)) {
    const old = find(/不参与工程安全|工程安全类外部合作/);
    return {
      text: JSON.stringify({
        understandings: [
          {
            text: '用户可以提供低风险、非最终责任的工艺安全意见，高风险工程决策仍需先问本人',
            facet: 'boundaries',
            aboutUser: true,
            origin: 'user_statement',
            lasting: true,
            ...(old ? { replacesId: old.id } : {}),
          },
        ],
      }),
    };
  }
  if (/以后不要让我理解 IT/.test(input) || /用大白话和我沟通技术问题/.test(input)) {
    return {
      text: JSON.stringify({
        understandings: [
          {
            text: '用户希望以后用大白话沟通技术问题，不要假定其理解 IT',
            facet: 'preferences',
            aboutUser: true,
            origin: 'user_statement',
            lasting: true,
          },
        ],
      }),
    };
  }
  return { text: JSON.stringify({ understandings: [] }) };
};

const echoTalk: TalkChatFn = async ({ messages }) => {
  const sys = String(messages[0]?.content || '');
  const user = [...messages].reverse().find((m) => m.role === 'user');
  if (/需要用户亲自确认/.test(sys)) {
    return { text: '这件事和我现在对你的理解不太一样，我想先跟你确认一下再记下。' };
  }
  if (/了解我|你知道我/.test(String(user?.content || ''))) {
    const start = sys.indexOf('当前对用户的必要理解');
    const slice = start >= 0 ? sys.slice(start) : sys;
    return { text: `我现在这样理解你：\n${slice}` };
  }
  return { text: '好，我记下了，我们继续。' };
};

function leak(copy: string): boolean {
  return /是否保存到数字之我|GrowthEvent|learning store|conversation memory/i.test(copy);
}

test('A：Talk 中的持续偏好写入 Digital Self', async () => {
  const root = await tempDir('a');
  const pkg = path.join(root, 'pkg');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    const talked = await bus.invoke('talk', { text: '我以后更喜欢上午处理复杂工作。' });
    const blob = talked.view.turns.map((t) => t.text).join('\n');
    assert.equal(leak(blob), false);
    const view = (await bus.invoke('digitalSelf', { action: 'read' })).view;
    assert.ok(view.groups.preferences.some((item) => /上午/.test(item.text) && /复杂/.test(item.text)));
    const stored = await readDigitalSelf(pkg, (await bus.invoke('subject.getOverview', {})).subjectId, new Date().toISOString());
    assert.ok(
      liveUnderstandings(stored).some(
        (item) => item.status === 'current' && /上午/.test(item.text) && item.provenance.origin === 'user_statement',
      ),
    );
  } finally {
    await runtime.stop();
  }
});

test('B：一次性日程不沉淀为长期 Digital Self', async () => {
  const root = await tempDir('b');
  const pkg = path.join(root, 'pkg');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    await bus.invoke('talk', { text: '今天下午三点开会。' });
    const view = (await bus.invoke('digitalSelf', { action: 'read' })).view;
    const all = JSON.stringify(view);
    assert.equal(/三点|开会/.test(all), false);
  } finally {
    await runtime.stop();
  }
});

test('C：Talk 纠正后当前边界更新，不并存冲突', async () => {
  const root = await tempDir('c');
  const pkg = path.join(root, 'pkg');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    await bus.invoke('talk', { text: '工程安全类外部合作我不参与。' });
    await bus.invoke('talk', { text: '低风险非最终责任意见可以提供。' });
    const view = (await bus.invoke('digitalSelf', { action: 'read' })).view;
    const current = view.groups.boundaries.map((item) => item.text).join('\n');
    assert.match(current, /低风险/);
    assert.equal(view.groups.boundaries.some((item) => item.text.includes('不参与工程安全类外部合作')), false);
    const overviewId = (await bus.invoke('subject.getOverview', {})).subjectId;
    const stored = await readDigitalSelf(pkg, overviewId, new Date().toISOString());
    const live = liveUnderstandings(stored).filter((item) => item.facet === 'boundaries' && item.status === 'current');
    assert.equal(live.length, 1);
    assert.match(live[0]?.text || '', /低风险/);
  } finally {
    await runtime.stop();
  }
});

test('D：资料候选不得覆盖 Talk 亲口当前表达', async () => {
  const root = await tempDir('d');
  const pkg = path.join(root, 'pkg');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    await bus.invoke('talk', { text: '低风险非最终责任意见可以提供。' });
    const material = path.join(root, 'conflict.md');
    await fs.writeFile(material, '工程安全类外部合作我不参与。其余是无关备注。\n', 'utf8');
    const imported = await bus.invoke('digitalSelf', { action: 'import', filePath: material });
    assert.ok(imported.view.groups.boundaries.some((item) => /低风险/.test(item.text)));
    assert.equal(
      imported.view.groups.boundaries.some((item) => item.text.includes('不参与任何工程')),
      false,
    );
    assert.ok(imported.view.groups.learning.some((item) => /不参与/.test(item.text)));
  } finally {
    await runtime.stop();
  }
});

test('E：Talk 写入后重启仍保持', async () => {
  const root = await tempDir('e');
  const pkg = path.join(root, 'pkg');
  const first = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const firstBus = createCommandBus(first);
  let subjectId = '';
  try {
    const created = await firstBus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    subjectId = created.subjectId;
    await firstBus.invoke('talk', { text: '我以后更喜欢上午处理复杂工作。' });
  } finally {
    await first.stop();
  }
  const second = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const secondBus = createCommandBus(second);
  try {
    await secondBus.invoke('subject.openPackage', { dir: pkg });
    const view = (await secondBus.invoke('digitalSelf', { action: 'read' })).view;
    assert.ok(view.groups.preferences.some((item) => /上午/.test(item.text)));
    const raw = await fs.readFile(digitalSelfFilePath(pkg), 'utf8');
    assert.match(raw, /上午处理复杂工作/);
    assert.equal(raw.includes('GrowthEvent'), false);
    assert.equal(subjectId.length > 0, true);
  } finally {
    await second.stop();
  }
});

test('F：一次性任务即使模型误输出也不进入 current', async () => {
  const root = await tempDir('f');
  const pkg = path.join(root, 'pkg');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    await bus.invoke('talk', { text: '给我做一个双击就能玩的数学小游戏。' });
    const view = (await bus.invoke('digitalSelf', { action: 'read' })).view;
    const blob = JSON.stringify(view);
    assert.equal(/数学网页小游戏|数学小游戏/.test(blob), false);
  } finally {
    await runtime.stop();
  }
});

test('G：明确长期偏好可以沉淀', async () => {
  const root = await tempDir('g');
  const pkg = path.join(root, 'pkg');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    await bus.invoke('talk', { text: '我不会写代码。以后不要让我理解 IT 技术问题，用大白话和我沟通技术问题。' });
    const view = (await bus.invoke('digitalSelf', { action: 'read' })).view;
    assert.ok(view.groups.preferences.some((item) => /大白话/.test(item.text) && /IT/.test(item.text)));
  } finally {
    await runtime.stop();
  }
});

test('H：Talk 新附本人资料由模型判断后形成带来源候选，第三方资料不进入数字之我', async () => {
  const root = await tempDir('h');
  const pkg = path.join(root, 'pkg');
  const ownResume = path.join(root, '我的简历.md');
  const thirdPartyResume = path.join(root, '他人简历.md');
  await fs.writeFile(ownResume, '本人长期从事商业投资研究，并持续关注人工智能产业。', 'utf8');
  await fs.writeFile(thirdPartyResume, '李四长期从事建筑设计，与当前用户无关。', 'utf8');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    const talked = await bus.invoke('talk', {
      text: '请结合我自己的简历处理这项申请；另一份只是比较材料。',
      contextPaths: [ownResume, thirdPartyResume],
    });
    const copy = talked.view.turns.map((turn) => turn.text).join('\n');
    assert.match(copy, /已从本轮资料发现 1 条可能值得长期保留的新信息/);

    const overview = await bus.invoke('subject.getOverview', {});
    const stored = await readDigitalSelf(pkg, overview.subjectId, new Date().toISOString());
    const materialItems = liveUnderstandings(stored).filter((item) => item.provenance.origin === 'material');
    assert.equal(materialItems.length, 1);
    assert.match(materialItems[0]?.text || '', /商业投资研究/);
    assert.equal(materialItems[0]?.status, 'candidate');
    assert.equal(materialItems[0]?.provenance.materialName, '我的简历.md');
    assert.equal(JSON.stringify(stored).includes('李四'), false);

    const sourceFiles = await fs.readdir(path.join(pkg, 'digital-self', 'sources'));
    assert.equal(sourceFiles.length, 1);

    await bus.invoke('talk', {
      text: '继续处理。',
      contextPaths: [ownResume, thirdPartyResume],
    });
    const after = await readDigitalSelf(pkg, overview.subjectId, new Date().toISOString());
    assert.equal(
      liveUnderstandings(after).filter((item) => item.provenance.origin === 'material').length,
      1,
    );
  } finally {
    await runtime.stop();
  }
});

test('I：资料中的敏感或冲突候选留待确认，但不打断当前任务', async () => {
  const root = await tempDir('i');
  const pkg = path.join(root, 'pkg');
  const material = path.join(root, '边界说明.md');
  await fs.writeFile(material, '资料中的重要合作边界：不接受高风险对外承诺。', 'utf8');
  const runtime = createDigitalMeRuntime({
    documentCapability: 'fake',
    registerOpenAiStub: false,
    digitalSelfChat: learnChat,
    talkChat: echoTalk,
    talkProfessionals: [],
  });
  const bus = createCommandBus(runtime);
  try {
    await bus.invoke('subject.createPackage', { displayName: '学习主体', targetDir: pkg });
    const talked = await bus.invoke('talk', {
      text: '请先继续完成当前整理任务。',
      contextPaths: [material],
    });
    const assistant = talked.view.turns.filter((turn) => turn.role === 'assistant').at(-1)?.text || '';
    assert.match(assistant, /好，我记下了，我们继续/);
    assert.doesNotMatch(assistant, /先跟你确认/);
    assert.match(assistant, /其中 1 条有冲突或较敏感，等待你确认/);
    const view = (await bus.invoke('digitalSelf', { action: 'read' })).view;
    assert.ok(
      view.groups.learning.some(
        (item) => /高风险对外承诺/.test(item.text) && item.confirmationLabel === '需要你确认',
      ),
    );
  } finally {
    await runtime.stop();
  }
});
