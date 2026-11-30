import assert from 'node:assert/strict';
import test from 'node:test';

import { buildMovementsWorkbook, excelDateSerial } from '../lib/movement-workbook.js';
import { unzip } from './helpers/unzip.mjs';

const DAY = '2026-11-30';
const PREVIOUS_DAY = '2026-11-29';
const PRECISE = '123456789012345.678';

function decodeXml(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseSharedStrings(xml) {
  return [...xml.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map((match) => decodeXml(match[1]));
}

function parseCells(sheetXml, sharedStrings) {
  const cells = new Map();
  for (const match of sheetXml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, ref, attrs, inner = ''] = match;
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

function readSheet(files, sharedStrings, index) {
  return parseCells(files.get(`xl/worksheets/sheet${index}.xml`).toString('utf8'), sharedStrings);
}

function milliFromText(value) {
  const negative = value.startsWith('-');
  const [integer, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const milli = BigInt(integer || '0') * 1000n + BigInt((fraction + '000').slice(0, 3));
  return negative ? -milli : milli;
}

function textFromMilli(value) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? '-' : ''}${absolute / 1000n}.${String(absolute % 1000n).padStart(3, '0')}`;
}

function expectedTotals(rows, predicate) {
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
function formulaToJs(formula) {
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

function SUM(range) {
  let total = 0;
  for (const value of range) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value;
    }
  }
  return total;
}

function criteriaMatches(value, criterion) {
  if (typeof criterion === 'number') {
    return value === criterion;
  }
  const text = String(criterion);
  if (text.startsWith('=')) {
    return value === text.slice(1).replace(/~([*?~])/g, '$1');
  }
  return value === text;
}

function SUMIFS(sumRange, ...criteria) {
  let total = 0;
  for (let index = 0; index < sumRange.length; index += 1) {
    let matched = true;
    for (let pair = 0; pair < criteria.length; pair += 2) {
      if (!criteriaMatches(criteria[pair][index], criteria[pair + 1])) {
        matched = false;
        break;
      }
    }
    if (matched && typeof sumRange[index] === 'number' && Number.isFinite(sumRange[index])) {
      total += sumRange[index];
    }
  }
  return total;
}

function SUBSTITUTE(text, search, replacement) {
  return String(text).split(String(search)).join(String(replacement));
}

function MOD(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

function INT(value) {
  return Math.floor(value);
}

function TEXT(value, format) {
  const number = Math.trunc(Number(value));
  const sign = number < 0 ? '-' : '';
  return sign + String(Math.abs(number)).padStart(String(format).length, '0');
}

const IF = (condition, whenTrue, whenFalse) => (condition ? whenTrue : whenFalse);
const OR = (...values) => values.some(Boolean);
const AND = (...values) => values.every(Boolean);

function evaluateFormula(formula, cells, range) {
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
  return run(cells, range, SUM, SUMIFS, SUBSTITUTE, MOD, INT, TEXT, IF, OR, AND);
}

function buildCellResolver(formulas, constants, range) {
  const cache = new Map();
  const cells = new Proxy(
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
        const value = evaluateFormula(formula, cells, range);
        cache.set(key, value);
        return value;
      },
    },
  );
  return cells;
}

function detailRanges(detailCells, lastRow) {
  const columns = new Map();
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
    if (!columns.has(column)) {
      columns.set(column, new Array(length));
    }
    columns.get(column)[row - 2] = cell.type === 's' ? cell.value : Number(cell.value);
  }
  return (column) => columns.get(column) ?? new Array(length);
}

function build(rows) {
  const { buffer } = buildMovementsWorkbook({ occurredOn: DAY, rows });
  const files = unzip(buffer);
  const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml').toString('utf8'));
  return {
    files,
    sharedStrings,
    detailXml: files.get('xl/worksheets/sheet5.xml').toString('utf8'),
    queryXml: files.get('xl/worksheets/sheet4.xml').toString('utf8'),
    detailCells: readSheet(files, sharedStrings, 5),
    queryCells: readSheet(files, sharedStrings, 4),
  };
}

test('正常整数数量：查询页保持原有简单公式，不写隐藏辅助列', () => {
  const { detailXml, queryXml, detailCells, queryCells } = build([
    { occurred_on: DAY, material_name: '普通物料', direction: 'in', quantity: '5.000', weight_kg: '2.500' },
    { occurred_on: DAY, material_name: '普通物料', direction: 'out', quantity: '2.000', weight_kg: '1.000' },
  ]);

  assert.equal(detailCells.has('J3'), false);
  assert.equal(detailCells.has('M4'), false);
  assert.equal(detailXml.includes('hidden="1"'), false);
  assert.equal(queryXml.includes('hidden="1"'), false);
  assert.equal(queryCells.has('H10'), false);
  assert.match(queryCells.get('C6').formula, /SUMIFS\(明细表!E\$2:E\$999995/);
  assert.match(queryCells.get('C7').formula, /SUMIFS\(明细表!F\$2:F\$999995/);
  assert.equal(queryCells.get('C8').formula, 'C6-C7');
});

test('高精度数量：查询 C6:C8 仍是动态公式，明细/查询写隐藏分段辅助列', () => {
  const { detailXml, queryXml, detailCells, queryCells } = build([
    { occurred_on: DAY, material_name: '超高精度', direction: 'in', quantity: PRECISE, weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '超高精度', direction: 'out', quantity: '0.001', weight_kg: '0.001' },
  ]);

  assert.equal(detailCells.get('J3').value, '12345678');
  assert.equal(detailCells.get('K3').value, '9012345');
  assert.equal(detailCells.get('L3').value, '678');
  assert.equal(detailCells.get('M3'), undefined);
  assert.equal(detailCells.get('M4').value, '0');
  assert.equal(detailCells.get('N4').value, '0');
  assert.equal(detailCells.get('O4').value, '1');
  assert.match(detailXml, /<col min="10" max="15"[^>]*hidden="1"\/>/);
  assert.match(queryXml, /<col min="8" max="9"[^>]*hidden="1"\/>/);
  assert.equal(queryCells.get('C6').formula.includes('TEXT'), true);
  assert.equal(queryCells.get('C7').formula.includes('TEXT'), true);
  assert.equal(queryCells.get('C8').formula.includes('TEXT'), true);
  assert.equal(queryCells.get('C6').value, undefined);
  assert.equal(queryCells.get('C7').value, undefined);
  assert.equal(queryCells.get('C8').value, undefined);
  for (let row = 10; row <= 23; row += 1) {
    for (const column of ['H', 'I']) {
      const cell = queryCells.get(`${column}${row}`);
      if (cell !== undefined) {
        assert.ok(cell.formula, `${column}${row} 应是隐藏中间公式`);
        assert.equal(cell.value, undefined, `${column}${row} 不应带静态缓存值`);
      }
    }
  }
  assert.ok(queryCells.get('F1').value.includes('隐藏分段公式'));
});

test('查询公式求值：空/日期/物料条件、正负结存、进位借位与精确文本', () => {
  const rows = [
    { occurred_on: DAY, material_name: '普通物料', direction: 'in', quantity: '5.000', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '普通物料', direction: 'out', quantity: '2.000', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '超高精度', direction: 'in', quantity: PRECISE, weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '超高精度', direction: 'out', quantity: '0.001', weight_kg: '0.001' },
    { occurred_on: PREVIOUS_DAY, material_name: '超高精度', direction: 'in', quantity: '2.000', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '负结存', direction: 'in', quantity: '2.000', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '负结存', direction: 'out', quantity: '3.000', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '进位物料', direction: 'in', quantity: '9999999.999', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: '进位物料', direction: 'in', quantity: '0.001', weight_kg: '1.000' },
    { occurred_on: DAY, material_name: 'A*B?C~D', direction: 'in', quantity: '1.000', weight_kg: '1.000' },
  ];
  const { detailCells, queryCells } = build(rows);
  const lastRow = rows.length + 2;
  const range = detailRanges(detailCells, lastRow);
  const formulas = new Map();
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
      predicate: (row) => row.occurred_on === DAY,
    },
    {
      name: '仅物料',
      date: '',
      material: '超高精度',
      predicate: (row) => row.material_name === '超高精度',
    },
    {
      name: '日期+物料',
      date: excelDateSerial(DAY),
      material: '超高精度',
      predicate: (row) => row.occurred_on === DAY && row.material_name === '超高精度',
    },
    {
      name: '负结存',
      date: '',
      material: '负结存',
      predicate: (row) => row.material_name === '负结存',
    },
    {
      name: '进位',
      date: '',
      material: '进位物料',
      predicate: (row) => row.material_name === '进位物料',
    },
    {
      name: '通配符字面物料',
      date: '',
      material: 'A*B?C~D',
      predicate: (row) => row.material_name === 'A*B?C~D',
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
