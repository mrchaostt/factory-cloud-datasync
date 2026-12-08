import { inflateRawSync } from 'node:zlib';
import type { ExportSaveResult, SessionRole } from './bridge';
import {
  ExportFileNameConflictError,
  readExportSavePayload,
  uniqueExportFilePath,
  writeExportFileExclusive,
  type ExportFileWriteResult
} from './export-file';

/** 需要在主进程二次校验「管理角色」的导出请求被拒绝时统一使用这两句提示 */
export const MANAGER_EXPORT_DENIED = '当前账号无权导出职工产量表。';
export const MANAGER_EXPORT_REVOKED = '当前账号权限已变更，已取消保存。';

/** 二次校验管理角色时最多等待这么久，超时一律视为校验失败（fail-closed） */
export const MANAGER_VERIFY_TIMEOUT_MS = 10_000;

/**
 * 主进程不引入 shared（ESM 包），这里独立维护与 shared isManagerRole 一致的口径：
 * 老板与管理员属于管理角色，录入员不是。
 */
export function isManagerSessionRole(role: SessionRole | null | undefined): boolean {
  return role === 'boss' || role === 'admin';
}

// ---------------------------------------------------------------------------
// ZIP 读取（只读 xl/workbook.xml，用于独立识别导出工作簿种类）
// ---------------------------------------------------------------------------

/** 解压后单条目上限：工作簿 XML 远小于该值，超限直接放弃，避免被压缩炸弹拖住 */
const MAX_ENTRY_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIZE = 22;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_HEADER_SIZE = 30;
/** 注释最长为 65535 字节，EOCD 一定落在文件末尾这段范围内 */
const MAX_ZIP_COMMENT = 0xffff;

/** 越界读取一律返回 -1，所有调用方都必须先判断，保证畸形 ZIP 不会读到缓冲区外 */
function readUInt16LE(bytes: Buffer, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) return -1;
  return bytes.readUInt16LE(offset);
}

function readUInt32LE(bytes: Buffer, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) return -1;
  return bytes.readUInt32LE(offset);
}

/** 从尾部倒着找 EOCD（中央目录结束记录） */
function findEndOfCentralDirectory(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - EOCD_SIZE - MAX_ZIP_COMMENT);
  for (let offset = bytes.length - EOCD_SIZE; offset >= lowest; offset -= 1) {
    if (readUInt32LE(bytes, offset) === EOCD_SIGNATURE) {
      return offset;
    }
  }
  return -1;
}

/**
 * 读取 ZIP 内指定条目的 UTF-8 文本；支持「存储（0）」与「deflate（8）」两种压缩方式。
 * 任何签名不符、越界、方法不支持或解压失败都返回 null，由调用方按 fail-closed 处理。
 */
