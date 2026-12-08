/**
 * 按时间段生成「简易出入库表」同构 XLSX 工作簿（由云函数 lib/movement-workbook.js 移植）。
 *
 * 不依赖 Node 运行时：XML 用纯 JS 拼装，ZIP 用 fflate 的同步 deflate，
 * Electron 渲染进程、Expo / Hermes 与 Node 测试共用同一份实现。
 * 工作簿复刻原表的 10 个工作表名称、明细表标题/9 列表头、汇总与查询公式、商品名称下拉，
 * 但不含历史流水、工人/创建人/去向、图片、外部链接和私有文档属性。
 * 明细表只写 A/C/E/F/H/I 六列，B/D/G 留空。
 *
 * 与「职工产量统计」工作簿（movement-workbook.ts）的区别：本工作簿不按职工统计，
 * 只导出选定时间段内的全部入库与出库明细，明细表 A 列写入每条流水自身的业务日期。
 */

import { deflateSync, strToU8 } from 'fflate';

import type { Direction } from './dto.js';

export const DETAIL_HEADERS: readonly string[] = [
  '日期',
  '编号',
  '商品名称',
  '单价',
  '入库',
  '出库',
  '备注',
  '入库重量',
  '出库重量',
];

export const DETAIL_SHEET_NAMES: readonly string[] = [
  '主页',
  '说明',
  '出入库汇总',
  '查询',
  '明细表',
  '商品名称',
  'Sheet1',
  'Sheet2',
  'Sheet3',
  'Sheet4',
];

const SUMMARY_HEADERS: readonly string[] = [
  '',
  '入库件数',
  '出库件数',
  '库存件数',
  '入库重量',
  '出库重量',
  '库存重量',
];

const STYLE = {
  default: 0,
  title: 1,
  header: 2,
  date: 3,
  text: 4,
  number: 5,
  weight: 6,
  inQty: 7,
  outQty: 8,
  inWeight: 9,
  outWeight: 10,
  label: 11,
  labelLeft: 12,
  titlePlain: 13,
  headerPlain: 14,
  dateInput: 15,
  formula: 16,
  note: 17,
} as const;

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 流水明细工作簿的数据行：只保留导出需要的字段，不含工人/创建人等隐私列。 */
export interface MovementDetailWorkbookRow {
  /** 该条流水自身的业务日期（YYYY-MM-DD） */
  occurredOn: string;
  materialName: string;
  direction: Direction;
  quantity: string;
  weightKg: string;
  /** 同一天内按创建时间升序排列 */
  createdAt?: string;
}

interface NormalizedRow extends MovementDetailWorkbookRow {
  occurredOn: string;
  createdAt: string;
}

interface WorksheetOptions {
  sheetData: string;
  dimension?: string;
  columns?: Array<{ min: number; max: number; width: number; hidden?: boolean }>;
  autoFilter?: string;
  merges?: string[];
  validations?: Array<{ sqref: string; formula1: string }>;
}

interface StringTable {
  add(value: string): number;
  toXml(): string;
}

interface MaterialTotals {
  inQty: bigint;
  outQty: bigint;
  inWeight: bigint;
  outWeight: bigint;
  balanceQty: bigint;
  balanceWeight: bigint;
}

