import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFile } from '../../infrastructure/fs-atomic';
import type { SubjectIdentity } from '../subject-package';
import { DIGITAL_SELF_SCHEMA_VERSION, type DigitalSelf, type Understanding } from './types';

export const DIGITAL_SELF_PACKAGE_FORMAT = '2digime-digital-self' as const;
export const DIGITAL_SELF_PACKAGE_VERSION = 1 as const;

const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const MAX_EVIDENCE_FILES = 200;
const MAX_EVIDENCE_BYTES = 20 * 1024 * 1024;

export interface DigitalSelfAuthorizationReference {
  id: string;
  kind: 'local-filesystem';
  grantedAt: string;
}

export interface PortableDigitalSelfIdentity {
  displayName: string;
  description?: string;
  username?: string;
  bio?: string;
  email?: string;
  phone?: string;
}

export interface PortableDigitalSelfEvidence {
  name: string;
  text: string;
  sha256: string;
}

interface PortableDigitalSelfPayload {
  format: typeof DIGITAL_SELF_PACKAGE_FORMAT;
  formatVersion: typeof DIGITAL_SELF_PACKAGE_VERSION;
  exportedAt: string;
  subject: {
    sourceSubjectId: string;
    identity: PortableDigitalSelfIdentity;
  };
  digitalSelf: DigitalSelf;
  evidence: PortableDigitalSelfEvidence[];
  authorizationReferences: DigitalSelfAuthorizationReference[];
}

export interface PortableDigitalSelfPackage extends PortableDigitalSelfPayload {
  manifest: {
    algorithm: 'sha256';
    entries: Array<{ path: string; bytes: number; sha256: string }>;
    checksum: string;
  };
}

export interface PortableDigitalSelfPreview {
  exportedAt: string;
  displayName: string;
  factCount: number;
  evidenceCount: number;
  authorizationReferenceCount: number;
  checksum: string;
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function stringField(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > maxLength) return undefined;
  return text;
}

function portableIdentity(identity: SubjectIdentity): PortableDigitalSelfIdentity {
  if (!identity || typeof identity !== 'object') throw new Error('数据包缺少有效的身份摘要。');
  const displayName = stringField(identity.displayName, 40);
  if (!displayName) throw new Error('数字之我的展示名无效，无法导出。');
  const description = stringField(identity.description, 2000);
  const username = stringField(identity.username, 32);
  const bio = stringField(identity.bio, 160);
  const email = stringField(identity.email, 320);
  const phone = stringField(identity.phone, 40);
  return {
    displayName,
    ...(description ? { description } : {}),
    ...(username ? { username } : {}),
    ...(bio ? { bio } : {}),
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
  };
}

function isUnderstanding(value: unknown): value is Understanding {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  const provenance = item.provenance;
  if (!provenance || typeof provenance !== 'object') return false;
  const source = provenance as Record<string, unknown>;
  return (
    typeof item.id === 'string' && item.id.length > 0 &&
    typeof item.text === 'string' && item.text.length > 0 &&
    typeof item.facet === 'string' &&
    typeof item.status === 'string' &&
    typeof item.confirmed === 'boolean' &&
    typeof item.updatedAt === 'string' &&
    typeof source.origin === 'string' &&
    typeof source.actor === 'string' &&
    typeof source.statedAt === 'string'
  );
}

function isDigitalSelf(value: unknown): value is DigitalSelf {
  if (!value || typeof value !== 'object') return false;
  const self = value as Record<string, unknown>;
  return (
    self.schemaVersion === DIGITAL_SELF_SCHEMA_VERSION &&
    typeof self.subjectId === 'string' && self.subjectId.length > 0 &&
    typeof self.updatedAt === 'string' &&
    Array.isArray(self.understandings) &&
    self.understandings.every(isUnderstanding)
  );
}

function payloadOf(pkg: PortableDigitalSelfPackage): PortableDigitalSelfPayload {
  return {
    format: pkg.format,
    formatVersion: pkg.formatVersion,
    exportedAt: pkg.exportedAt,
    subject: pkg.subject,
    digitalSelf: pkg.digitalSelf,
    evidence: pkg.evidence,
    authorizationReferences: pkg.authorizationReferences,
  };
}

function manifestEntries(payload: PortableDigitalSelfPayload): PortableDigitalSelfPackage['manifest']['entries'] {
  const identity = JSON.stringify(payload.subject.identity);
  const self = JSON.stringify(payload.digitalSelf);
  const authorizationReferences = JSON.stringify(payload.authorizationReferences);
  return [
    { path: 'subject/identity.json', bytes: Buffer.byteLength(identity), sha256: sha256(identity) },
    { path: 'digital-self/self.json', bytes: Buffer.byteLength(self), sha256: sha256(self) },
    ...payload.evidence.map((item) => ({
      path: `digital-self/sources/${item.name}`,
      bytes: Buffer.byteLength(item.text),
      sha256: sha256(item.text),
    })),
    {
      path: 'authorization/references.json',
      bytes: Buffer.byteLength(authorizationReferences),
      sha256: sha256(authorizationReferences),
    },
  ];
}

