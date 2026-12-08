/**
 * 按时间段生成「职工产量统计」XLSX 工作簿。
 *
 * 不依赖 Node 运行时：XML 用纯 JS 拼装，ZIP 用 fflate 的同步 deflate，
 * Electron 渲染进程、Expo / Hermes 与 Node 测试共用同一份实现。
 *
 * 工作簿结构：
 * - 第 1 个工作表「产量汇总」：罗列时间段内每位职工按规格的产出数量与重量（含个人小计与全厂总计）；
 * - 后续工作表：按每位职工单独拆表，展示该职工在该时间段内的每条入库生产明细（日期、职工、规格、数量、重量）及个人合计。
 */

import { deflateSync, strToU8 } from 'fflate';

export const SUMMARY_SHEET_NAME = '产量汇总';

export const SUMMARY_HEADERS: readonly string[] = ['职工', '规格', '数量(件)', '重量(吨)'];

export const WORKER_DETAIL_HEADERS: readonly string[] = ['日期', '职工', '规格', '数量(件)', '重量(吨)'];

const UNASSIGNED_WORKER_LABEL = '未登记职工';

const STYLE = {
  default: 0,
  title: 1,
  subtitle: 2,
  header: 3,
  date: 4,
  text: 5,
  number: 6,
  weight: 7,
  subtotalText: 8,
  subtotalNumber: 9,
  subtotalWeight: 10,
  totalText: 11,
  totalNumber: 12,
  totalWeight: 13,
  emptyNotice: 14,
} as const;

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const INVALID_SHEET_CHARS = /[\\/*?:[\]\t\r\n]/g;
const EDGE_TRIM_PATTERN = /^[\s']+|[\s']+$/g;
const END_TRIM_PATTERN = /[\s']+$/g;
const MAX_SHEET_NAME_LENGTH = 31;

/** 职工产量工作簿的明细数据行（仅入库生产记录） */
export interface MovementWorkbookRow {
  occurredOn: string;
  workerId?: string | null;
  workerName?: string | null;
  materialName: string;
  quantity: string;
  weightKg: string;
  createdAt?: string;
}

interface NormalizedRow {
  occurredOn: string;
  groupKey: string;
  rawWorkerName: string;
  isUnassigned: boolean;
  materialName: string;
  quantity: string;
  weightKg: string;
  createdAt: string;
}

interface SpecAggregate {
  materialName: string;
  quantityMilli: bigint;
  weightMilli: bigint;
}

interface WorkerGroup {
  groupKey: string;
  displayLabel: string;
  sheetName: string;
  isUnassigned: boolean;
  rows: NormalizedRow[];
  specs: SpecAggregate[];
  totalQuantityMilli: bigint;
  totalWeightMilli: bigint;
}

interface WorksheetOptions {
  sheetData: string;
  dimension?: string;
  columns?: Array<{ min: number; max: number; width: number; hidden?: boolean }>;
  autoFilter?: string;
  merges?: string[];
  freezeRows?: number;
}

interface StringTable {
  add(value: string): number;
  toXml(): string;
}

/**
 * XML 1.0 只允许 #x9 / #xA / #xD 以及 #x20 以上的合法字符。
 * 数据库里的物料名/职工名可能含控制字符或孤立代理项，写入前替换为 U+FFFD，保证 OOXML 可解析。
 */
function sanitizeXmlText(value: unknown): string {
  let result = '';
  for (const character of String(value)) {
    const codePoint = character.codePointAt(0) ?? 0;
    const allowed =
      codePoint === 0x09 ||
      codePoint === 0x0a ||
      codePoint === 0x0d ||
      (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
      (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
      (codePoint >= 0x10000 && codePoint <= 0x10ffff);
    result += allowed ? character : '\uFFFD';
  }
  return result;
}

function escapeXml(value: unknown): string {
  return sanitizeXmlText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * OOXML 文本还会把 `_xHHHH_` 当成字符转义；字面量必须写成 `_x005F_xHHHH_`，
 * 否则 Excel 会把名称里的 `_x0041_` 显示成 `A`。
 */
function escapeOoxmlText(value: unknown): string {
  return escapeXml(String(value).replace(/_x([0-9a-fA-F]{4})_/g, '_x005F_x$1_'));
}

function columnName(index: number): string {
  let name = '';
  let value = index;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function cellRef(column: number, row: number): string {
  return `${columnName(column)}${row}`;
}

/** Excel 1900 日期系统序列号；1899-12-30 为原点，兼容 Excel 的 1900 闰年历史行为。 */
export function excelDateSerial(occurredOn: string): number {
  if (typeof occurredOn !== 'string' || !DATE_PATTERN.test(occurredOn)) {
    throw new TypeError(`非法日期：${String(occurredOn)}`);
  }
  const [yearText, monthText, dayText] = occurredOn.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const value = Date.UTC(year, month - 1, day);
  const date = new Date(value);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new TypeError(`非法日期：${occurredOn}`);
  }
  const epoch = Date.UTC(1899, 11, 30);
  return Math.round((value - epoch) / (24 * 60 * 60 * 1000));
}

function assertValidDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new TypeError(`非法${label}：${String(value)}`);
  }
  excelDateSerial(value);
  return value;
}

function assertNumberText(value: unknown, field: string): string {
  const text = String(value ?? '');
  if (!DECIMAL_PATTERN.test(text)) {
    throw new TypeError(`流水 ${field} 不是合法数字：${text}`);
  }
  return text;
}

/**
 * Excel 的数值单元格只有 15 位有效数字。数一数去掉符号、小数点和前导/末尾 0 后的位数，
 * 超过 15 位就不能写成 <v> 数值，只能按文本保留原样。
 */
function significantDigitCount(text: string): number {
  const digits = text.replace(/^[+-]/, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  return digits.length;
}

export function isExcelExactDecimal(value: unknown): boolean {
  return significantDigitCount(assertNumberText(value, 'decimal')) <= 15;
}

const MILLI = 1000n;

/** numeric(18,3) 精确转成千分位整数，供汇总做无浮点误差的十进制加减。 */
function decimalToMilli(value: unknown, field: string): bigint {
  const text = assertNumberText(value, field);
  const negative = text.startsWith('-');
  const [integerPart, fractionPart = ''] = (negative ? text.slice(1) : text).split('.');
  if (fractionPart.length > 3 && /[1-9]/.test(fractionPart.slice(3))) {
    throw new TypeError(`流水 ${field} 超过 3 位小数，无法精确汇总：${text}`);
  }
  const fraction = (fractionPart + '000').slice(0, 3);
  const milli = BigInt(integerPart || '0') * MILLI + BigInt(fraction);
  return negative ? -milli : milli;
}

function milliToText(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const integerPart = absolute / MILLI;
  const fractionPart = String(absolute % MILLI).padStart(3, '0');
  return `${negative ? '-' : ''}${integerPart}.${fractionPart}`;
}

function createStringTable(): StringTable {
  const indexes = new Map<string, number>();
  const values: string[] = [];
  let references = 0;
  return {
    add(value: string): number {
      const text = String(value);
      references += 1;
      let index = indexes.get(text);
      if (index === undefined) {
        index = values.length;
        indexes.set(text, index);
        values.push(text);
      }
      return index;
    },
    toXml(): string {
      const items = values
        .map((value) => `<si><t xml:space="preserve">${escapeOoxmlText(value)}</t></si>`)
        .join('');
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${references}" uniqueCount="${values.length}">${items}</sst>`;
    },
  };
}

function cellString(shared: StringTable, ref: string, style: number, value: unknown): string {
  return `<c r="${ref}" s="${style}" t="s"><v>${shared.add(String(value))}</v></c>`;
}

function cellNumber(ref: string, style: number, value: unknown): string {
  return `<c r="${ref}" s="${style}"><v>${assertNumberText(value, ref)}</v></c>`;
}

function cellBlank(ref: string, style: number): string {
  return `<c r="${ref}" s="${style}"/>`;
}

/** 数值能精确写进 Excel 数值单元格时用数值，否则用文本逐字保留。 */
function cellDecimal(shared: StringTable, ref: string, style: number, value: unknown, field: string): string {
  const text = assertNumberText(value, field);
  return isExcelExactDecimal(text) ? cellNumber(ref, style, text) : cellString(shared, ref, style, text);
}

function cellStaticDecimal(shared: StringTable, ref: string, style: number, milli: bigint): string {
  const text = milliToText(milli);
  return isExcelExactDecimal(text) ? cellNumber(ref, style, text) : cellString(shared, ref, style, text);
}

function rowXml(index: number, cells: string, { height }: { height?: number } = {}): string {
  const heightAttr = height === undefined ? '' : ` ht="${height}" customHeight="1"`;
  return `<row r="${index}"${heightAttr}>${cells}</row>`;
}

function worksheetXml({ sheetData, columns, autoFilter, merges, dimension, freezeRows }: WorksheetOptions): string {
  const dimensionXml = dimension ? `<dimension ref="${dimension}"/>` : '';
  const paneXml =
    freezeRows && freezeRows > 0
      ? `<pane ySplit="${freezeRows}" topLeftCell="A${freezeRows + 1}" activePane="bottomLeft" state="frozen"/>`
      : '';
  const colsXml = columns
    ? `<cols>${columns
        .map(
          (column) =>
            `<col min="${column.min}" max="${column.max}" width="${column.width}" customWidth="1"${column.hidden ? ' hidden="1"' : ''}/>`,
        )
        .join('')}</cols>`
    : '';
  const autoFilterXml = autoFilter ? `<autoFilter ref="${autoFilter}"/>` : '';
  const mergesXml = merges && merges.length > 0
    ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dimensionXml}<sheetViews><sheetView workbookViewId="0">${paneXml}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/>${colsXml}<sheetData>${sheetData}</sheetData>${autoFilterXml}${mergesXml}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
}

/** 按 UTF-16 码元长度逐码点截断，避免拆断代理对且严格不超过 Excel 的 31 码元上限。 */
function truncateUtf16(text: string, maxUnits: number): string {
  let out = '';
  let units = 0;
  for (const ch of text) {
    if (units + ch.length > maxUnits) {
      break;
    }
    out += ch;
    units += ch.length;
  }
  return out.replace(END_TRIM_PATTERN, '') || '职工';
}

/** 清洗并去重 Excel 工作表名：剔除非法/控制字符与首尾空白单引号、限制 31 UTF-16 码元、大小写不敏感去重。 */
export function sanitizeSheetName(rawName: string, usedLowerNames: Set<string>): string {
  let base = sanitizeXmlText(rawName)
    .replace(INVALID_SHEET_CHARS, '_')
    .replace(EDGE_TRIM_PATTERN, '');
  if (base.length === 0) {
    base = '职工';
  }

  let candidate = truncateUtf16(base, MAX_SHEET_NAME_LENGTH);
  if (!usedLowerNames.has(candidate.toLowerCase())) {
    usedLowerNames.add(candidate.toLowerCase());
    return candidate;
  }

  for (let seq = 2; ; seq += 1) {
    const suffix = `(${seq})`;
    const maxPrefix = MAX_SHEET_NAME_LENGTH - suffix.length;
    candidate = `${truncateUtf16(base, maxPrefix)}${suffix}`;
    if (!usedLowerNames.has(candidate.toLowerCase())) {
      usedLowerNames.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

function formatRangeLabel(from: string, to: string): string {
  return from === to ? from : `${from} 至 ${to}`;
}

function groupRowsByWorker(rows: readonly NormalizedRow[]): WorkerGroup[] {
  const byKey = new Map<string, NormalizedRow[]>();
  for (const row of rows) {
    const bucket = byKey.get(row.groupKey);
    if (bucket) {
      bucket.push(row);
    } else {
      byKey.set(row.groupKey, [row]);
    }
  }

  // 先对每组内明细按日期/创建时间升序排序，并以最新记录的姓名作为该职工展示名（不依赖输入顺序）
  const prepared = [...byKey.entries()].map(([groupKey, groupRows]) => {
    const sortedRows = [...groupRows].sort((a, b) => {
      if (a.occurredOn !== b.occurredOn) {
        return a.occurredOn < b.occurredOn ? -1 : 1;
      }
      if (a.createdAt !== b.createdAt) {
        return a.createdAt < b.createdAt ? -1 : 1;
      }
      return a.materialName.localeCompare(b.materialName, 'zh-CN');
    });
    const latest = sortedRows[sortedRows.length - 1]!;
    return {
      groupKey,
      sortedRows,
      isUnassigned: latest.isUnassigned,
      baseName: latest.rawWorkerName,
    };
  });

  // 排序：已登记职工按姓名排序，未登记职工排在最后
  prepared.sort((a, b) => {
    if (a.isUnassigned !== b.isUnassigned) {
      return a.isUnassigned ? 1 : -1;
    }
    const nameCmp = a.baseName.localeCompare(b.baseName, 'zh-CN');
    if (nameCmp !== 0) {
      return nameCmp;
    }
    return a.groupKey.localeCompare(b.groupKey);
  });

  // 保证展示名与工作表名全局唯一（避免同名或与“张三(2)”撞名）
  const usedDisplayLabels = new Set<string>();
  const usedSheetLowerNames = new Set<string>([SUMMARY_SHEET_NAME.toLowerCase()]);

  return prepared.map(({ groupKey, sortedRows, isUnassigned, baseName }) => {
    let displayLabel = baseName;
    if (usedDisplayLabels.has(displayLabel)) {
      for (let seq = 2; ; seq += 1) {
        const candidate = `${baseName}(${seq})`;
        if (!usedDisplayLabels.has(candidate)) {
          displayLabel = candidate;
          break;
        }
      }
    }
    usedDisplayLabels.add(displayLabel);
    const sheetName = sanitizeSheetName(displayLabel, usedSheetLowerNames);

    const specMap = new Map<string, { quantityMilli: bigint; weightMilli: bigint }>();
    let totalQuantityMilli = 0n;
    let totalWeightMilli = 0n;

    for (const row of sortedRows) {
      const qtyMilli = decimalToMilli(row.quantity, 'quantity');
      const weightMilli = decimalToMilli(row.weightKg, 'weightKg');
      totalQuantityMilli += qtyMilli;
      totalWeightMilli += weightMilli;
      const existing = specMap.get(row.materialName);
      if (existing) {
        existing.quantityMilli += qtyMilli;
        existing.weightMilli += weightMilli;
      } else {
        specMap.set(row.materialName, { quantityMilli: qtyMilli, weightMilli });
      }
    }

    const specs: SpecAggregate[] = [...specMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))
      .map(([materialName, totals]) => ({
        materialName,
        quantityMilli: totals.quantityMilli,
        weightMilli: totals.weightMilli,
      }));

    return {
      groupKey,
      displayLabel,
      sheetName,
      isUnassigned,
      rows: sortedRows,
      specs,
      totalQuantityMilli,
      totalWeightMilli,
    };
  });
}

function buildSummarySheet(
  shared: StringTable,
  rangeLabel: string,
  groups: readonly WorkerGroup[],
  totalRows: number,
): string {
  const rowsXml: string[] = [];
  const merges: string[] = ['A1:D1', 'A2:D2'];

  rowsXml.push(
    rowXml(
      1,
      cellString(shared, 'A1', STYLE.title, `职工产量汇总（${rangeLabel}）`) +
        cellBlank('B1', STYLE.title) +
        cellBlank('C1', STYLE.title) +
        cellBlank('D1', STYLE.title),
      { height: 30 },
    ),
  );
  rowsXml.push(
    rowXml(
      2,
      cellString(
        shared,
        'A2',
        STYLE.subtitle,
        `统计时间段：${rangeLabel} · 共 ${groups.length} 名职工 · ${totalRows} 条生产记录`,
      ) +
        cellBlank('B2', STYLE.subtitle) +
        cellBlank('C2', STYLE.subtitle) +
        cellBlank('D2', STYLE.subtitle),
      { height: 22 },
    ),
  );
  rowsXml.push(
    rowXml(
      3,
      SUMMARY_HEADERS.map((header, idx) => cellString(shared, cellRef(idx + 1, 3), STYLE.header, header)).join(''),
      { height: 24 },
    ),
  );

  let rowIndex = 4;
  if (groups.length === 0) {
    merges.push('A4:D4');
    rowsXml.push(
      rowXml(
        4,
        cellString(shared, 'A4', STYLE.emptyNotice, '该时间段内暂无职工生产入库记录') +
          cellBlank('B4', STYLE.emptyNotice) +
          cellBlank('C4', STYLE.emptyNotice) +
          cellBlank('D4', STYLE.emptyNotice),
        { height: 26 },
      ),
    );
  } else {
    let grandQuantityMilli = 0n;
    let grandWeightMilli = 0n;

    for (const group of groups) {
      grandQuantityMilli += group.totalQuantityMilli;
      grandWeightMilli += group.totalWeightMilli;

      for (const spec of group.specs) {
        rowsXml.push(
          rowXml(
            rowIndex,
            [
              cellString(shared, cellRef(1, rowIndex), STYLE.text, group.displayLabel),
              cellString(shared, cellRef(2, rowIndex), STYLE.text, spec.materialName),
              cellStaticDecimal(shared, cellRef(3, rowIndex), STYLE.number, spec.quantityMilli),
              cellStaticDecimal(shared, cellRef(4, rowIndex), STYLE.weight, spec.weightMilli),
            ].join(''),
          ),
        );
        rowIndex += 1;
      }

      // 每位职工小计行
      rowsXml.push(
        rowXml(
          rowIndex,
          [
            cellString(shared, cellRef(1, rowIndex), STYLE.subtotalText, `${group.displayLabel} 小计`),
            cellString(shared, cellRef(2, rowIndex), STYLE.subtotalText, `共 ${group.specs.length} 种规格 / ${group.rows.length} 笔`),
            cellStaticDecimal(shared, cellRef(3, rowIndex), STYLE.subtotalNumber, group.totalQuantityMilli),
            cellStaticDecimal(shared, cellRef(4, rowIndex), STYLE.subtotalWeight, group.totalWeightMilli),
          ].join(''),
          { height: 22 },
        ),
      );
      rowIndex += 1;
    }

    // 全厂总计行
    rowsXml.push(
      rowXml(
        rowIndex,
        [
          cellString(shared, cellRef(1, rowIndex), STYLE.totalText, '总计'),
          cellString(shared, cellRef(2, rowIndex), STYLE.totalText, `共 ${groups.length} 名职工 / ${totalRows} 笔`),
          cellStaticDecimal(shared, cellRef(3, rowIndex), STYLE.totalNumber, grandQuantityMilli),
          cellStaticDecimal(shared, cellRef(4, rowIndex), STYLE.totalWeight, grandWeightMilli),
        ].join(''),
        { height: 24 },
      ),
    );
  }

  const lastRow = groups.length === 0 ? 4 : rowIndex;
  return worksheetXml({
    sheetData: rowsXml.join(''),
    dimension: `A1:D${lastRow}`,
    columns: [
      { min: 1, max: 1, width: 18 },
      { min: 2, max: 2, width: 26 },
      { min: 3, max: 3, width: 16 },
      { min: 4, max: 4, width: 16 },
    ],
    merges,
    freezeRows: 3,
  });
}

function buildWorkerDetailSheet(shared: StringTable, rangeLabel: string, group: WorkerGroup): string {
  const rowsXml: string[] = [];
  const merges: string[] = ['A1:E1', 'A2:E2'];

  rowsXml.push(
    rowXml(
      1,
      cellString(shared, 'A1', STYLE.title, `${group.displayLabel} 产量明细（${rangeLabel}）`) +
        cellBlank('B1', STYLE.title) +
        cellBlank('C1', STYLE.title) +
        cellBlank('D1', STYLE.title) +
        cellBlank('E1', STYLE.title),
      { height: 30 },
    ),
  );
  rowsXml.push(
    rowXml(
      2,
      cellString(
        shared,
        'A2',
        STYLE.subtitle,
        `职工：${group.displayLabel} · 时间段：${rangeLabel} · 共 ${group.rows.length} 条记录`,
      ) +
        cellBlank('B2', STYLE.subtitle) +
        cellBlank('C2', STYLE.subtitle) +
        cellBlank('D2', STYLE.subtitle) +
        cellBlank('E2', STYLE.subtitle),
      { height: 22 },
    ),
  );
  rowsXml.push(
    rowXml(
      3,
      WORKER_DETAIL_HEADERS.map((header, idx) => cellString(shared, cellRef(idx + 1, 3), STYLE.header, header)).join(''),
      { height: 24 },
    ),
  );

  let rowIndex = 4;
  for (const row of group.rows) {
    rowsXml.push(
      rowXml(
        rowIndex,
        [
          cellNumber(cellRef(1, rowIndex), STYLE.date, excelDateSerial(row.occurredOn).toString()),
          cellString(shared, cellRef(2, rowIndex), STYLE.text, group.displayLabel),
          cellString(shared, cellRef(3, rowIndex), STYLE.text, row.materialName),
          cellDecimal(shared, cellRef(4, rowIndex), STYLE.number, row.quantity, 'quantity'),
          cellDecimal(shared, cellRef(5, rowIndex), STYLE.weight, row.weightKg, 'weightKg'),
        ].join(''),
      ),
    );
    rowIndex += 1;
  }

  // 个人合计行
  rowsXml.push(
    rowXml(
      rowIndex,
      [
        cellString(shared, cellRef(1, rowIndex), STYLE.totalText, '合计'),
        cellString(shared, cellRef(2, rowIndex), STYLE.totalText, group.displayLabel),
        cellString(shared, cellRef(3, rowIndex), STYLE.totalText, `共 ${group.rows.length} 条记录`),
        cellStaticDecimal(shared, cellRef(4, rowIndex), STYLE.totalNumber, group.totalQuantityMilli),
        cellStaticDecimal(shared, cellRef(5, rowIndex), STYLE.totalWeight, group.totalWeightMilli),
      ].join(''),
      { height: 24 },
    ),
  );

  return worksheetXml({
    sheetData: rowsXml.join(''),
    dimension: `A1:E${rowIndex}`,
    columns: [
      { min: 1, max: 1, width: 14 },
      { min: 2, max: 2, width: 16 },
      { min: 3, max: 3, width: 24 },
      { min: 4, max: 4, width: 16 },
      { min: 5, max: 5, width: 16 },
    ],
    merges,
    freezeRows: 3,
    autoFilter: `A3:E${rowIndex - 1}`,
  });
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="177" formatCode="yyyy/m/d"/><numFmt numFmtId="178" formatCode="0.000"/></numFmts>
<fonts count="4">
<font><sz val="11"/><color rgb="FF333333"/><name val="微软雅黑"/><charset val="134"/></font>
<font><b/><sz val="15"/><color rgb="FF1F4E79"/><name val="微软雅黑"/><charset val="134"/></font>
<font><b/><sz val="11"/><color rgb="FF1F4E79"/><name val="微软雅黑"/><charset val="134"/></font>
<font><sz val="10"/><color rgb="FF555555"/><name val="微软雅黑"/><charset val="134"/></font>
</fonts>
<fills count="5">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE2EFDA"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFB2B2B2"/></left><right style="thin"><color rgb="FFB2B2B2"/></right><top style="thin"><color rgb="FFB2B2B2"/></top><bottom style="thin"><color rgb="FFB2B2B2"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="15">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="177" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="178" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="178" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="178" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="178" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="178" fontId="2" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="178" fontId="2" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function workbookXml(sheetNames: readonly string[]): string {
  const sheets = sheetNames
    .map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr/>
<sheets>${sheets}</sheets>
<calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>
</workbook>`;
}

function workbookRelsXml(sheetCount: number): string {
  const sheetRels = Array.from(
    { length: sheetCount },
    (_item, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join('');
  const stylesRid = sheetCount + 1;
  const sharedStringsRid = sheetCount + 2;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels}<Relationship Id="rId${stylesRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${sharedStringsRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
}

function contentTypesXml(sheetCount: number): string {
  const sheetOverrides = Array.from(
    { length: sheetCount },
    (_item, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheetOverrides}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
}

function packageRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
}

function coreXml(generatedAt: Date): string {
  const timestamp = generatedAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>factory-cloud-datasnyc</dc:creator><cp:lastModifiedBy>factory-cloud-datasnyc</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${timestamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${timestamp}</dcterms:modified></cp:coreProperties>`;
}

function appXml(sheetNames: readonly string[]): string {
  const titles = sheetNames.map((name) => `<vt:lpstr>${escapeXml(name)}</vt:lpstr>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>factory-cloud-datasnyc</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>工作表</vt:lpstr></vt:variant><vt:variant><vt:i4>${sheetNames.length}</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="${sheetNames.length}" baseType="lpstr">${titles}</vt:vector></TitlesOfParts></Properties>`;
}

// ---------------------------------------------------------------------------
// 最小 ZIP 写入器（deflate 由 fflate 提供），不依赖 Buffer / node:zlib。
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    value = CRC32_TABLE[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

const DOS_DATE = (() => {
  const year = 2026;
  const month = 1;
  const day = 1;
  return ((year - 1980) << 9) | (month << 5) | day;
})();
const DOS_TIME = 0;

const ZIP_VERSION = 20;
/** 通用标志位 bit 11：文件名按 UTF-8 编码，中文 XML 部件名保持可读。 */
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_METHOD_DEFLATE = 8;
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;

interface ZipEntry {
  name: Uint8Array;
  source: Uint8Array;
  compressed: Uint8Array;
  crc: number;
  offset: number;
}

function createZip(files: ReadonlyArray<{ name: string; data: Uint8Array }>): Uint8Array {
  const entries: ZipEntry[] = [];
  let localSize = 0;
  for (const file of files) {
    const name = strToU8(file.name);
    const compressed = deflateSync(file.data);
    entries.push({ name, source: file.data, compressed, crc: crc32(file.data), offset: localSize });
    localSize += LOCAL_HEADER_SIZE + name.length + compressed.length;
  }
  const centralSize = entries.reduce((total, entry) => total + CENTRAL_HEADER_SIZE + entry.name.length, 0);
  const buffer = new Uint8Array(localSize + centralSize + END_RECORD_SIZE);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  let offset = 0;
  for (const entry of entries) {
    const compressedSize = entry.compressed.length;
    const header = offset;
    view.setUint32(header, 0x04034b50, true);
    view.setUint16(header + 4, ZIP_VERSION, true);
    view.setUint16(header + 6, ZIP_FLAG_UTF8, true);
    view.setUint16(header + 8, ZIP_METHOD_DEFLATE, true);
    view.setUint16(header + 10, DOS_TIME, true);
    view.setUint16(header + 12, DOS_DATE, true);
    view.setUint32(header + 14, entry.crc, true);
    view.setUint32(header + 18, compressedSize, true);
    view.setUint32(header + 22, entry.source.length, true);
    view.setUint16(header + 26, entry.name.length, true);
    view.setUint16(header + 28, 0, true);
    offset += LOCAL_HEADER_SIZE;
    buffer.set(entry.name, offset);
    offset += entry.name.length;
    buffer.set(entry.compressed, offset);
    offset += compressedSize;
  }

  const centralStart = offset;
  for (const entry of entries) {
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, ZIP_VERSION, true);
    view.setUint16(offset + 6, ZIP_VERSION, true);
    view.setUint16(offset + 8, ZIP_FLAG_UTF8, true);
    view.setUint16(offset + 10, ZIP_METHOD_DEFLATE, true);
    view.setUint16(offset + 12, DOS_TIME, true);
    view.setUint16(offset + 14, DOS_DATE, true);
    view.setUint32(offset + 16, entry.crc, true);
    view.setUint32(offset + 20, entry.compressed.length, true);
    view.setUint32(offset + 24, entry.source.length, true);
    view.setUint16(offset + 28, entry.name.length, true);
    view.setUint16(offset + 30, 0, true);
    view.setUint16(offset + 32, 0, true);
    view.setUint16(offset + 34, 0, true);
    view.setUint16(offset + 36, 0, true);
    view.setUint32(offset + 38, 0, true);
    view.setUint32(offset + 42, entry.offset, true);
    offset += CENTRAL_HEADER_SIZE;
    buffer.set(entry.name, offset);
    offset += entry.name.length;
  }

  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, entries.length, true);
  view.setUint16(offset + 10, entries.length, true);
  view.setUint32(offset + 12, offset - centralStart, true);
  view.setUint32(offset + 16, centralStart, true);
  view.setUint16(offset + 20, 0, true);
  return buffer;
}

export interface MovementWorkbookInput {
  from: string;
  to: string;
  rows: readonly MovementWorkbookRow[];
  generatedAt?: Date;
}

export interface MovementWorkbook {
  /** 完整 XLSX 字节 */
  bytes: Uint8Array;
  /** 明细数据行数 */
  rowCount: number;
  /** 职工数量（明细工作表数量） */
  workerCount: number;
  /** 全部工作表名称（第 0 项固定为「产量汇总」） */
  sheetNames: string[];
}

/** 生成按时间段统计职工产量的工作簿；日期非法或行数据不合契约时抛 TypeError。 */
export function buildMovementsWorkbook({
  from,
  to,
  rows,
  generatedAt = new Date(),
}: MovementWorkbookInput): MovementWorkbook {
  const validFrom = assertValidDate(from, '开始日期');
  const validTo = assertValidDate(to, '结束日期');
  if (validFrom > validTo) {
    throw new TypeError(`开始日期 ${validFrom} 不能晚于结束日期 ${validTo}`);
  }

  const normalizedRows: NormalizedRow[] = rows.map((row) => {
    const occurredOn = assertValidDate(row.occurredOn, '业务日期');
    const trimmedName = typeof row.workerName === 'string' ? row.workerName.trim() : '';
    const trimmedId = typeof row.workerId === 'string' ? row.workerId.trim() : '';
    const isUnassigned = trimmedName.length === 0 && trimmedId.length === 0;
    const rawWorkerName = trimmedName.length > 0 ? trimmedName : UNASSIGNED_WORKER_LABEL;
    const groupKey = isUnassigned
      ? '__unassigned__'
      : trimmedId.length > 0
        ? `id:${trimmedId}`
        : `name:${rawWorkerName}`;
    return {
      occurredOn,
      groupKey,
      rawWorkerName,
      isUnassigned,
      materialName: String(row.materialName ?? ''),
      quantity: assertNumberText(row.quantity, 'quantity'),
      weightKg: assertNumberText(row.weightKg, 'weightKg'),
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    };
  });

  const groups = groupRowsByWorker(normalizedRows);
  const rangeLabel = formatRangeLabel(validFrom, validTo);
  const shared = createStringTable();

  const sheetNames: string[] = [SUMMARY_SHEET_NAME, ...groups.map((group) => group.sheetName)];
  const sheets: string[] = [
    buildSummarySheet(shared, rangeLabel, groups, normalizedRows.length),
    ...groups.map((group) => buildWorkerDetailSheet(shared, rangeLabel, group)),
  ];

  const files = [
    { name: '[Content_Types].xml', data: strToU8(contentTypesXml(sheets.length)) },
    { name: '_rels/.rels', data: strToU8(packageRelsXml()) },
    { name: 'docProps/core.xml', data: strToU8(coreXml(generatedAt)) },
    { name: 'docProps/app.xml', data: strToU8(appXml(sheetNames)) },
    { name: 'xl/workbook.xml', data: strToU8(workbookXml(sheetNames)) },
    { name: 'xl/_rels/workbook.xml.rels', data: strToU8(workbookRelsXml(sheets.length)) },
    { name: 'xl/styles.xml', data: strToU8(stylesXml()) },
    { name: 'xl/sharedStrings.xml', data: strToU8(shared.toXml()) },
    ...sheets.map((data, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: strToU8(data) })),
  ];
  return {
    bytes: createZip(files),
    rowCount: normalizedRows.length,
    workerCount: groups.length,
    sheetNames,
  };
}