// 原表说明页是公开使用说明，逐字保留；图片示例不复制。
const HELP_ROWS: ReadonlyArray<{ ref: string; style: number; value: string }> = [
  { ref: 'A2', style: STYLE.title, value: '使用说明（使用前务必阅读）' },
  { ref: 'B4', style: STYLE.labelLeft, value: '1' },
  { ref: 'C4', style: STYLE.labelLeft, value: '商品名称表' },
  {
    ref: 'D4',
    style: STYLE.note,
    value:
      '请先在这里输入商品名称（注意商品名称前后不要有多余的空格），这样就可以在《明细表》和《查询》下拉菜单中选择商品名称。\n',
  },
  { ref: 'B5', style: STYLE.labelLeft, value: '2' },
  { ref: 'C5', style: STYLE.labelLeft, value: '明细表' },
  { ref: 'D5', style: STYLE.note, value: '出库前应先去《出入库汇总》或《查询》表中查看有多少库存。' },
  { ref: 'B6', style: STYLE.labelLeft, value: '3' },
  { ref: 'C6', style: STYLE.labelLeft, value: '查询表' },
  { ref: 'D6', style: STYLE.note, value: '查询条件默认有3个：' },
  { ref: 'D7', style: STYLE.note, value: '3.1）空白表示查找所有内容；' },
  { ref: 'D8', style: STYLE.note, value: '3.2）输入商品“A”，表示查找商品A的出库入库情况；' },
  {
    ref: 'D9',
    style: STYLE.note,
    value:
      '3.3）输入日期2020/4/1，表示查找2020/4/1这一天的出库入库情况；如果要查找截止到2020/4/1（也就是4/1之前）的库存情况，请用"<2020/4/1"；',
  },
  { ref: 'D10', style: STYLE.note, value: '3.4）三个条件可以叠加使用，例如你可以查找某个商品某天的出库入库情况。' },
  { ref: 'C12', style: STYLE.labelLeft, value: '3.1 查找所有的商品入库出库总数' },
  { ref: 'H12', style: STYLE.labelLeft, value: '3.2 查找商品A的出库入库情况' },
  { ref: 'N12', style: STYLE.labelLeft, value: '3.3 查找2020/4/1这一天所有商品的出库入库情况' },
  { ref: 'T12', style: STYLE.labelLeft, value: '3.4 查找2020/4/1之前所有商品的出库入库情况' },
  { ref: 'B23', style: STYLE.labelLeft, value: '4' },
  { ref: 'C23', style: STYLE.labelLeft, value: '拓展表格' },
  { ref: 'D23', style: STYLE.note, value: '你如果需要添加更多的列来记录/统计/查询信息，请先在《明细表》中添加。' },
  {
    ref: 'D24',
    style: STYLE.note,
    value: '4.1 如果你添加的列在中间，《出入库汇总》、《查询》表中的公式都会自动更新；',
  },
  {
    ref: 'D25',
    style: STYLE.note,
    value:
      '4.2 如果你添加的列在末尾，那么需要自行修改《出入库汇总》、《查询》表中的公式引用范围，当然你也只需要修改第一行出库、入库的引用范围，然后向下拖动即可。',
  },
  { ref: 'D44', style: STYLE.note, value: '默认统计从第2行开始统计到999999行，所以行基本不修改修改。' },
];

/**
 * XML 1.0 只允许 #x9 / #xA / #xD 以及 #x20 以上的合法字符。
 * 数据库里的备注/物料名可能含控制字符或孤立代理项，写入前替换为 U+FFFD，保证 OOXML 可解析。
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
 * 否则 Excel 会把物料名里的 `_x0041_` 显示成 `A`。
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

/** numeric(18,3) 精确转成千分位整数，供汇总/查询做无浮点误差的十进制加减。 */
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

/** 数值能精确写进 Excel 数值单元格时用数值，否则用文本逐字保留。 */
function cellDecimal(shared: StringTable, ref: string, style: number, value: unknown, field: string): string {
  const text = assertNumberText(value, field);
  return isExcelExactDecimal(text) ? cellNumber(ref, style, text) : cellString(shared, ref, style, text);
}

function cellStaticDecimal(shared: StringTable, ref: string, style: number, milli: bigint): string {
  const text = milliToText(milli);
  return isExcelExactDecimal(text) ? cellNumber(ref, style, text) : cellString(shared, ref, style, text);
}

/**
 * 查询页要支持日期/商品筛选下的精确求和。超过 15 位有效数字的数量在明细里只能按文本保存，
 * SUMIFS 会忽略文本，因此把「数量 × 1000」拆成「高位 + 低位 7 位 + 小数 3 位」三个数值段。
 * 业务数量为正数（录入校验 > 0），每段都在 Excel 精确整数范围内，查询公式再逐段进位/借位。
 */
const QUANTITY_SEGMENT_BASE = 10000000n;

