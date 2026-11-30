import assert from 'node:assert/strict';
import test from 'node:test';

import { unzipSync } from 'fflate';

import type { MovementWorkbookRow } from '../src/movement-workbook.js';
import {
  DETAIL_HEADERS,
  SHEET_NAMES,
  buildMovementsWorkbook,
  excelDateSerial,
} from '../src/movement-workbook.js';

const DAY = '2026-11-30';
const PREVIOUS_DAY = '2026-11-29';
const PRECISE = '123456789012345.678';

interface ParsedCell {
  type?: string;
  value?: string;
  formula?: string;
}

type Range = Array<number | string | undefined>;

function decodeXml(value: unknown): string {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseSharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map((match) => decodeXml(match[1]));
}

function parseCells(sheetXml: string, sharedStrings: string[]): Map<string, ParsedCell> {
  const cells = new Map<string, ParsedCell>();
  for (const match of sheetXml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = match[1];
    if (ref === undefined) {
      continue;
    }
    const attrs = match[2] ?? '';
    const inner = match[3] ?? '';
    const type = /t="([^"]+)"/.exec(attrs)?.[1];
    const formula = /<f>([\s\S]*?)<\/f>/.exec(inner)?.[1];
    const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
    cells.set(ref, {
      type,
      value: raw === undefined ? undefined : type === 's' ? sharedStrings[Number(raw)] : raw,
      formula: formula === undefined ? undefined : decodeXml(formula),
    });
  }
  return cells;
}

function readSheet(files: Record<string, Uint8Array>, sharedStrings: string[], index: number): Map<string, ParsedCell> {
  return parseCells(readText(files, `xl/worksheets/sheet${index}.xml`), sharedStrings);
}

function readText(files: Record<string, Uint8Array>, name: string): string {
  const bytes = files[name];
  if (bytes === undefined) {
    throw new Error(`缺少工作簿部件：${name}`);
  }
  return Buffer.from(bytes).toString('utf8');
}

