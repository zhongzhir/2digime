import { inflateRawSync } from 'node:zlib';

/**
 * 最小 ZIP 读写(OOXML 用途;思路摘取重写自 Legacy 自解析方案,零代码复制)。
 * 读:解析 End of Central Directory → 中央目录 → 本地头,支持 stored/deflate。
 * 写:stored(无压缩)条目 + 正确 CRC32,Word/WPS 可打开。
 */
export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface ZipReadLimits {
  maxEntries?: number;
  maxEntryUncompressedBytes?: number;
  maxTotalUncompressedBytes?: number;
}

export function readZipEntries(zip: Buffer, limits: ZipReadLimits = {}): Map<string, Buffer> {
  const eocdOffset = findEocd(zip);
  const entryCount = zip.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zip.readUInt32LE(eocdOffset + 16);
  const maxEntries = limits.maxEntries ?? 10_000;
  const maxEntryBytes = limits.maxEntryUncompressedBytes ?? 256 * 1024 * 1024;
  const maxTotalBytes = limits.maxTotalUncompressedBytes ?? 512 * 1024 * 1024;
  if (entryCount > maxEntries) throw new Error(`zip entries exceed limit: ${entryCount}`);
  if (centralDirOffset < 0 || centralDirOffset >= zip.length) {
    throw new Error('corrupt zip: central directory out of bounds');
  }

  const entries = new Map<string, Buffer>();
  let cursor = centralDirOffset;
  let totalUncompressedBytes = 0;
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor < 0 || cursor + 46 > zip.length) {
      throw new Error('corrupt zip: central directory entry out of bounds');
    }
    if (zip.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('corrupt zip: bad central directory signature');
    }
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const uncompressedSize = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const localHeaderOffset = zip.readUInt32LE(cursor + 42);
    if (uncompressedSize > maxEntryBytes) {
      throw new Error(`zip entry exceeds limit: ${uncompressedSize}`);
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > maxTotalBytes) {
      throw new Error(`zip expanded content exceeds limit: ${totalUncompressedBytes}`);
    }
    if (cursor + 46 + nameLength + extraLength + commentLength > zip.length) {
      throw new Error('corrupt zip: central directory metadata out of bounds');
    }
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');

    if (localHeaderOffset < 0 || localHeaderOffset + 30 > zip.length) {
      throw new Error('corrupt zip: local header out of bounds');
    }
    if (zip.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error('corrupt zip: bad local header signature');
    }
    const localNameLength = zip.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = zip.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    if (dataStart < 0 || dataStart + compressedSize > zip.length) {
      throw new Error('corrupt zip: compressed data out of bounds');
    }
    const compressed = zip.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = inflateRawSync(compressed, { maxOutputLength: maxEntryBytes });
    } else {
      throw new Error(`unsupported zip compression method: ${method}`);
    }
    if (data.length !== uncompressedSize) {
      throw new Error('corrupt zip: uncompressed size mismatch');
    }
    entries.set(name, data);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function writeZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // method: stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10); // method: stored
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + entry.data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function findEocd(zip: Buffer): number {
  const min = Math.max(0, zip.length - 22 - 65_535);
  for (let i = zip.length - 22; i >= min; i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('corrupt zip: end of central directory not found');
}

const CRC_TABLE = buildCrcTable();

function buildCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