function validatePackage(value: unknown): PortableDigitalSelfPackage {
  if (!value || typeof value !== 'object') throw new Error('这不是有效的数字之我数据包。');
  const pkg = value as PortableDigitalSelfPackage;
  if (pkg.format !== DIGITAL_SELF_PACKAGE_FORMAT || pkg.formatVersion !== DIGITAL_SELF_PACKAGE_VERSION) {
    throw new Error('这份数据包的格式或版本不受支持。');
  }
  if (!stringField(pkg.exportedAt, 80)) throw new Error('数据包缺少有效的导出时间。');
  if (!pkg.subject || typeof pkg.subject !== 'object' || !stringField(pkg.subject.sourceSubjectId, 200)) {
    throw new Error('数据包缺少有效的主体标识。');
  }
  const identity = portableIdentity(pkg.subject.identity as SubjectIdentity);
  if (!isDigitalSelf(pkg.digitalSelf) || pkg.digitalSelf.subjectId !== pkg.subject.sourceSubjectId) {
    throw new Error('数据包中的数字之我事实无效或主体不一致。');
  }
  if (!Array.isArray(pkg.evidence) || pkg.evidence.length > MAX_EVIDENCE_FILES) {
    throw new Error('数据包中的证据文件数量无效。');
  }
  let evidenceBytes = 0;
  const evidenceNames = new Set<string>();
  for (const item of pkg.evidence) {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || typeof item.text !== 'string') {
      throw new Error('数据包中的证据记录无效。');
    }
    if (path.basename(item.name) !== item.name || !/^[A-Za-z0-9._-]+\.txt$/.test(item.name)) {
      throw new Error('数据包中的证据文件名无效。');
    }
    if (evidenceNames.has(item.name)) throw new Error('数据包中存在重复的证据文件。');
    evidenceNames.add(item.name);
    evidenceBytes += Buffer.byteLength(item.text);
    if (evidenceBytes > MAX_EVIDENCE_BYTES || item.sha256 !== sha256(item.text)) {
      throw new Error('数据包中的证据校验失败。');
    }
  }
  if (!Array.isArray(pkg.authorizationReferences)) {
    throw new Error('数据包中的授权引用无效。');
  }
  for (const ref of pkg.authorizationReferences) {
    if (!ref || ref.kind !== 'local-filesystem' || !stringField(ref.id, 200) || !stringField(ref.grantedAt, 80)) {
      throw new Error('数据包中的授权引用无效。');
    }
    if ('folder' in (ref as unknown as Record<string, unknown>)) {
      throw new Error('数据包不应包含本机授权路径。');
    }
  }
  if (!pkg.manifest || pkg.manifest.algorithm !== 'sha256' || !Array.isArray(pkg.manifest.entries)) {
    throw new Error('数据包缺少有效的校验清单。');
  }
  const normalized: PortableDigitalSelfPackage = {
    ...pkg,
    subject: { sourceSubjectId: pkg.subject.sourceSubjectId, identity },
  };
  const payload = payloadOf(normalized);
  const expectedEntries = manifestEntries(payload);
  if (JSON.stringify(pkg.manifest.entries) !== JSON.stringify(expectedEntries)) {
    throw new Error('数据包清单与内容不一致。');
  }
  if (pkg.manifest.checksum !== sha256(JSON.stringify(payload))) {
    throw new Error('数据包整体校验失败，未执行恢复。');
  }
  return normalized;
}

async function readEvidence(packageRoot: string): Promise<PortableDigitalSelfEvidence[]> {
  const dir = path.join(packageRoot, 'digital-self', 'sources');
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((name) => name.endsWith('.txt')).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (names.length > MAX_EVIDENCE_FILES) throw new Error('证据文件过多，暂时无法导出。');
  const evidence: PortableDigitalSelfEvidence[] = [];
  let totalBytes = 0;
  for (const name of names) {
    if (path.basename(name) !== name || !/^[A-Za-z0-9._-]+\.txt$/.test(name)) continue;
    const text = await fs.readFile(path.join(dir, name), 'utf8');
    totalBytes += Buffer.byteLength(text);
    if (totalBytes > MAX_EVIDENCE_BYTES) throw new Error('数字之我的证据内容过大，暂时无法导出。');
    evidence.push({ name, text, sha256: sha256(text) });
  }
  return evidence;
}

function fileStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(Date.now());
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace('T', '-');
}

async function availableExportPath(targetDir: string, exportedAt: string): Promise<string> {
  const base = `兔机米-数字之我-${fileStamp(exportedAt)}`;
  for (let index = 0; index < 100; index += 1) {
    const suffix = `-${randomBytes(4).toString('hex')}`;
    const candidate = path.join(targetDir, `${base}${suffix}.json`);
    try {
      await fs.access(candidate);
    } catch {
      return candidate;
    }
  }
  throw new Error('目标文件夹中同名数据包过多，请换一个文件夹。');
}