export function readZipEntryUtf8(bytes: Buffer, entryName: string): string | null {
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) return null;
  const totalEntries = readUInt16LE(bytes, eocd + 10);
  const centralSize = readUInt32LE(bytes, eocd + 12);
  const centralOffset = readUInt32LE(bytes, eocd + 16);
  if (totalEntries < 0 || centralSize < 0 || centralOffset < 0) return null;
  if (centralOffset + centralSize > bytes.length) return null;

  let position = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (readUInt32LE(bytes, position) !== CENTRAL_SIGNATURE) return null;
    const method = readUInt16LE(bytes, position + 10);
    const compressedSize = readUInt32LE(bytes, position + 20);
    const nameLength = readUInt16LE(bytes, position + 28);
    const extraLength = readUInt16LE(bytes, position + 30);
    const commentLength = readUInt16LE(bytes, position + 32);
    const localOffset = readUInt32LE(bytes, position + 42);
    if (
      method < 0 ||
      compressedSize < 0 ||
      nameLength < 0 ||
      extraLength < 0 ||
      commentLength < 0 ||
      localOffset < 0
    ) {
      return null;
    }
    const nameStart = position + CENTRAL_HEADER_SIZE;
    if (nameStart + nameLength > bytes.length) return null;
    const name = bytes.toString('utf8', nameStart, nameStart + nameLength);

    if (name === entryName) {
      if (readUInt32LE(bytes, localOffset) !== 0x04034b50) return null;
      const localNameLength = readUInt16LE(bytes, localOffset + 26);
      const localExtraLength = readUInt16LE(bytes, localOffset + 28);
      if (localNameLength < 0 || localExtraLength < 0) return null;
      const dataStart = localOffset + LOCAL_HEADER_SIZE + localNameLength + localExtraLength;
      if (dataStart + compressedSize > bytes.length) return null;
      if (compressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) return null;
      const payload = bytes.subarray(dataStart, dataStart + compressedSize);
      try {
        const raw = method === 0 ? Buffer.from(payload) : method === 8 ? inflateRawSync(payload) : null;
        if (!raw || raw.length > MAX_ENTRY_UNCOMPRESSED_BYTES) return null;
        return raw.toString('utf8');
      } catch {
        return null;
      }
    }

    position = nameStart + nameLength + extraLength + commentLength;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 工作簿结构识别（只认自家生成的流水明细工作簿，其余结构一律 fail-closed）
// ---------------------------------------------------------------------------

/**
 * 流水明细工作簿的工作表名与顺序，必须与 packages/shared/src/movement-detail-workbook.ts
 * 的 DETAIL_SHEET_NAMES 完全一致；主进程不引入 shared（ESM 包），这里独立维护副本。
 * 注意：主进程只做「结构白名单」判断，任何一项不一致都按未知工作簿处理。
 */
export const MOVEMENT_DETAIL_SHEET_NAMES = [
  '主页',
  '说明',
  '出入库汇总',
  '查询',
  '明细表',
  '商品名称',
  'Sheet1',
  'Sheet2',
  'Sheet3',
  'Sheet4'
] as const;

const ATTRIBUTE_NAME_PATTERN = /^[A-Za-z_:][A-Za-z0-9._:-]*$/;

function isXmlWhitespace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

function isXmlWhitespaceOnly(text: string): boolean {
  for (const char of text) {
    if (!isXmlWhitespace(char)) {
      return false;
    }
  }
  return true;
}

interface XmlElement {
  name: string;
  attributes: Map<string, string>;
  children: XmlElement[];
  selfClosing: boolean;
}

interface ParsedStartTag {
  name: string;
  /** 元素名之后、`>` 之前的原始文本（属性部分，可能为空或只有空白） */
  attributes: string;
  selfClosing: boolean;
  /** `>` 之后的下标 */
  end: number;
}

/**
 * 严格的属性解析：只接受 `name="value"` / `name='value'` 形式，
 * 属性之间必须用空白分隔，名字重复或出现游离字符一律返回 null。
 */
function parseAttributes(source: string): Map<string, string> | null {
  const attributes = new Map<string, string>();
  let index = 0;
  while (index < source.length) {
    const whitespaceStart = index;
    while (index < source.length && isXmlWhitespace(source[index]!)) {
      index += 1;
    }
    if (index >= source.length) {
      // 只有尾部空白
      break;
    }
    if (index === whitespaceStart) {
      // 属性前缺少空白分隔
      return null;
    }
    const nameStart = index;
    while (index < source.length) {
      const char = source[index]!;
      if (isXmlWhitespace(char) || char === '=' || char === '"' || char === "'" || char === '<') {
        break;
      }
      index += 1;
    }
    const name = source.slice(nameStart, index);
    if (!ATTRIBUTE_NAME_PATTERN.test(name)) {
      return null;
    }
    while (index < source.length && isXmlWhitespace(source[index]!)) {
      index += 1;
    }
    if (source[index] !== '=') {
      return null;
    }
    index += 1;
    while (index < source.length && isXmlWhitespace(source[index]!)) {
      index += 1;
    }
    const quote = source[index];
    if (quote !== '"' && quote !== "'") {
      return null;
    }
    index += 1;
    const valueStart = index;
    while (index < source.length && source[index] !== quote) {
      if (source[index] === '<') {
        // 属性值里不允许裸 `<`
        return null;
      }
      index += 1;
    }
    if (index >= source.length) {
      return null;
    }
    const value = source.slice(valueStart, index);
    index += 1;
    if (attributes.has(name)) {
      return null;
    }
    attributes.set(name, value);
  }
  return attributes;
}

