import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { contentDigest, normalizeText } from '../../infrastructure/digest';
import { extractFile, MAX_EXTRACT_CHARS } from '../../infrastructure/extract';
import { readZipEntries } from '../../infrastructure/zip';

export const EXTERNAL_AI_MAX_FILE_BYTES = 100 * 1024 * 1024;

export interface ExternalAiImportMaterial {
  materialName: string;
  text: string;
  digest: string;
  formatLabel: '普通资料' | 'JSON 资料' | 'AI 对话导出包';
  messageCount?: number;
  conversationCount?: number;
  truncated: boolean;
  warning?: string;
}

interface ExportedMessage {
  text: string;
  title?: string;
  at?: string;
}

export async function extractExternalAiMaterial(filePath: string): Promise<ExternalAiImportMaterial> {
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error('请选择一份文件。');
  if (stat.size > EXTERNAL_AI_MAX_FILE_BYTES) {
    throw new Error('文件超过 100 MB。首版请先在原 AI 中生成“关于我”的总结，再粘贴或保存为文件导入。');
  }
  const ext = path.extname(filePath).toLowerCase();
  const materialName = path.basename(filePath);
  if (ext === '.zip') return extractConversationArchive(filePath, materialName);
  if (ext === '.json') return extractJsonMaterial(filePath, materialName);

  const extracted = await extractFile(filePath);
  if (extracted.status !== 'ok' || !extracted.text) {
    throw new Error(extracted.warning || '这份资料没能读出来。');
  }
  return {
    materialName,
    text: extracted.text,
    digest: extracted.digest || contentDigest(extracted.text),
    formatLabel: '普通资料',
    truncated: Boolean(extracted.truncated),
    ...(extracted.truncated
      ? { warning: '资料超过 20 万字符，本次只预览已读取的前 20 万字符。' }
      : {}),
  };
}

export function materialFromPastedSummary(text: string, materialName = '其它 AI 对我的总结.txt'): ExternalAiImportMaterial {
  return finalizeMaterial(materialName, text, '普通资料');
}

async function extractJsonMaterial(filePath: string, materialName: string): Promise<ExternalAiImportMaterial> {
  const raw = await fs.readFile(filePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('JSON 文件无法解析。');
  }
  const messages = collectUserMessages(parsed);
  if (messages.length === 0) {
    return finalizeMaterial(materialName, JSON.stringify(parsed, null, 2), 'JSON 资料');
  }
  return finalizeConversationMaterial(materialName, messages, 'JSON 资料');
}

async function extractConversationArchive(
  filePath: string,
  materialName: string,
): Promise<ExternalAiImportMaterial> {
  const entries = readZipEntries(await fs.readFile(filePath), {
    maxEntries: 5_000,
    maxEntryUncompressedBytes: 50 * 1024 * 1024,
    maxTotalUncompressedBytes: 200 * 1024 * 1024,
  });
  const jsonEntries = [...entries.entries()]
    .filter(([name]) => /(?:^|\/)(?:conversations?|chats?|messages?)(?:[-_][^/]*)?\.json$/i.test(name))
    .sort(([a], [b]) => a.localeCompare(b));
  if (jsonEntries.length === 0) {
    throw new Error('压缩包中没有找到可识别的 conversations、chats 或 messages JSON。');
  }

  const messages: ExportedMessage[] = [];
  for (const [name, data] of jsonEntries) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString('utf8')) as unknown;
    } catch {
      throw new Error(`压缩包里的 ${path.basename(name)} 无法解析。`);
    }
    messages.push(...collectUserMessages(parsed));
  }
  if (messages.length === 0) {
    throw new Error('导出包里没有找到可识别的用户发言；未写入任何内容。');
  }
  return finalizeConversationMaterial(materialName, messages, 'AI 对话导出包');
}

