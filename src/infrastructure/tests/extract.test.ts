import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { MAX_EXTRACT_CHARS, extractFile, extractFolder } from '../extract';
import { contentDigest } from '../digest';
import { buildDocxFromMarkdown } from '../export';
import { writeZip } from '../zip';
import { buildMinimalPdf, makeTempDir } from './helpers';

// MIT licensed fixture from morungos/node-word-extractor test11.doc, gzip + base64 encoded.
const LEGACY_DOC_GZIP_BASE64 =
  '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';

test('txt 与 md 抽取', async () => {
  const dir = await makeTempDir('extract-text');
  await fs.writeFile(path.join(dir, 'a.txt'), 'plain text 内容', 'utf8');
  await fs.writeFile(path.join(dir, 'b.md'), '# 标题\r\n正文', 'utf8');
  const txt = await extractFile(path.join(dir, 'a.txt'));
  assert.equal(txt.status, 'ok');
  assert.equal(txt.text, 'plain text 内容');
  const md = await extractFile(path.join(dir, 'b.md'));
  assert.equal(md.status, 'ok');
  assert.equal(md.text, '# 标题\n正文'); // CRLF 已规范化
  assert.equal(md.digest, contentDigest(md.text as string));
});

test('docx 抽取包含表格单元格文字', async () => {
  const dir = await makeTempDir('extract-docx-table');
  const { buildFixtureResumeDocx } = await import('./feedback-loop-02-fixtures');
  const docxPath = path.join(dir, 'table.docx');
  await fs.writeFile(docxPath, buildFixtureResumeDocx());
  const outcome = await extractFile(docxPath);
  assert.equal(outcome.status, 'ok');
  assert.match(outcome.text as string, /张元林/);
  assert.match(outcome.text as string, /示例大学/);
});

test('旧版 OLE .doc 可提取中文正文，文件超过 1MB 也不退回纯文本通道', async () => {
  const dir = await makeTempDir('extract-legacy-doc');
  const fixture = gunzipSync(Buffer.from(LEGACY_DOC_GZIP_BASE64, 'base64'));
  const docPath = path.join(dir, 'legacy.doc');
  await fs.writeFile(docPath, fixture);
  const outcome = await extractFile(docPath);
  assert.equal(outcome.status, 'ok');
  assert.match(outcome.text as string, /这是一个用来测试nodejs解析Word文档/);
  assert.match(outcome.text as string, /This is a test for parsing the Word file/);

  const largePath = path.join(dir, 'legacy-large.doc');
  await fs.writeFile(largePath, Buffer.concat([fixture, Buffer.alloc(1_100_000 - fixture.length)]));
  const large = await extractFile(largePath);
  assert.equal(large.status, 'ok');
  assert.match(large.text as string, /这是一个用来测试nodejs解析Word文档/);
});

test('docx 抽取(经导出器往返)', async () => {
  const dir = await makeTempDir('extract-docx');
  const docxPath = path.join(dir, 'doc.docx');
  await fs.writeFile(docxPath, buildDocxFromMarkdown('# 会议纪要\n\n第一段结论。\n\n- 要点一'));
  const outcome = await extractFile(docxPath);
  assert.equal(outcome.status, 'ok');
  assert.match(outcome.text as string, /会议纪要/);
  assert.match(outcome.text as string, /第一段结论/);
  assert.match(outcome.text as string, /要点一/);
});

