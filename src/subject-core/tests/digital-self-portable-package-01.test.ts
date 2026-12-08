import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDigitalMeRuntime } from '../../runtime/digitalme-runtime';
import {
  inspectPortableDigitalSelfPackage,
} from '../digital-self/portable-package';
import { readDigitalSelf, writeDigitalSelf } from '../digital-self/store';
import type { DigitalSelf } from '../digital-self/types';

test('数字之我导出包含可核验清单，并可恢复到另一隔离主体目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dmv2-ds-portable-'));
  const sourceDir = path.join(root, 'source');
  const exportDir = path.join(root, 'exports');
  const restoreParent = path.join(root, 'restored');
  await fs.mkdir(exportDir, { recursive: true });
  await fs.mkdir(restoreParent, { recursive: true });

  const runtime = createDigitalMeRuntime({ documentCapability: 'fake', registerOpenAiStub: false });
  const created = await runtime.createPackage({ displayName: '张三', targetDir: sourceDir });
  await runtime.digitalSelf({
    action: 'identityUpdate',
    displayName: '张三',
    bio: '正在做 A 项目',
    email: 'owner@example.com',
  });
  const sourceSelf: DigitalSelf = {
    schemaVersion: 1,
    subjectId: created.subjectId,
    updatedAt: '2026-12-03T01:00:00.000Z',
    understandings: [
      {
        id: 'understanding_goal_a',
        text: '当前主要在做 A 项目',
        facet: 'goals',
        status: 'current',
        confirmed: true,
        provenance: {
          origin: 'user_statement',
          actor: 'owner',
          statedAt: '2026-12-03T01:00:00.000Z',
          excerpt: '我现在主要在做 A 项目',
        },
        updatedAt: '2026-12-03T01:00:00.000Z',
      },
    ],
  };
  await writeDigitalSelf(sourceDir, sourceSelf);
  const evidenceDir = path.join(sourceDir, 'digital-self', 'sources');
  await fs.mkdir(evidenceDir, { recursive: true });
  await fs.writeFile(path.join(evidenceDir, 'evidence-a.txt'), '我现在主要在做 A 项目', 'utf8');

  const exactExportPath = path.join(exportDir, '我的数字之我.json');
  const exported = await runtime.digitalSelf({ action: 'export', targetPath: exactExportPath });
  assert.ok(exported.exportPath);
  assert.equal(exported.exportPath, exactExportPath);
  assert.equal(exported.portability?.factCount, 1);
  assert.equal(exported.portability?.evidenceCount, 1);
  const inspected = await inspectPortableDigitalSelfPackage(exported.exportPath!);
  assert.equal(inspected.package.subject.identity.displayName, '张三');
  assert.equal(inspected.package.subject.identity.email, 'owner@example.com');
  assert.equal(inspected.package.manifest.algorithm, 'sha256');
  assert.equal(inspected.package.evidence[0]?.text, '我现在主要在做 A 项目');

  const restoredResult = await runtime.digitalSelf({
    action: 'restore',
    filePath: exported.exportPath,
    targetDir: restoreParent,
  });
  assert.ok(restoredResult.restorePath);
  assert.notEqual(path.resolve(restoredResult.restorePath!), path.resolve(sourceDir));
  assert.equal(path.dirname(path.resolve(restoredResult.restorePath!)), path.resolve(restoreParent));

  const restoredRuntime = createDigitalMeRuntime({ documentCapability: 'fake', registerOpenAiStub: false });
  const opened = await restoredRuntime.openPackage({ dir: restoredResult.restorePath! });
  const restoredSelf = await readDigitalSelf(restoredResult.restorePath!, opened.subjectId, '2026-12-03T02:00:00.000Z');
  assert.notEqual(restoredSelf.subjectId, sourceSelf.subjectId);
  assert.deepEqual(restoredSelf.understandings, sourceSelf.understandings);
  const restoredEvidence = await fs.readFile(
    path.join(restoredResult.restorePath!, 'digital-self', 'sources', 'evidence-a.txt'),
    'utf8',
  );
  assert.equal(restoredEvidence, '我现在主要在做 A 项目');

  const sourceAfter = await readDigitalSelf(sourceDir, created.subjectId, '2026-12-03T02:00:00.000Z');
  assert.deepEqual(sourceAfter, sourceSelf);
});

test('数字之我恢复在校验失败时拒绝，且不创建目标主体目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dmv2-ds-tamper-'));
  const sourceDir = path.join(root, 'source');
  const exportDir = path.join(root, 'exports');
  const restoreParent = path.join(root, 'restored');
  await fs.mkdir(exportDir, { recursive: true });
  await fs.mkdir(restoreParent, { recursive: true });
  const runtime = createDigitalMeRuntime({ documentCapability: 'fake', registerOpenAiStub: false });
  const created = await runtime.createPackage({ displayName: '校验测试', targetDir: sourceDir });
  await writeDigitalSelf(sourceDir, {
    schemaVersion: 1,
    subjectId: created.subjectId,
    updatedAt: '2026-12-03T01:00:00.000Z',
    understandings: [{
      id: 'fact_one',
      text: '原始事实',
      facet: 'about_me',
      status: 'current',
      confirmed: true,
      provenance: { origin: 'user_statement', actor: 'owner', statedAt: '2026-12-03T01:00:00.000Z' },
      updatedAt: '2026-12-03T01:00:00.000Z',
    }],
  });
  const exported = await runtime.digitalSelf({ action: 'export', targetDir: exportDir });
  const tamperedPath = path.join(root, 'tampered.json');
  const tampered = JSON.parse(await fs.readFile(exported.exportPath!, 'utf8')) as {
    digitalSelf: { understandings: Array<{ text: string }> };
  };
  tampered.digitalSelf.understandings[0]!.text = '被篡改的事实';
  await fs.writeFile(tamperedPath, JSON.stringify(tampered), 'utf8');

  await assert.rejects(
    runtime.digitalSelf({ action: 'restore', filePath: tamperedPath, targetDir: restoreParent }),
    /清单与内容不一致|整体校验失败/,
  );
  assert.deepEqual(await fs.readdir(restoreParent), []);
});