function finalizeConversationMaterial(
  materialName: string,
  messages: ExportedMessage[],
  formatLabel: ExternalAiImportMaterial['formatLabel'],
): ExternalAiImportMaterial {
  const unique = dedupeMessages(messages);
  const titles = new Set(unique.map((item) => item.title).filter((value): value is string => Boolean(value)));
  const body = unique.map((item, index) => {
    const meta = [item.title, item.at].filter(Boolean).join(' · ');
    return `--- 用户发言 ${index + 1}${meta ? `（${meta}）` : ''} ---\n${item.text}`;
  });
  const prefix = [
    '来源说明：以下内容由兔机米在本机从外部 AI 导出文件中机械提取。',
    '只包含可识别的用户发言；外部 AI 的回复不作为用户亲口事实。所有提议仍需用户预览，且只能先成为候选。',
  ].join('\n');
  const result = finalizeMaterial(materialName, [prefix, ...body].join('\n\n'), formatLabel);
  return {
    ...result,
    messageCount: unique.length,
    conversationCount: titles.size,
  };
}

function finalizeMaterial(
  materialName: string,
  rawText: string,
  formatLabel: ExternalAiImportMaterial['formatLabel'],
): ExternalAiImportMaterial {
  const normalized = normalizeText(rawText);
  if (!normalized) throw new Error('资料里没有可读内容。');
  const truncated = normalized.length > MAX_EXTRACT_CHARS;
  const text = truncated ? normalized.slice(0, MAX_EXTRACT_CHARS) : normalized;
  return {
    materialName,
    text,
    digest: contentDigest(text),
    formatLabel,
    truncated,
    ...(truncated
      ? { warning: '内容超过 20 万字符，本次只预览已读取的前 20 万字符；建议同时导入原 AI 生成的“关于我”总结。' }
      : {}),
  };
}

function collectUserMessages(root: unknown): ExportedMessage[] {
  const result: ExportedMessage[] = [];
  const visited = new Set<object>();

  const walk = (value: unknown, inheritedTitle?: string): void => {
    if (!value || typeof value !== 'object') return;
    if (visited.has(value as object)) return;
    visited.add(value as object);
    if (Array.isArray(value)) {
      for (const item of value) walk(item, inheritedTitle);
      return;
    }
    const row = value as Record<string, unknown>;
    const ownTitle = firstString(row.title, row.name, row.subject) || inheritedTitle;
    const message = asUserMessage(row, ownTitle);
    if (message) result.push(message);
    for (const child of Object.values(row)) walk(child, ownTitle);
  };
  walk(root);
  return result;
}

function asUserMessage(row: Record<string, unknown>, title?: string): ExportedMessage | null {
  const author = row.author && typeof row.author === 'object'
    ? (row.author as Record<string, unknown>)
    : undefined;
  const role = firstString(author?.role, row.role, row.sender, row.author_role)?.toLowerCase();
  if (role !== 'user' && role !== 'human') return null;
  const text = messageText(row);
  if (!text) return null;
  const at = normalizeTimestamp(row.create_time ?? row.created_at ?? row.timestamp ?? row.updated_at);
  return { text, ...(title ? { title } : {}), ...(at ? { at } : {}) };
}

function messageText(row: Record<string, unknown>): string {
  if (typeof row.text === 'string') return normalizeText(row.text);
  if (typeof row.content === 'string') return normalizeText(row.content);
  if (row.content && typeof row.content === 'object') {
    const content = row.content as Record<string, unknown>;
    if (Array.isArray(content.parts)) {
      return normalizeText(content.parts.map(partText).filter(Boolean).join('\n'));
    }
    if (typeof content.text === 'string') return normalizeText(content.text);
  }
  if (Array.isArray(row.parts)) {
    return normalizeText(row.parts.map(partText).filter(Boolean).join('\n'));
  }
  return '';
}

function partText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const row = value as Record<string, unknown>;
  return firstString(row.text, row.content) || '';
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function normalizeTimestamp(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const millis = value < 10_000_000_000 ? value * 1000 : value;
    const date = new Date(millis);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value.trim().slice(0, 80) : date.toISOString();
  }
  return undefined;
}

function dedupeMessages(messages: ExportedMessage[]): ExportedMessage[] {
  const seen = new Set<string>();
  const result: ExportedMessage[] = [];
  for (const item of messages) {
    const text = normalizeText(item.text);
    if (!text) continue;
    const key = `${item.at || ''}\u0000${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...item, text });
  }
  return result;
}