function splitQuantitySegments(quantity: string): { high: string; low: string; fraction: string } {
  const milli = decimalToMilli(quantity, 'quantity');
  const fraction = milli % MILLI;
  const integer = milli / MILLI;
  return {
    high: (integer / QUANTITY_SEGMENT_BASE).toString(),
    low: (integer % QUANTITY_SEGMENT_BASE).toString(),
    fraction: fraction.toString(),
  };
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

function cellFormula(ref: string, style: number, formula: string): string {
  return `<c r="${ref}" s="${style}"><f>${escapeXml(formula)}</f></c>`;
}

function cellBlank(ref: string, style: number): string {
  return `<c r="${ref}" s="${style}"/>`;
}

function rowXml(index: number, cells: string, { height }: { height?: number } = {}): string {
  const heightAttr = height === undefined ? '' : ` ht="${height}" customHeight="1"`;
  return `<row r="${index}"${heightAttr}>${cells}</row>`;
}

function worksheetXml({ sheetData, columns, autoFilter, merges, validations, dimension }: WorksheetOptions): string {
  const dimensionXml = dimension ? `<dimension ref="${dimension}"/>` : '';
  const colsXml = columns
    ? `<cols>${columns
        .map(
          (column) =>
            `<col min="${column.min}" max="${column.max}" width="${column.width}" customWidth="1"${column.hidden ? ' hidden="1"' : ''}/>`,
        )
        .join('')}</cols>`
    : '';
  const autoFilterXml = autoFilter ? `<autoFilter ref="${autoFilter}"/>` : '';
  const mergesXml = merges
    ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
    : '';
  const validationXml = validations
    ? `<dataValidations count="${validations.length}">${validations
        .map(
          (validation) =>
            `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="${validation.sqref}"><formula1>${escapeXml(validation.formula1)}</formula1></dataValidation>`,
        )
        .join('')}</dataValidations>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dimensionXml}<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>${colsXml}<sheetData>${sheetData}</sheetData>${autoFilterXml}${mergesXml}${validationXml}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
}

function uniqueMaterialNames(rows: readonly NormalizedRow[]): string[] {
  return [...new Set(rows.map((row) => String(row.materialName)))].sort();
}

function buildDetailSheet(
  shared: StringTable,
  rows: readonly NormalizedRow[],
  names: readonly string[],
  hasInexactQuantity: boolean,
): string {
  const lastRow = Math.max(2, rows.length + 2);
  const cells: string[] = [];
  const titleCells = cellString(shared, 'A1', STYLE.title, '出入库明细');
  cells.push(rowXml(1, titleCells, { height: 33 }));
  const headerCells = DETAIL_HEADERS.map((header, index) =>
    cellString(shared, cellRef(index + 1, 2), STYLE.header, header),
  ).join('');
  cells.push(rowXml(2, headerCells));
  rows.forEach((row, index) => {
    const rowIndex = index + 3;
    const isIn = row.direction === 'in';
    const quantity = assertNumberText(row.quantity, 'quantity');
    const weight = assertNumberText(row.weightKg, 'weightKg');
    const rowCells = [
      cellNumber(cellRef(1, rowIndex), STYLE.date, excelDateSerial(row.occurredOn).toString()),
      cellBlank(cellRef(2, rowIndex), STYLE.text),
      cellString(shared, cellRef(3, rowIndex), STYLE.text, row.materialName),
      cellBlank(cellRef(4, rowIndex), STYLE.text),
      isIn
        ? cellDecimal(shared, cellRef(5, rowIndex), STYLE.inQty, quantity, 'quantity')
        : cellBlank(cellRef(5, rowIndex), STYLE.inQty),
      isIn
        ? cellBlank(cellRef(6, rowIndex), STYLE.outQty)
        : cellDecimal(shared, cellRef(6, rowIndex), STYLE.outQty, quantity, 'quantity'),
      cellBlank(cellRef(7, rowIndex), STYLE.text),
      isIn
        ? cellDecimal(shared, cellRef(8, rowIndex), STYLE.inWeight, weight, 'weightKg')
        : cellBlank(cellRef(8, rowIndex), STYLE.inWeight),
      isIn
        ? cellBlank(cellRef(9, rowIndex), STYLE.outWeight)
        : cellDecimal(shared, cellRef(9, rowIndex), STYLE.outWeight, weight, 'weightKg'),
    ];
    if (hasInexactQuantity) {
      const segments = splitQuantitySegments(quantity);
      if (isIn) {
        rowCells.push(
          cellNumber(cellRef(10, rowIndex), STYLE.number, segments.high),
          cellNumber(cellRef(11, rowIndex), STYLE.number, segments.low),
          cellNumber(cellRef(12, rowIndex), STYLE.number, segments.fraction),
        );
      } else {
        rowCells.push(
          cellNumber(cellRef(13, rowIndex), STYLE.number, segments.high),
          cellNumber(cellRef(14, rowIndex), STYLE.number, segments.low),
          cellNumber(cellRef(15, rowIndex), STYLE.number, segments.fraction),
        );
      }
    }
    cells.push(rowXml(rowIndex, rowCells.join('')));
  });
  const validations =
    names.length === 0
      ? undefined
      : [
          {
            sqref: `C3:C${lastRow}`,
            formula1: `商品名称!$A$2:$A$${names.length + 1}`,
          },
        ];
  return worksheetXml({
    sheetData: cells.join(''),
    dimension: `A1:${hasInexactQuantity ? 'O' : 'I'}${lastRow}`,
    columns: [
      { min: 1, max: 1, width: 12 },
      { min: 2, max: 2, width: 11 },
      { min: 3, max: 3, width: 16 },
      { min: 4, max: 4, width: 10 },
      { min: 5, max: 6, width: 10 },
      { min: 7, max: 7, width: 14 },
      { min: 8, max: 9, width: 12 },
      ...(hasInexactQuantity ? [{ min: 10, max: 15, width: 8, hidden: true }] : []),
    ],
    autoFilter: `A2:I${lastRow}`,
    validations,
  });
}

/**
 * SUMIFS 的条件会把 * ? ~ 当通配符，也会把开头的 = < > 当比较运算符。
 * 这里把物料名转成「强制等值 + 字面转义」的条件串，避免把名字当模式匹配。
 */
function literalMatchCriteria(cellReference: string): string {
  return `"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${cellReference},"~","~~"),"*","~*"),"?","~?")`;
}

function materialTotals(rows: readonly NormalizedRow[], name: string | null): MaterialTotals {
  let inQty = 0n;
  let outQty = 0n;
  let inWeight = 0n;
  let outWeight = 0n;
  for (const row of rows) {
    if (name !== null && String(row.materialName) !== name) {
      continue;
    }
    const quantity = decimalToMilli(row.quantity, 'quantity');
    const weight = decimalToMilli(row.weightKg, 'weightKg');
    if (row.direction === 'in') {
      inQty += quantity;
      inWeight += weight;
    } else {
      outQty += quantity;
      outWeight += weight;
    }
  }
  return {
    inQty,
    outQty,
    inWeight,
    outWeight,
    balanceQty: inQty - outQty,
    balanceWeight: inWeight - outWeight,
  };
}

function buildSummarySheet(shared: StringTable, names: readonly string[], rows: readonly NormalizedRow[]): string {
  const quantityPrecisionNames = new Set(
    rows.filter((row) => !isExcelExactDecimal(String(row.quantity ?? ''))).map((row) => String(row.materialName)),
  );
  const weightPrecisionNames = new Set(
    rows.filter((row) => !isExcelExactDecimal(String(row.weightKg ?? ''))).map((row) => String(row.materialName)),
  );
  const hasPrecision = quantityPrecisionNames.size > 0 || weightPrecisionNames.size > 0;
  const titleCells = [cellString(shared, 'A1', STYLE.title, '出入库汇总')];
  if (hasPrecision) {
    titleCells.push(
      cellString(
        shared,
        'I1',
        STYLE.note,
        '含超过 15 位有效数字的数值已按文本原样保留；对应汇总由导出服务按十进制精确计算。',
      ),
    );
  }
  const cells = [rowXml(1, titleCells.join(''), { height: 33 })];
  const headerCells = SUMMARY_HEADERS.map((header, index) => {
    const ref = cellRef(index + 1, 2);
    return header === '' ? cellBlank(ref, STYLE.header) : cellString(shared, ref, STYLE.header, header);
  }).join('');
  cells.push(rowXml(2, headerCells));
  names.forEach((name, index) => {
    const rowIndex = index + 3;
    const quantityStatic = quantityPrecisionNames.has(name);
    const weightStatic = weightPrecisionNames.has(name);
    let totals: MaterialTotals | null = null;
    const getTotals = (): MaterialTotals => (totals ??= materialTotals(rows, name));
    const criteria = literalMatchCriteria(`$A${rowIndex}`);
    const quantityCells = quantityStatic
      ? [
          cellStaticDecimal(shared, cellRef(2, rowIndex), STYLE.formula, getTotals().inQty),
          cellStaticDecimal(shared, cellRef(3, rowIndex), STYLE.formula, getTotals().outQty),
          cellStaticDecimal(shared, cellRef(4, rowIndex), STYLE.formula, getTotals().balanceQty),
        ]
      : [
          cellFormula(
            cellRef(2, rowIndex),
            STYLE.formula,
            `SUMIFS(明细表!E$2:E$999995,明细表!$C$2:$C$999995,${criteria})`,
          ),
          cellFormula(
            cellRef(3, rowIndex),
            STYLE.formula,
            `SUMIFS(明细表!F$2:F$999995,明细表!$C$2:$C$999995,${criteria})`,
          ),
          cellFormula(cellRef(4, rowIndex), STYLE.formula, `B${rowIndex}-C${rowIndex}`),
        ];
    const weightCells = weightStatic
      ? [
          cellStaticDecimal(shared, cellRef(5, rowIndex), STYLE.formula, getTotals().inWeight),
          cellStaticDecimal(shared, cellRef(6, rowIndex), STYLE.formula, getTotals().outWeight),
          cellStaticDecimal(shared, cellRef(7, rowIndex), STYLE.formula, getTotals().balanceWeight),
        ]
      : [
          cellFormula(
            cellRef(5, rowIndex),
            STYLE.formula,
            `SUMIFS(明细表!H$2:H$999995,明细表!$C$2:$C$999995,${criteria})`,
          ),
          cellFormula(
            cellRef(6, rowIndex),
            STYLE.formula,
            `SUMIFS(明细表!I$2:I$999995,明细表!$C$2:$C$999995,${criteria})`,
          ),
          cellFormula(cellRef(7, rowIndex), STYLE.formula, `E${rowIndex}-F${rowIndex}`),
        ];
    const rowCells = [
      cellString(shared, cellRef(1, rowIndex), STYLE.text, name),
      ...quantityCells,
      ...weightCells,
    ].join('');
    cells.push(rowXml(rowIndex, rowCells));
  });
  return worksheetXml({
    sheetData: cells.join(''),
    dimension: `A1:${hasPrecision ? 'I' : 'G'}${Math.max(2, names.length + 2)}`,
    columns: [
      { min: 1, max: 1, width: 16 },
      { min: 2, max: 7, width: 12 },
    ],
  });
}

function querySumFormula(range: string): string {
  const criteria = literalMatchCriteria('$D$3');
  return `IF($B$3="",IF($D$3="",SUM(明细表!${range}),SUMIFS(明细表!${range},明细表!$C$2:$C$999995,${criteria})),IF($D$3="",SUMIFS(明细表!${range},明细表!$A$2:$A$999995,$B$3),SUMIFS(明细表!${range},明细表!$A$2:$A$999995,$B$3,明细表!$C$2:$C$999995,${criteria})))`;
}

/** 把「高位 + 低位 7 位 + 小数 3 位」还原成与静态文本一致的十进制字符串。 */
function queryQuantityTextFormula(highRef: string, lowRef: string, fractionRef: string): string {
  return `IF(${highRef}=0,IF(${lowRef}=0,"0",TEXT(${lowRef},"0")),TEXT(${highRef},"0")&TEXT(${lowRef},"0000000"))&"."&TEXT(${fractionRef},"000")`;
}

/**
 * 查询页隐藏的中间公式：先用 SUMIFS 分段求和（保留日期/商品筛选），再逐段进位；
 * 库存用两段逐位比较后做借位减法，正负都按同一套文本规则输出。
 */
function buildQueryHelperRows(): string[] {
  const helper = (ref: string, formula: string): string => cellFormula(ref, STYLE.formula, formula);
  return [
    rowXml(10, helper('H10', querySumFormula('J$2:J$999995')) + helper('I10', querySumFormula('M$2:M$999995'))),
    rowXml(11, helper('H11', querySumFormula('K$2:K$999995')) + helper('I11', querySumFormula('N$2:N$999995'))),
    rowXml(12, helper('H12', querySumFormula('L$2:L$999995')) + helper('I12', querySumFormula('O$2:O$999995'))),
    rowXml(13, helper('H13', 'MOD(H12,1000)') + helper('I13', 'MOD(I12,1000)')),
    rowXml(
      14,
      helper('H14', 'MOD(H11+INT(H12/1000),10000000)') + helper('I14', 'MOD(I11+INT(I12/1000),10000000)'),
    ),
    rowXml(
      15,
      helper('H15', 'H10+INT((H11+INT(H12/1000))/10000000)') +
        helper('I15', 'I10+INT((I11+INT(I12/1000))/10000000)'),
    ),
    rowXml(
      16,
      helper('H16', 'IF(OR(H15>I15,AND(H15=I15,H14>I14),AND(H15=I15,H14=I14,H13>=I13)),1,-1)'),
    ),
    rowXml(17, helper('H17', 'H13-I13') + helper('I17', 'I13-H13')),
    rowXml(18, helper('H18', 'IF(H17<0,H17+1000,H17)') + helper('I18', 'IF(I17<0,I17+1000,I17)')),
    rowXml(19, helper('H19', 'IF(H17<0,1,0)') + helper('I19', 'IF(I17<0,1,0)')),
    rowXml(20, helper('H20', 'H14-I14-H19') + helper('I20', 'I14-H14-I19')),
    rowXml(21, helper('H21', 'IF(H20<0,H20+10000000,H20)') + helper('I21', 'IF(I20<0,I20+10000000,I20)')),
    rowXml(22, helper('H22', 'IF(H20<0,1,0)') + helper('I22', 'IF(I20<0,1,0)')),
    rowXml(23, helper('H23', 'H15-I15-H22') + helper('I23', 'I15-H15-I22')),
  ];
}

/**
 * 查询页的默认日期条件：单日导出时预填该日期；跨多日导出时留空，
 * 让查询页直接汇总整个时间段的全部明细行。
 */
function defaultQueryDateCell(from: string, to: string): string {
  return from === to ? cellNumber('B3', STYLE.dateInput, excelDateSerial(from).toString()) : cellBlank('B3', STYLE.dateInput);
}

function buildQuerySheet(
  shared: StringTable,
  names: readonly string[],
  rows: readonly NormalizedRow[],
  from: string,
  to: string,
): string {
  const hasInexactQuantity = rows.some((row) => !isExcelExactDecimal(String(row.quantity ?? '')));
  const titleCells = [cellString(shared, 'B1', STYLE.title, '查询条件')];
  if (hasInexactQuantity) {
    titleCells.push(
      cellString(
        shared,
        'F1',
        STYLE.note,
        '含超过 15 位有效数字的数量时，查询结果由隐藏分段公式精确汇总，仍支持日期与商品名称筛选。',
      ),
    );
  }
  const resultCells = hasInexactQuantity
    ? [
        rowXml(
          6,
          `${cellString(shared, 'B6', STYLE.label, '入库')}${cellFormula('C6', STYLE.formula, queryQuantityTextFormula('H15', 'H14', 'H13'))}`,
        ),
        rowXml(
          7,
          `${cellString(shared, 'B7', STYLE.label, '出库')}${cellFormula('C7', STYLE.formula, queryQuantityTextFormula('I15', 'I14', 'I13'))}`,
        ),
        rowXml(
          8,
          `${cellString(shared, 'B8', STYLE.label, '库存')}${cellFormula(
            'C8',
            STYLE.formula,
            `IF(H16>=0,${queryQuantityTextFormula('H23', 'H21', 'H18')},"-"&${queryQuantityTextFormula('I23', 'I21', 'I18')})`,
          )}`,
        ),
      ]
    : [
        rowXml(
          6,
          `${cellString(shared, 'B6', STYLE.label, '入库')}${cellFormula('C6', STYLE.formula, querySumFormula('E$2:E$999995'))}`,
        ),
        rowXml(
          7,
          `${cellString(shared, 'B7', STYLE.label, '出库')}${cellFormula('C7', STYLE.formula, querySumFormula('F$2:F$999995'))}`,
        ),
        rowXml(8, `${cellString(shared, 'B8', STYLE.label, '库存')}${cellFormula('C8', STYLE.formula, 'C6-C7')}`),
      ];
  const cells = [
    rowXml(1, titleCells.join(''), { height: 33 }),
    rowXml(
      2,
      [
        cellString(shared, 'B2', STYLE.header, '日期'),
        cellString(shared, 'C2', STYLE.header, '编号'),
        cellString(shared, 'D2', STYLE.header, '商品名称'),
      ].join(''),
    ),
    rowXml(3, [defaultQueryDateCell(from, to), cellBlank('C3', STYLE.text), cellBlank('D3', STYLE.text)].join('')),
    rowXml(4, cellString(shared, 'B4', STYLE.header, '查询结果')),
    ...resultCells,
    ...(hasInexactQuantity ? buildQueryHelperRows() : []),
  ];
  const validations =
    names.length === 0
      ? undefined
      : [
          {
            sqref: 'D3',
            formula1: `商品名称!$A$2:$A$${names.length + 1}`,
          },
        ];
  return worksheetXml({
    sheetData: cells.join(''),
    dimension: `B1:${hasInexactQuantity ? 'I23' : 'D8'}`,
    columns: hasInexactQuantity
      ? [
          { min: 2, max: 4, width: 14 },
          { min: 8, max: 9, width: 12, hidden: true },
        ]
      : [{ min: 2, max: 4, width: 14 }],
    merges: ['B4:C5'],
    validations,
  });
}

function buildNamesSheet(shared: StringTable, names: readonly string[]): string {
  const cells = [rowXml(1, cellString(shared, 'A1', STYLE.header, '商品名称'))];
  names.forEach((name, index) => {
    const rowIndex = index + 2;
    cells.push(rowXml(rowIndex, cellString(shared, cellRef(1, rowIndex), STYLE.text, name)));
  });
  return worksheetXml({
    sheetData: cells.join(''),
    dimension: `A1:A${Math.max(1, names.length + 1)}`,
    columns: [{ min: 1, max: 1, width: 18 }],
  });
}

function buildHelpSheet(shared: StringTable): string {
  const cells: string[] = [];
  const rowsByIndex = new Map<number, string[]>();
  for (const item of HELP_ROWS) {
    const rowIndex = Number(item.ref.replace(/[A-Z]+/g, ''));
    if (!rowsByIndex.has(rowIndex)) {
      rowsByIndex.set(rowIndex, []);
    }
    const style = item.style === STYLE.labelLeft && /^\d+$/.test(item.value) ? STYLE.label : item.style;
    rowsByIndex.get(rowIndex)?.push(cellString(shared, item.ref, style, item.value));
  }
  for (const [rowIndex, rowCells] of [...rowsByIndex.entries()].sort((left, right) => left[0] - right[0])) {
    cells.push(rowXml(rowIndex, rowCells.join('')));
  }
  return worksheetXml({
    sheetData: cells.join(''),
    dimension: 'A1:T44',
    columns: [
      { min: 1, max: 1, width: 3 },
      { min: 2, max: 2, width: 5 },
      { min: 3, max: 3, width: 16 },
      { min: 4, max: 4, width: 90 },
    ],
  });
}

function emptySheet(): string {
  return worksheetXml({ sheetData: '' });
}

function buildSheet1(shared: StringTable): string {
  const cells = [
    rowXml(1, cellString(shared, 'A1', STYLE.titlePlain, '出入库汇总'), { height: 31.5 }),
    rowXml(
      2,
      [
        cellBlank('A2', STYLE.text),
        cellString(shared, 'B2', STYLE.header, '入库件数'),
        cellString(shared, 'C2', STYLE.header, '出库件数'),
        cellString(shared, 'D2', STYLE.header, '库存'),
      ].join(''),
    ),
  ];
  return worksheetXml({
    sheetData: cells.join(''),
    dimension: 'A1:D2',
    columns: [{ min: 1, max: 4, width: 14 }],
  });
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="177" formatCode="yyyy/m/d"/><numFmt numFmtId="178" formatCode="0.000"/></numFmts>
<fonts count="4">
<font><sz val="11"/><color rgb="FF333333"/><name val="微软雅黑"/><charset val="134"/></font>
<font><b/><sz val="18"/><color rgb="FF1F4E79"/><name val="微软雅黑"/><charset val="134"/></font>
<font><b/><sz val="11"/><color rgb="FF1F4E79"/><name val="微软雅黑"/><charset val="134"/></font>
<font><sz val="10"/><color rgb="FF555555"/><name val="微软雅黑"/><charset val="134"/></font>
</fonts>
<fills count="5">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE2EFDA"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFEDEDED"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFB2B2B2"/></left><right style="thin"><color rgb="FFB2B2B2"/></right><top style="thin"><color rgb="FFB2B2B2"/></top><bottom style="thin"><color rgb="FFB2B2B2"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="18">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="177" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="178" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="178" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="178" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="center"/></xf>
<xf numFmtId="177" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="left" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function workbookXml(): string {
  const sheets = DETAIL_SHEET_NAMES.map(
    (name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
  ).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr/>
<sheets>${sheets}</sheets>
<calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>
</workbook>`;
}

function workbookRelsXml(): string {
  const sheetRels = DETAIL_SHEET_NAMES.map(
    (_name, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join('');
  const stylesRid = DETAIL_SHEET_NAMES.length + 1;
  const sharedStringsRid = DETAIL_SHEET_NAMES.length + 2;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels}<Relationship Id="rId${stylesRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${sharedStringsRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
}

function contentTypesXml(): string {
  const sheetOverrides = DETAIL_SHEET_NAMES.map(
    (_name, index) =>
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
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
}

function coreXml(generatedAt: Date): string {
  const timestamp = generatedAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>factory-cloud-datasnyc</dc:creator><cp:lastModifiedBy>factory-cloud-datasnyc</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${timestamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${timestamp}</dcterms:modified></cp:coreProperties>`;
}

function appXml(): string {
  const titles = DETAIL_SHEET_NAMES.map((name) => `<vt:lpstr>${escapeXml(name)}</vt:lpstr>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>factory-cloud-datasnyc</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>工作表</vt:lpstr></vt:variant><vt:variant><vt:i4>${DETAIL_SHEET_NAMES.length}</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="${DETAIL_SHEET_NAMES.length}" baseType="lpstr">${titles}</vt:vector></TitlesOfParts></Properties>`;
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
  // 固定时间戳，保证同一批数据生成的文件字节稳定（与云端导出保持一致）。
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

export interface MovementDetailWorkbookInput {
  /** 导出时间段起始业务日（YYYY-MM-DD，包含） */
  from: string;
  /** 导出时间段结束业务日（YYYY-MM-DD，包含） */
  to: string;
  rows: readonly MovementDetailWorkbookRow[];
  generatedAt?: Date;
}

export interface MovementDetailWorkbook {
  /** 完整 XLSX 字节 */
  bytes: Uint8Array;
  /** 明细数据行数 */
  rowCount: number;
}

/**
 * 生成按时间段导出「流水表（物料进出明细）」的工作簿。
 * 日期非法、起止倒挂、行内日期/方向不合契约时抛 TypeError，不会返回半成品。
 */
export function buildMovementDetailsWorkbook({
  from,
  to,
  rows,
  generatedAt = new Date(),
}: MovementDetailWorkbookInput): MovementDetailWorkbook {
  const validFrom = assertValidDate(from, '开始日期');
  const validTo = assertValidDate(to, '结束日期');
  if (validFrom > validTo) {
    throw new TypeError(`开始日期 ${validFrom} 不能晚于结束日期 ${validTo}`);
  }

  const normalizedRows: NormalizedRow[] = rows.map((row) => {
    const occurredOn = assertValidDate(row.occurredOn, '业务日期');
    if (row.direction !== 'in' && row.direction !== 'out') {
      throw new TypeError(`流水方向不合法：${String(row.direction)}`);
    }
    return {
      occurredOn,
      materialName: String(row.materialName ?? ''),
      direction: row.direction,
      quantity: assertNumberText(row.quantity, 'quantity'),
      weightKg: assertNumberText(row.weightKg, 'weightKg'),
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    };
  });

  // 明细表按业务日期升序；同一天内按创建时间升序。Array#sort 稳定，等值行保持输入顺序。
  normalizedRows.sort((left, right) => {
    if (left.occurredOn !== right.occurredOn) {
      return left.occurredOn < right.occurredOn ? -1 : 1;
    }
    if (left.createdAt !== right.createdAt) {
      return left.createdAt < right.createdAt ? -1 : 1;
    }
    return 0;
  });

  const names = uniqueMaterialNames(normalizedRows);
  const hasInexactQuantity = normalizedRows.some((row) => !isExcelExactDecimal(String(row.quantity ?? '')));
  const shared = createStringTable();
  const sheets = [
    emptySheet(),
    buildHelpSheet(shared),
    buildSummarySheet(shared, names, normalizedRows),
    buildQuerySheet(shared, names, normalizedRows, validFrom, validTo),
    buildDetailSheet(shared, normalizedRows, names, hasInexactQuantity),
    buildNamesSheet(shared, names),
    buildSheet1(shared),
    emptySheet(),
    emptySheet(),
    emptySheet(),
  ];

  const files = [
    { name: '[Content_Types].xml', data: strToU8(contentTypesXml()) },
    { name: '_rels/.rels', data: strToU8(packageRelsXml()) },
    { name: 'docProps/core.xml', data: strToU8(coreXml(generatedAt)) },
    { name: 'docProps/app.xml', data: strToU8(appXml()) },
    { name: 'xl/workbook.xml', data: strToU8(workbookXml()) },
    { name: 'xl/_rels/workbook.xml.rels', data: strToU8(workbookRelsXml()) },
    { name: 'xl/styles.xml', data: strToU8(stylesXml()) },
    { name: 'xl/sharedStrings.xml', data: strToU8(shared.toXml()) },
    ...sheets.map((data, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: strToU8(data) })),
  ];
  return { bytes: createZip(files), rowCount: normalizedRows.length };
}