/** 读取一个起始标签（含自闭合形式）；标签未闭合、名字非法或属性区出现 `<` 都返回 null */
function readStartTag(source: string, start: number): ParsedStartTag | null {
  if (source[start] !== '<') {
    return null;
  }
  const nameMatch = /^[A-Za-z_:][A-Za-z0-9._:-]*/.exec(source.slice(start + 1));
  if (!nameMatch) {
    return null;
  }
  const name = nameMatch[0];
  const attributesStart = start + 1 + name.length;
  let index = attributesStart;
  let quote: string | null = null;
  while (index < source.length) {
    const char = source[index]!;
    if (quote !== null) {
      if (char === '<') {
        return null;
      }
      if (char === quote) {
        quote = null;
      }
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      index += 1;
      continue;
    }
    if (char === '<') {
      return null;
    }
    if (char === '>') {
      // 不在识别 `/` 前裁掉尾部空白：XML 禁止 `/` 与 `>` 之间出现空白（如 `<sheet name="x" / >`）
      const raw = source.slice(attributesStart, index);
      if (raw.endsWith('/')) {
        return { name, attributes: raw.slice(0, -1), selfClosing: true, end: index + 1 };
      }
      return { name, attributes: raw, selfClosing: false, end: index + 1 };
    }
    index += 1;
  }
  return null;
}

/**
 * 严格解析一份 XML 文档：只允许元素与元素之间的空白文本，
 * 拒绝注释、CDATA、DOCTYPE、处理指令、未闭合标签、多个根元素与根后残留内容。
 */
function parseXmlDocument(source: string): XmlElement | null {
  let index = 0;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  while (index < source.length) {
    if (source[index] !== '<') {
      const nextTag = source.indexOf('<', index);
      const text = nextTag < 0 ? source.slice(index) : source.slice(index, nextTag);
      if (!isXmlWhitespaceOnly(text)) {
        return null;
      }
      if (nextTag < 0) {
        break;
      }
      index = nextTag;
      continue;
    }
    if (source.startsWith('</', index)) {
      const match = /^<\/([A-Za-z_:][A-Za-z0-9._:-]*)[ \t\r\n]*>/.exec(source.slice(index));
      if (!match) {
        return null;
      }
      const current = stack.pop();
      if (!current || current.name !== match[1]) {
        return null;
      }
      index += match[0].length;
      continue;
    }
    if (source.startsWith('<!', index) || source.startsWith('<?', index)) {
      return null;
    }
    const tag = readStartTag(source, index);
    if (!tag) {
      return null;
    }
    const attributes = parseAttributes(tag.attributes);
    if (attributes === null) {
      return null;
    }
    const element: XmlElement = { name: tag.name, attributes, children: [], selfClosing: tag.selfClosing };
    if (stack.length === 0) {
      if (root !== null) {
        // 第二个根元素
        return null;
      }
      root = element;
    } else {
      stack[stack.length - 1]!.children.push(element);
    }
    index = tag.end;
    if (!tag.selfClosing) {
      stack.push(element);
    }
  }
  if (stack.length !== 0) {
    return null;
  }
  return root;
}

function collectElementsByName(element: XmlElement, name: string, out: XmlElement[]): void {
  if (element.name === name) {
    out.push(element);
  }
  for (const child of element.children) {
    collectElementsByName(child, name, out);
  }
}