function milliFromText(value: string): bigint {
  const negative = value.startsWith('-');
  const [integer, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const milli = BigInt(integer || '0') * 1000n + BigInt((fraction + '000').slice(0, 3));
  return negative ? -milli : milli;
}

function textFromMilli(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? '-' : ''}${absolute / 1000n}.${String(absolute % 1000n).padStart(3, '0')}`;
}

function expectedTotals(rows: MovementWorkbookRow[], predicate: (row: MovementWorkbookRow) => boolean) {
  let inQty = 0n;
  let outQty = 0n;
  for (const row of rows) {
    if (!predicate(row)) {
      continue;
    }
    const quantity = milliFromText(row.quantity);
    if (row.direction === 'in') {
      inQty += quantity;
    } else {
      outQty += quantity;
    }
  }
  return {
    inText: textFromMilli(inQty),
    outText: textFromMilli(outQty),
    balanceText: textFromMilli(inQty - outQty),
  };
}

/** 测试内最小公式求值器：只覆盖本工作簿查询页用到的函数，用于执行生成的公式文本。 */
function formulaToJs(formula: string): string {
  let result = '';
  let index = 0;
  while (index < formula.length) {
    if (formula[index] === '"') {
      let end = index + 1;
      while (end < formula.length) {
        if (formula[end] === '"') {
          if (formula[end + 1] === '"') {
            end += 2;
            continue;
          }
          break;
        }
        end += 1;
      }
      result += formula.slice(index, end + 1);
      index = end + 1;
    } else {
      let end = index;
      while (end < formula.length && formula[end] !== '"') {
        end += 1;
      }
      result += formula
        .slice(index, end)
        .replace(/明细表!\$?([A-Z]{1,2})\$?\d+:\$?([A-Z]{1,2})\$?\d+/g, (_match, left, right) => {
          assert.equal(left, right, '公式范围必须同列');
          return `RANGE("${left}")`;
        })
        .replace(/\$?([A-Z]{1,2})\$?(\d+)/g, (_match, column, row) => `cells.${column}${row}`)
        .replace(/<>/g, '!=')
        .replace(/(?<![<>!])=(?!=)/g, '==')
        .replace(/&/g, '+');
      index = end;
    }
  }
  return result;
}

function SUM(range: Range): number {
  let total = 0;
  for (const value of range) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value;
    }
  }
  return total;
}

function criteriaMatches(value: unknown, criterion: unknown): boolean {
  if (typeof criterion === 'number') {
    return value === criterion;
  }
  const text = String(criterion);
  if (text.startsWith('=')) {
    return value === text.slice(1).replace(/~([*?~])/g, '$1');
  }
  return value === text;
}

function SUMIFS(sumRange: Range, ...criteria: unknown[]): number {
  let total = 0;
  for (let index = 0; index < sumRange.length; index += 1) {
    let matched = true;
    for (let pair = 0; pair < criteria.length; pair += 2) {
      const values = criteria[pair] as Range;
      if (!criteriaMatches(values[index], criteria[pair + 1])) {
        matched = false;
        break;
      }
    }
    const value = sumRange[index];
    if (matched && typeof value === 'number' && Number.isFinite(value)) {
      total += value;
    }
  }
  return total;
}

function SUBSTITUTE(text: unknown, search: unknown, replacement: unknown): string {
  return String(text).split(String(search)).join(String(replacement));
}

function MOD(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function INT(value: number): number {
  return Math.floor(value);
}

function TEXT(value: unknown, format: unknown): string {
  const number = Math.trunc(Number(value));
  const sign = number < 0 ? '-' : '';
  return sign + String(Math.abs(number)).padStart(String(format).length, '0');
}

const IF = (condition: boolean, whenTrue: unknown, whenFalse: unknown): unknown => (condition ? whenTrue : whenFalse);
const OR = (...values: unknown[]): boolean => values.some(Boolean);
const AND = (...values: unknown[]): boolean => values.every(Boolean);

function evaluateFormula(formula: string, cells: Record<string, unknown>, range: (column: string) => Range) {
  const body = formulaToJs(formula);
  const run = new Function(
    'cells',
    'RANGE',
    'SUM',
    'SUMIFS',
    'SUBSTITUTE',
    'MOD',
    'INT',
    'TEXT',
    'IF',
    'OR',
    'AND',
    `return (${body});`,
  );
  return run(cells, range, SUM, SUMIFS, SUBSTITUTE, MOD, INT, TEXT, IF, OR, AND) as unknown;
}

function buildCellResolver(
  formulas: Map<string, string>,
  constants: Record<string, unknown>,
  range: (column: string) => Range,
): Record<string, unknown> {
  const cache = new Map<string, unknown>();
  let resolver: Record<string, unknown>;
  resolver = new Proxy<Record<string, unknown>>(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string') {
          return undefined;
        }
        if (Object.prototype.hasOwnProperty.call(constants, key)) {
          return constants[key];
        }
        if (cache.has(key)) {
          return cache.get(key);
        }
        const formula = formulas.get(key);
        if (formula === undefined) {
          throw new Error(`公式引用了未定义单元格：${key}`);
        }
        const value = evaluateFormula(formula, resolver, range);
        cache.set(key, value);
        return value;
      },
    },
  );
  return resolver;
}

function detailRanges(detailCells: Map<string, ParsedCell>, lastRow: number): (column: string) => Range {
  const columns = new Map<string, Range>();
  const length = Math.max(0, lastRow - 1);
  for (const [ref, cell] of detailCells) {
    const match = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!match) {
      continue;
    }
    const row = Number(match[2]);
    if (row < 2 || row > lastRow || cell.value === undefined) {
      continue;
    }
    const column = match[1];
    if (column === undefined) {
      continue;
    }
    if (!columns.has(column)) {
      columns.set(column, new Array<number | string | undefined>(length));
    }
    const values = columns.get(column);
    if (values !== undefined) {
      values[row - 2] = cell.type === 's' ? cell.value : Number(cell.value);
    }
  }
  return (column: string) => columns.get(column) ?? new Array<number | string | undefined>(length);
}

function build(rows: MovementWorkbookRow[]) {
  const { bytes } = buildMovementsWorkbook({ occurredOn: DAY, rows });
  const files = unzipSync(bytes);
  const sharedStrings = parseSharedStrings(readText(files, 'xl/sharedStrings.xml'));
  return {
    files,
    sharedStrings,
    detailXml: readText(files, 'xl/worksheets/sheet5.xml'),
    queryXml: readText(files, 'xl/worksheets/sheet4.xml'),
    detailCells: readSheet(files, sharedStrings, 5),
    queryCells: readSheet(files, sharedStrings, 4),
  };
}

test('正常整数数量：查询页保持原有简单公式，不写隐藏辅助列', () => {
  const { detailXml, queryXml, detailCells, queryCells } = build([
    { occurredOn: DAY, materialName: '普通物料', direction: 'in', quantity: '5.000', weightKg: '2.500' },
    { occurredOn: DAY, materialName: '普通物料', direction: 'out', quantity: '2.000', weightKg: '1.000' },
  ]);

  assert.equal(detailCells.has('J3'), false);
  assert.equal(detailCells.has('M4'), false);
  assert.equal(detailXml.includes('hidden="1"'), false);
  assert.equal(queryXml.includes('hidden="1"'), false);
  assert.equal(queryCells.has('H10'), false);
  assert.match(queryCells.get('C6')?.formula ?? '', /SUMIFS\(明细表!E\$2:E\$999995/);
  assert.match(queryCells.get('C7')?.formula ?? '', /SUMIFS\(明细表!F\$2:F\$999995/);
  assert.equal(queryCells.get('C8')?.formula, 'C6-C7');
});

test('高精度数量：查询 C6:C8 仍是动态公式，明细/查询写隐藏分段辅助列', () => {
  const { detailXml, queryXml, detailCells, queryCells } = build([
    { occurredOn: DAY, materialName: '超高精度', direction: 'in', quantity: PRECISE, weightKg: '1.000' },
    { occurredOn: DAY, materialName: '超高精度', direction: 'out', quantity: '0.001', weightKg: '0.001' },
  ]);

  assert.equal(detailCells.get('J3')?.value, '12345678');
  assert.equal(detailCells.get('K3')?.value, '9012345');
  assert.equal(detailCells.get('L3')?.value, '678');
  assert.equal(detailCells.get('M3'), undefined);
  assert.equal(detailCells.get('M4')?.value, '0');
  assert.equal(detailCells.get('N4')?.value, '0');
  assert.equal(detailCells.get('O4')?.value, '1');
  assert.match(detailXml, /<col min="10" max="15"[^>]*hidden="1"\/>/);
  assert.match(queryXml, /<col min="8" max="9"[^>]*hidden="1"\/>/);
  assert.equal(queryCells.get('C6')?.formula?.includes('TEXT'), true);
  assert.equal(queryCells.get('C7')?.formula?.includes('TEXT'), true);
  assert.equal(queryCells.get('C8')?.formula?.includes('TEXT'), true);
  assert.equal(queryCells.get('C6')?.value, undefined);
  assert.equal(queryCells.get('C7')?.value, undefined);
  assert.equal(queryCells.get('C8')?.value, undefined);
  for (let row = 10; row <= 23; row += 1) {
    for (const column of ['H', 'I']) {
      const cell = queryCells.get(`${column}${row}`);
      if (cell !== undefined) {
        assert.ok(cell.formula, `${column}${row} 应是隐藏中间公式`);
        assert.equal(cell.value, undefined, `${column}${row} 不应带静态缓存值`);
      }
    }
  }
  assert.ok(queryCells.get('F1')?.value?.includes('隐藏分段公式'));
});

test('工作簿结构：10 页、明细 9 列表头与前 3 列留空、汇总高精度静态值', () => {
  const rows: MovementWorkbookRow[] = [
    { occurredOn: DAY, materialName: '普通物料', direction: 'in', quantity: '5.000', weightKg: '2.500' },
    { occurredOn: DAY, materialName: '超高精度', direction: 'in', quantity: PRECISE, weightKg: '1.000' },
    { occurredOn: DAY, materialName: '超高精度', direction: 'out', quantity: '0.001', weightKg: '0.001' },
  ];
  const { files, sharedStrings, detailCells, queryCells } = build(rows);

  const workbookXml = readText(files, 'xl/workbook.xml');
  assert.deepEqual(
    [...workbookXml.matchAll(/<sheet name="([^"]+)"/g)].map((match) => decodeXml(match[1])),
    [...SHEET_NAMES],
  );
  assert.match(workbookXml, /fullCalcOnLoad="1"/);

  assert.deepEqual(
    DETAIL_HEADERS.map((_header, index) => detailCells.get(`${String.fromCharCode(65 + index)}2`)?.value),
    [...DETAIL_HEADERS],
  );
  assert.equal(detailCells.has('J2'), false, '明细表只有 9 列');
  for (const ref of ['B3', 'D3', 'G3']) {
    const cell = detailCells.get(ref);
    assert.ok(cell, `${ref} 应保留空单元格样式`);
    assert.equal(cell.value, undefined);
    assert.equal(cell.formula, undefined);
  }
  assert.equal(Number(detailCells.get('A3')?.value), excelDateSerial(DAY), '日期写成 Excel 数值');
  for (const rowIndex of [3, 4, 5]) {
    for (const column of ['P', 'Q', 'R', 'S', 'T']) {
      assert.equal(detailCells.has(`${column}${rowIndex}`), false, `不应写入 ${column} 列`);
    }
  }

  const summaryCells = readSheet(files, sharedStrings, 3);
  assert.equal(summaryCells.get('A3')?.value, '普通物料');
  assert.match(summaryCells.get('B3')?.formula ?? '', /SUMIFS\(明细表!E\$2:E\$999995/);
  assert.equal(summaryCells.get('A4')?.value, '超高精度');
  assert.equal(summaryCells.get('B4')?.value, PRECISE, '高精度入库按十进制精确静态写入');
  assert.equal(summaryCells.get('C4')?.value, '0.001');
  assert.equal(summaryCells.get('D4')?.value, '123456789012345.677', '库存为精确差');
  assert.equal(summaryCells.get('B4')?.formula, undefined);
  assert.ok(summaryCells.get('I1')?.value?.includes('按文本原样保留'));

  assert.ok(queryCells.get('D3'), '查询页保留商品名称下拉单元格');
});

test('查询公式求值：空/日期/物料条件、正负结存、进位借位与精确文本', () => {
  const rows: MovementWorkbookRow[] = [
    { occurredOn: DAY, materialName: '普通物料', direction: 'in', quantity: '5.000', weightKg: '1.000' },
    { occurredOn: DAY, materialName: '普通物料', direction: 'out', quantity: '2.000', weightKg: '1.000' },
    { occurredOn: DAY, materialName: '超高精度', direction: 'in', quantity: PRECISE, weightKg: '1.000' },
    { occurredOn: DAY, materialName: '超高精度', direction: 'out', quantity: '0.001', weightKg: '0.001' },
    { occurredOn: PREVIOUS_DAY, materialName: '超高精度', direction: 'in', quantity: '2.000', weightKg: '1.000' },
    { occurredOn: DAY, materialName: '负结存', direction: 'in', quantity: '2.000', weightKg: '1.000' },
    { occurredOn: DAY, materialName: '负结存', direction: 'out', quantity: '3.000', weightKg: '1.000' },
    { occurredOn: DAY, materialName: '进位物料', direction: 'in', quantity: '9999999.999', weightKg: '1.000' },
    { occurredOn: DAY, materialName: '进位物料', direction: 'in', quantity: '0.001', weightKg: '1.000' },
    { occurredOn: DAY, materialName: 'A*B?C~D', direction: 'in', quantity: '1.000', weightKg: '1.000' },
  ];
  const { detailCells, queryCells } = build(rows);
  const lastRow = rows.length + 2;
  const range = detailRanges(detailCells, lastRow);
  const formulas = new Map<string, string>();
  for (const [ref, cell] of queryCells) {
    if (cell.formula !== undefined) {
      formulas.set(ref, cell.formula);
    }
  }

  const scenarios = [
    { name: '空条件', date: '', material: '', predicate: () => true },
    {
      name: '仅日期',
      date: excelDateSerial(DAY),
      material: '',
      predicate: (row: MovementWorkbookRow) => row.occurredOn === DAY,
    },
    {
      name: '仅物料',
      date: '',
      material: '超高精度',
      predicate: (row: MovementWorkbookRow) => row.materialName === '超高精度',
    },
    {
      name: '日期+物料',
      date: excelDateSerial(DAY),
      material: '超高精度',
      predicate: (row: MovementWorkbookRow) => row.occurredOn === DAY && row.materialName === '超高精度',
    },
    {
      name: '负结存',
      date: '',
      material: '负结存',
      predicate: (row: MovementWorkbookRow) => row.materialName === '负结存',
    },
    {
      name: '进位',
      date: '',
      material: '进位物料',
      predicate: (row: MovementWorkbookRow) => row.materialName === '进位物料',
    },
    {
      name: '通配符字面物料',
      date: '',
      material: 'A*B?C~D',
      predicate: (row: MovementWorkbookRow) => row.materialName === 'A*B?C~D',
    },
  ];

  for (const scenario of scenarios) {
    const cells = buildCellResolver(formulas, { B3: scenario.date, D3: scenario.material }, range);
    const expected = expectedTotals(rows, scenario.predicate);
    assert.equal(cells.C6, expected.inText, `${scenario.name} 入库`);
    assert.equal(cells.C7, expected.outText, `${scenario.name} 出库`);
    assert.equal(cells.C8, expected.balanceText, `${scenario.name} 库存`);
  }
});
