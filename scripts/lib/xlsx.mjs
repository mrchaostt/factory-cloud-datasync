import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

/**
 * 极简 XLSX 读取器：只依赖 Node 标准库（zlib），支持「stored / deflate」两种 ZIP 压缩方式。
 * 只实现种子脚本需要的能力：取工作表名、按行读出单元格文本（共享字符串、内联字符串）。
 * 不支持 ZIP64、加密、公式求值；遇到不支持的结构直接抛错，不静默返回空数据。
 */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const MAX_COMMENT_LENGTH = 0xffff;

export async function readWorkbook(filePath) {
  return openWorkbook(await readFile(filePath));
}

export function openWorkbook(buffer) {
  const entries = readCentralDirectory(buffer);

  function readEntry(name) {
    const entry = entries.get(name);
    if (!entry) {
      throw new Error(`xlsx 缺少内部文件：${name}`);
    }
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`xlsx 不支持的压缩方式（${entry.method}）：${name}`);
    }
    const offset = entry.localOffset;
    if (buffer.readUInt32LE(offset) !== LOCAL_FILE_HEADER_SIGNATURE) {
      throw new Error(`xlsx 本地文件头损坏：${name}`);
    }
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLength + extraLength;
    const raw = buffer.subarray(start, start + entry.compressedSize);
    return entry.method === 0 ? Buffer.from(raw) : inflateRawSync(raw);
  }

  function readText(name) {
    return readEntry(name).toString('utf8');
  }

  const sheets = readSheetIndex(readText('xl/workbook.xml'), readText('xl/_rels/workbook.xml.rels'));
  const sheetNames = sheets.map((sheet) => sheet.name);
  const sharedStrings = entries.has('xl/sharedStrings.xml')
    ? readSharedStrings(readText('xl/sharedStrings.xml'))
    : [];

  return {
    sheetNames,
    readSheetRows(sheetName) {
      const sheet = sheets.find((candidate) => candidate.name === sheetName);
      if (!sheet) {
        throw new Error(`xlsx 中找不到工作表「${sheetName}」，现有：${sheetNames.join('、')}`);
      }
      return readSheetRows(readText(sheet.path), sharedStrings);
    },
  };
}

function readCentralDirectory(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let offset = directoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_SIGNATURE) {
      throw new Error('xlsx 中央目录损坏。');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('xlsx 使用了 ZIP64 结构，暂不支持。');
    }
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function findEndOfCentralDirectory(buffer) {
  const earliest = Math.max(0, buffer.length - 22 - MAX_COMMENT_LENGTH);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      return offset;
    }
  }
  throw new Error('不是有效的 xlsx 文件（找不到 ZIP 目录结尾）。');
}

function readSheetIndex(workbookXml, relationshipsXml) {
  const targets = new Map();
  for (const match of relationshipsXml.matchAll(/<(?:\w+:)?Relationship\b([^>]*?)\/?>/g)) {
    const attributes = parseAttributes(match[1] ?? '');
    if (attributes.Id && attributes.Target) {
      targets.set(attributes.Id, attributes.Target);
    }
  }

  const sheets = [];
  for (const match of workbookXml.matchAll(/<(?:\w+:)?sheet\b([^>]*?)\/?>/g)) {
    const attributes = parseAttributes(match[1] ?? '');
    const name = attributes.name;
    const relationshipId = attributes['r:id'];
    if (!name || !relationshipId) {
      continue;
    }
    const target = targets.get(relationshipId);
    if (!target) {
      throw new Error(`xlsx 工作表「${name}」缺少关系映射。`);
    }
    sheets.push({ name, path: resolveTarget(target) });
  }
  if (sheets.length === 0) {
    throw new Error('xlsx 中没有可读取的工作表。');
  }
  return sheets;
}

function resolveTarget(target) {
  if (target.startsWith('/')) {
    return target.slice(1);
  }
  return target.startsWith('xl/') ? target : `xl/${target}`;
}

function readSharedStrings(xml) {
  const values = [];
  for (const match of xml.matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)) {
    values.push(match[1] ? extractRichText(match[1]) : '');
  }
  return values;
}

function extractRichText(xml) {
  const parts = [];
  for (const match of xml.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)) {
    parts.push(decodeXml(match[1] ?? ''));
  }
  return parts.join('');
}

function readSheetRows(sheetXml, sharedStrings) {
  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const cells = [];
    let nextColumn = 0;
    for (const cellMatch of (rowMatch[1] ?? '').matchAll(
      /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g,
    )) {
      const attributes = parseAttributes(cellMatch[1] ?? '');
      const column = attributes.r ? columnIndex(attributes.r) : nextColumn;
      nextColumn = column + 1;
      const value = readCellValue(attributes.t, cellMatch[2] ?? '', sharedStrings);
      if (value !== null) {
        cells[column] = value;
      }
    }
    rows.push(Array.from(cells, (cell) => cell ?? ''));
  }
  return rows;
}

function readCellValue(type, content, sharedStrings) {
  if (content.length === 0) {
    return null;
  }
  if (type === 'inlineStr') {
    return extractRichText(content);
  }
  const raw = firstTagText(content, 'v');
  if (raw === null) {
    return null;
  }
  if (type === 's') {
    const index = Number(raw);
    if (!Number.isInteger(index) || index < 0 || index >= sharedStrings.length) {
      throw new Error(`xlsx 共享字符串索引越界：${raw}`);
    }
    return sharedStrings[index] ?? '';
  }
  return raw;
}

function firstTagText(xml, tag) {
  const match = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${tag}>`).exec(xml);
  return match ? decodeXml(match[1] ?? '') : null;
}

function columnIndex(reference) {
  const letters = /^[A-Z]+/i.exec(reference)?.[0]?.toUpperCase() ?? 'A';
  let index = 0;
  for (const letter of letters) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

function parseAttributes(source) {
  const attributes = {};
  for (const match of source.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1] ?? ''] = decodeXml(match[2] ?? '');
  }
  return attributes;
}

function decodeXml(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}