/**
 * 从 `xl/workbook.xml` 解析工作表名，只接受与自家流水明细工作簿结构一致的文档：
 * - 恰好一个 `<workbook>` 根元素，且根内恰好一个 `<sheets>...</sheets>`；
 * - `<sheets>` 内只允许空白与自闭合 `<sheet .../>`，每个 sheet 必须且只能有一个非空 `name`；
 * - 出现注释 / CDATA / DOCTYPE / 游离 `<sheet>` / 未闭合标签 / 根后残留内容一律 null。
 * 调用方把 null 当作「不是认得的流水明细工作簿」，按 fail-closed 处理。
 */
export function parseWorkbookSheetNames(xml: string): string[] | null {
  if (typeof xml !== 'string') {
    return null;
  }
  if (xml.includes('<!--') || xml.includes('<![CDATA[') || xml.includes('<!DOCTYPE')) {
    return null;
  }
  // XML 1.0 规范：XML 声明只能出现在文档最开头（仅允许前导 BOM），声明前不得出现空白
  let text = xml.replace(/^\uFEFF/, '');
  if (text.startsWith('<?xml')) {
    const declarationMatch =
      /^<\?xml[ \t\r\n]+version=(?:"1\.0"|'1\.0')(?:[ \t\r\n]+encoding=(?:"UTF-8"|'UTF-8'))?(?:[ \t\r\n]+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/.exec(
        text
      );
    if (!declarationMatch) {
      return null;
    }
    text = text.slice(declarationMatch[0].length);
  }
  text = text.trim();
  if (text === '') {
    return null;
  }
  const root = parseXmlDocument(text);
  if (!root || root.name !== 'workbook') {
    return null;
  }

  const sheetsElements: XmlElement[] = [];
  collectElementsByName(root, 'sheets', sheetsElements);
  if (sheetsElements.length !== 1) {
    return null;
  }
  const sheetsElement = sheetsElements[0]!;
  // 自家工作簿的 <sheets> 是 <workbook> 的直接子元素；被别的元素包裹视为未知结构
  if (sheetsElement.selfClosing || !root.children.includes(sheetsElement)) {
    return null;
  }

  // 任何出现在 <sheets> 之外的 <sheet> 都视为伪造结构
  const allSheetElements: XmlElement[] = [];
  collectElementsByName(root, 'sheet', allSheetElements);
  if (allSheetElements.length !== sheetsElement.children.length) {
    return null;
  }

  const sheetNames: string[] = [];
  for (const element of sheetsElement.children) {
    if (element.name !== 'sheet' || !element.selfClosing) {
      return null;
    }
    const name = element.attributes.get('name');
    if (name === undefined || name === '') {
      return null;
    }
    sheetNames.push(name);
  }
  if (sheetNames.length === 0) {
    return null;
  }
  return sheetNames;
}

/**
 * 仅凭 XLSX 字节独立判断本次导出是否必须校验管理角色（不信任渲染进程的 requireManager）：
 * 只有工作表名与顺序都和流水明细工作簿完全一致时返回 false；
 * 其余全部（产量表、缺 xl/workbook.xml、无法解析的 ZIP、伪造/畸形 XML）→ true。
 * 因此渲染进程省略 requireManager 时，产量表依然会被主进程强制校验。
 */
export function detectRequiresManagerFromWorkbook(bytes: Buffer): boolean {
  const workbookXml = readZipEntryUtf8(bytes, 'xl/workbook.xml');
  const sheetNames = workbookXml ? parseWorkbookSheetNames(workbookXml) : null;
  const isMovementDetail =
    sheetNames !== null &&
    sheetNames.length === MOVEMENT_DETAIL_SHEET_NAMES.length &&
    MOVEMENT_DETAIL_SHEET_NAMES.every((expected, index) => sheetNames[index] === expected);
  return !isMovementDetail;
}

// ---------------------------------------------------------------------------
// 服务端角色校验
// ---------------------------------------------------------------------------

export type ManagerVerifyFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * 用主进程记录的 token 直接问服务端「当前账号是不是管理角色」。
 * 渲染进程传入的任何角色都不参与判断；网络异常 / 非 2xx / 解析失败一律 false（fail-closed）。
 */
export async function verifyManagerRoleFromServer(
  token: string | null | undefined,
  apiBaseUrl: string | null | undefined,
  fetchImpl: ManagerVerifyFetch = fetch
): Promise<boolean> {
  if (!token || !apiBaseUrl) {
    return false;
  }
  const url = `${apiBaseUrl.replace(/\/+$/, '')}/auth/me`;
  let response: { ok: boolean; status: number; json(): Promise<unknown> };
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Client-Type': 'desktop',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(MANAGER_VERIFY_TIMEOUT_MS)
    });
  } catch {
    return false;
  }
  if (!response.ok) {
    return false;
  }
  try {
    const body = (await response.json()) as { data?: { role?: unknown } } | null;
    const role = body?.data?.role;
    if (typeof role !== 'string') {
      return false;
    }
    return isManagerSessionRole(role as SessionRole);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 主进程会话追踪：把角色校验绑定到「登录时的 token + API 地址」
// ---------------------------------------------------------------------------

/**
 * 主进程侧唯一可信的登录态来源。
 *
 * 关键不变量：
 * 1. `apiBaseUrl` 在登录（或同 token 续期）时确定，之后渲染进程通过 `config:set`
 *    改地址也不会影响本会话的 `/auth/me` 目标，避免把 token 打到任意地址。
 * 2. 每次 `verifyManager()` 都捕获代次与 token，`await` 返回后必须复核：
 *    期间登出、换号或换 token 一律返回 false（旧请求的结果不能代表当前会话）。
 */
export class MainSessionTracker {
  #rev = 0;
  #opSeq = 0;
  #token: string | null = null;
  #apiBaseUrl: string | null = null;

  /**
   * 异步会话 IPC（如 session:load / session:save）在 await 前调用，记录当前操作序号；
   * 若 await 期间发生了 session:clear 或更新的会话操作，后续 commitSession/commitCleared 将被丢弃。
   */
  beginSessionOp(): number {
    this.#opSeq += 1;
    return this.#opSeq;
  }

  /** 仅当 opSeq 仍为最新会话操作时提交绑定；否则丢弃过期结果，不恢复已清除会话 */
  commitSession(opSeq: number, token: string, apiBaseUrl: string): boolean {
    if (opSeq !== this.#opSeq) {
      return false;
    }
    this.bindSession(token, apiBaseUrl);
    return true;
  }

  /** 仅当 opSeq 仍为最新会话操作时提交清空；否则不覆盖后续新登录会话 */
  commitCleared(opSeq: number): boolean {
    if (opSeq !== this.#opSeq) {
      return false;
    }
    this.clearSession();
    return true;
  }

  /** 记住一次登录：同 token 重复保存（仅刷新 displayName 等）时保留最初绑定的地址 */
  bindSession(token: string, apiBaseUrl: string): void {
    if (typeof token !== 'string' || token === '' || typeof apiBaseUrl !== 'string' || apiBaseUrl === '') {
      this.clearSession();
      return;
    }
    if (this.#token !== token || this.#apiBaseUrl === null) {
      this.#apiBaseUrl = apiBaseUrl;
    }
    this.#token = token;
    this.#rev += 1;
    this.#opSeq += 1;
  }

  clearSession(): void {
    this.#rev += 1;
    this.#opSeq += 1;
    this.#token = null;
    this.#apiBaseUrl = null;
  }

  /** 只有当前会话仍是发起请求时的那个会话，且服务端确认是管理角色，才返回 true */
  async verifyManager(fetchImpl: ManagerVerifyFetch = fetch): Promise<boolean> {
    const expectedRev = this.#rev;
    const token = this.#token;
    const apiBaseUrl = this.#apiBaseUrl;
    if (!token || !apiBaseUrl) {
      return false;
    }
    const ok = await verifyManagerRoleFromServer(token, apiBaseUrl, fetchImpl);
    if (this.#rev !== expectedRev || this.#token !== token) {
      return false;
    }
    return ok;
  }
}

// ---------------------------------------------------------------------------
// export:save
// ---------------------------------------------------------------------------

export interface SaveExportDialogOptions {
  title: string;
  defaultPath: string;
  buttonLabel: string;
  filters: Array<{ name: string; extensions: string[] }>;
  properties: Array<'createDirectory'>;
}

export interface SaveExportDialogSelection {
  canceled: boolean;
  filePath?: string;
}

export interface SaveExportDeps {
  /**
   * 用主进程持有的会话 token 向服务端确认「当前仍是管理角色」。
   * 只有确认是 boss / admin 才能返回 true；未登录、令牌失效、网络异常一律 false。
   */
  verifyManager(): Promise<boolean>;
  /** 默认保存目录（桌面端为「文档」目录）；测试可注入临时目录 */
  defaultDirectory(): string;
  showSaveDialog(options: SaveExportDialogOptions): Promise<SaveExportDialogSelection>;
  /** 落盘实现；默认排他写入，测试可注入以断言是否真的写了文件 */
  writeFile?(filePath: string, bytes: Buffer): Promise<ExportFileWriteResult>;
}

/** 只接受显式布尔值；其它类型一律视为不要求管理角色 */
function readRequireManager(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'requireManager' in value &&
    (value as { requireManager?: unknown }).requireManager === true
  );
}