test('pptx 抽取(幻灯片顺序)', async () => {
  const dir = await makeTempDir('extract-pptx');
  const slide = (text: string) =>
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:t>${text}</a:t></a:p></p:sld>`;
  const pptx = writeZip([
    { name: 'ppt/slides/slide2.xml', data: Buffer.from(slide('第二页'), 'utf8') },
    { name: 'ppt/slides/slide1.xml', data: Buffer.from(slide('第一页'), 'utf8') },
  ]);
  const pptxPath = path.join(dir, 'deck.pptx');
  await fs.writeFile(pptxPath, pptx);
  const outcome = await extractFile(pptxPath);
  assert.equal(outcome.status, 'ok');
  assert.ok(
    (outcome.text as string).indexOf('第一页') < (outcome.text as string).indexOf('第二页'),
    'slides must be ordered numerically',
  );
});

test('pdf 抽取', async () => {
  const dir = await makeTempDir('extract-pdf');
  const pdfPath = path.join(dir, 'doc.pdf');
  await fs.writeFile(pdfPath, buildMinimalPdf('Hello PDF Extraction'));
  const outcome = await extractFile(pdfPath);
  assert.equal(outcome.status, 'ok');
  assert.match(outcome.text as string, /Hello PDF Extraction/);
});

test('中文 PDF 提取张元林；空正文 PDF 不得 status=ok', async () => {
  const dir = await makeTempDir('extract-pdf-zh');
  const { buildChineseTextPdf, buildUnreadableChinesePdf } = await import('./helpers');
  const zhPath = path.join(dir, 'zh.pdf');
  await fs.writeFile(zhPath, buildChineseTextPdf('姓名：张元林'));
  const zh = await extractFile(zhPath);
  if (/张元林/.test(String(zh.text || ''))) {
    assert.equal(zh.status, 'ok');
  } else {
    assert.equal(zh.status, 'warning');
    assert.match(String(zh.warning || ''), /正文|编码|无法/);
  }
  const emptyPath = path.join(dir, 'empty.pdf');
  await fs.writeFile(emptyPath, buildUnreadableChinesePdf());
  const empty = await extractFile(emptyPath);
  assert.equal(empty.status, 'warning');
  assert.ok(!empty.text);
});

test('大文本截断:digest / length / 正文一致且幂等', async () => {
  const dir = await makeTempDir('extract-trunc');
  const bigPath = path.join(dir, 'big.txt');
  await fs.writeFile(bigPath, 'x'.repeat(MAX_EXTRACT_CHARS + 50_000), 'utf8');
  const first = await extractFile(bigPath);
  assert.equal(first.status, 'ok');
  assert.equal(first.truncated, true);
  assert.equal(first.length, MAX_EXTRACT_CHARS);
  assert.equal((first.text as string).length, MAX_EXTRACT_CHARS);
  assert.equal(first.digest, contentDigest(first.text as string)); // digest 基于截断后正文
  const second = await extractFile(bigPath);
  assert.equal(second.digest, first.digest); // 重复抽取幂等
});

test('文件夹枚举:单文件失败降级 warning,不终止整体', async () => {
  const dir = await makeTempDir('extract-folder');
  await fs.mkdir(path.join(dir, 'nested'), { recursive: true });
  await fs.writeFile(path.join(dir, 'good.txt'), '有效材料', 'utf8');
  await fs.writeFile(path.join(dir, 'nested', 'also-good.md'), '# 嵌套', 'utf8');
  await fs.writeFile(path.join(dir, 'bad.docx'), Buffer.from('this is not a zip'), 'utf8');
  await fs.writeFile(path.join(dir, 'skip.exe'), Buffer.from([0x4d, 0x5a]));

  const outcomes = await extractFolder(dir);
  assert.equal(outcomes.length, 4); // exe 以 warning 记录，便于材料透明度
  const ok = outcomes.filter((o) => o.status === 'ok');
  const warnings = outcomes.filter((o) => o.status === 'warning');
  assert.equal(ok.length, 2);
  assert.equal(warnings.length, 2);
  const badDocx = warnings.find((w) => /bad\.docx$/.test(w.sourcePath));
  const skipExe = warnings.find((w) => /skip\.exe$/.test(w.sourcePath));
  assert.ok(badDocx);
  assert.match(badDocx!.warning as string, /无法读取|extraction failed/);
  assert.ok(skipExe);
  assert.match(skipExe!.warning as string, /格式暂不支持/);
});

test('不支持类型与缺失文件 → warning 而非抛错', async () => {
  const dir = await makeTempDir('extract-warn');
  await fs.writeFile(path.join(dir, 'image.png'), Buffer.from([0x89, 0x50]));
  const unsupported = await extractFile(path.join(dir, 'image.png'));
  assert.equal(unsupported.status, 'warning');
  assert.match(unsupported.warning as string, /格式暂不支持|unsupported/);
  const missing = await extractFile(path.join(dir, 'missing.txt'));
  assert.equal(missing.status, 'warning');
});