export async function exportPortableDigitalSelfPackage(input: {
  packageRoot: string;
  subjectId: string;
  identity: SubjectIdentity;
  digitalSelf: DigitalSelf;
  authorizationReferences: DigitalSelfAuthorizationReference[];
  targetDir?: string;
  /** 来自系统保存对话框的明确文件位置；保留 targetDir 兼容非界面调用。 */
  targetPath?: string;
  exportedAt: string;
}): Promise<{ filePath: string; preview: PortableDigitalSelfPreview }> {
  const requestedPath = String(input.targetPath || '').trim();
  const targetDir = path.resolve(requestedPath ? path.dirname(requestedPath) : String(input.targetDir || ''));
  const stat = await fs.stat(targetDir);
  if (!stat.isDirectory()) throw new Error('请选择一个有效的数据包保存位置。');
  if (input.digitalSelf.subjectId !== input.subjectId) throw new Error('当前数字之我的主体标识不一致。');
  const payload: PortableDigitalSelfPayload = {
    format: DIGITAL_SELF_PACKAGE_FORMAT,
    formatVersion: DIGITAL_SELF_PACKAGE_VERSION,
    exportedAt: input.exportedAt,
    subject: {
      sourceSubjectId: input.subjectId,
      identity: portableIdentity(input.identity),
    },
    digitalSelf: input.digitalSelf,
    evidence: await readEvidence(input.packageRoot),
    authorizationReferences: input.authorizationReferences.map((ref) => ({
      id: ref.id,
      kind: 'local-filesystem',
      grantedAt: ref.grantedAt,
    })),
  };
  const pkg: PortableDigitalSelfPackage = {
    ...payload,
    manifest: {
      algorithm: 'sha256',
      entries: manifestEntries(payload),
      checksum: sha256(JSON.stringify(payload)),
    },
  };
  const validated = validatePackage(pkg);
  const filePath = requestedPath
    ? path.resolve(/\.json$/i.test(requestedPath) ? requestedPath : `${requestedPath}.json`)
    : await availableExportPath(targetDir, input.exportedAt);
  await atomicWriteFile(filePath, `${JSON.stringify(validated, null, 2)}\n`, {
    // 精确文件位置来自系统保存对话框；用户确认覆盖时允许 Windows 完成替换。
    allowUnlinkFallback: requestedPath ? true : false,
  });
  return { filePath, preview: previewPortableDigitalSelfPackage(validated) };
}

export function previewPortableDigitalSelfPackage(pkg: PortableDigitalSelfPackage): PortableDigitalSelfPreview {
  return {
    exportedAt: pkg.exportedAt,
    displayName: pkg.subject.identity.displayName,
    factCount: pkg.digitalSelf.understandings.length,
    evidenceCount: pkg.evidence.length,
    authorizationReferenceCount: pkg.authorizationReferences.length,
    checksum: pkg.manifest.checksum,
  };
}

export async function inspectPortableDigitalSelfPackage(filePath: string): Promise<{
  package: PortableDigitalSelfPackage;
  preview: PortableDigitalSelfPreview;
}> {
  const resolved = path.resolve(filePath);
  const stat = await fs.stat(resolved);
  if (!stat.isFile() || stat.size > MAX_PACKAGE_BYTES) throw new Error('这份数字之我数据包过大或不是文件。');
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(resolved, 'utf8'));
  } catch {
    throw new Error('这不是可读取的数字之我数据包。');
  }
  const pkg = validatePackage(parsed);
  return { package: pkg, preview: previewPortableDigitalSelfPackage(pkg) };
}

export async function restorePortableDigitalSelfPackage(input: {
  filePath: string;
  targetPackageRoot: string;
  targetSubjectId: string;
  restoredAt: string;
}): Promise<PortableDigitalSelfPreview> {
  const inspected = await inspectPortableDigitalSelfPackage(input.filePath);
  const targetRoot = path.resolve(input.targetPackageRoot);
  const digitalSelfDir = path.join(targetRoot, 'digital-self');
  try {
    await fs.access(digitalSelfDir);
    throw new Error('目标主体已经包含数字之我，恢复已停止。');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const stage = path.join(targetRoot, `.digital-self-restore-${randomBytes(8).toString('hex')}`);
  try {
    const sourcesDir = path.join(stage, 'sources');
    await fs.mkdir(sourcesDir, { recursive: true });
    for (const evidence of inspected.package.evidence) {
      await atomicWriteFile(path.join(sourcesDir, evidence.name), evidence.text, { allowUnlinkFallback: false });
    }
    const restoredSelf: DigitalSelf = {
      ...inspected.package.digitalSelf,
      subjectId: input.targetSubjectId,
      updatedAt: input.restoredAt,
    };
    await atomicWriteFile(path.join(stage, 'self.json'), `${JSON.stringify(restoredSelf, null, 2)}\n`, {
      allowUnlinkFallback: false,
    });
    await fs.rename(stage, digitalSelfDir);
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return inspected.preview;
}