/**
 * 处理 `export:save` 请求：先做管理角色预检（对话框弹出前），
 * 对话框可能长时间打开，落盘前必须用服务端最新角色再校验一次，权限被收回时绝不写盘。
 *
 * 是否要求管理角色由「渲染进程声明」与「实际工作簿字节」共同决定，二者取或：
 * 渲染进程只能把校验变严（detail 表也要求），绝不能通过省略 / 篡改 requireManager 放宽。
 */
export async function saveExportWithPermission(
  value: unknown,
  deps: SaveExportDeps
): Promise<ExportSaveResult> {
  const payload = readExportSavePayload(value);
  if (!payload) {
    return { saved: false, canceled: false, message: '导出文件数据无效，请重新生成。' };
  }
  const requireManager = readRequireManager(value) || detectRequiresManagerFromWorkbook(payload.bytes);
  if (requireManager && !(await deps.verifyManager())) {
    return { saved: false, canceled: false, message: MANAGER_EXPORT_DENIED };
  }

  const selection = await deps.showSaveDialog({
    title: '保存 Excel 工作簿',
    defaultPath: uniqueExportFilePath(deps.defaultDirectory(), payload.fileName),
    buttonLabel: '保存',
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
    properties: ['createDirectory']
  });
  if (selection.canceled || !selection.filePath) {
    return { saved: false, canceled: true };
  }

  // 对话框期间可能登出、换号或在别处被降级为录入员：落盘前再向服务端确认一次
  if (requireManager && !(await deps.verifyManager())) {
    return { saved: false, canceled: false, message: MANAGER_EXPORT_REVOKED };
  }

  try {
    const write = deps.writeFile ?? writeExportFileExclusive;
    const written = await write(selection.filePath, payload.bytes);
    return {
      saved: true,
      canceled: false,
      fileName: written.fileName,
      filePath: written.filePath,
      renamed: written.renamed
    };
  } catch (error) {
    return {
      saved: false,
      canceled: false,
      message:
        error instanceof ExportFileNameConflictError
          ? error.message
          : '写入文件失败，请确认目标位置可写后重试。'
    };
  }
}
