import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';

import {
  DETAIL_HEADERS,
  DETAIL_SHEET_NAMES,
  buildMovementDetailsWorkbook,
  excelDateSerial,
  isExcelExactDecimal,
} from '../src/movement-detail-workbook.js';

function unzipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  for (let offset = bytes.length - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  assert.notEqual(eocdOffset, -1, '找不到 ZIP EOCD');
  const entryCount = view.getUint16(eocdOffset + 10, true);
  let offset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, string>();
  for (let index = 0; index < entryCount; index += 1) {
    assert.equal(view.getUint32(offset, true), 0x02014b50);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));

    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, decoder.decode(inflateRawSync(compressed)));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  for (const match of xml.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)) {
    strings.push(unescapeXml(match[1] ?? '').replace(/_x005F_x([0-9a-fA-F]{4})_/g, '_x$1_'));
  }
  return strings;
}

interface ParsedCell {
  type: string;
  value: string;
  formula?: string;
}

function parseSheetCells(xml: string, sharedStrings: readonly string[]): Map<string, ParsedCell> {
  const cells = new Map<string, ParsedCell>();
  // 同时匹配 `<c ...>...</c>` 与留空单元格的 `<c .../>`
  for (const match of xml.matchAll(/<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = match[1] ?? '';
    const inner = match[3] ?? '';
    const refMatch = /r="([A-Z]+\d+)"/.exec(attrs);
    if (!refMatch) continue;
    const typeMatch = /t="([^"]+)"/.exec(attrs);
    const type = typeMatch?.[1] ?? 'n';
    const valueMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
    const raw = valueMatch?.[1] ?? '';
    const value = type === 's' ? (sharedStrings[Number(raw)] ?? '') : raw;
    const formulaMatch = /<f>([\s\S]*?)<\/f>/.exec(inner);
    const formula = formulaMatch === null ? undefined : unescapeXml(formulaMatch[1]!);
    cells.set(refMatch[1]!, { type, value, ...(formula === undefined ? {} : { formula }) });
  }
  return cells;
}

function parseWorkbookSheets(xml: string): string[] {
  return [...xml.matchAll(/<sheet name="([^"]+)"/g)].map((match) => unescapeXml(match[1]!));
}

/** 打开生成的工作簿，返回工作表名、共享字符串与按名字取单元格的能力。 */
function openWorkbook(bytes: Uint8Array) {
  const entries = unzipEntries(bytes);
  const sheetNames = parseWorkbookSheets(entries.get('xl/workbook.xml')!);
  const shared = parseSharedStrings(entries.get('xl/sharedStrings.xml')!);
  return {
    entries,
    sheetNames,
    shared,
    cells(sheetName: string): Map<string, ParsedCell> {
      const index = sheetNames.indexOf(sheetName);
      assert.notEqual(index, -1, `找不到工作表「${sheetName}」`);
      return parseSheetCells(entries.get(`xl/worksheets/sheet${index + 1}.xml`)!, shared);
    },
    sheetXml(sheetName: string): string {
      const index = sheetNames.indexOf(sheetName);
      assert.notEqual(index, -1, `找不到工作表「${sheetName}」`);
      return entries.get(`xl/worksheets/sheet${index + 1}.xml`)!;
    },
  };
}

test('生成原表同构的 10 个工作表，明细表为 9 列表头且不含职工/创建人/去向', () => {
  const workbook = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-31',
    generatedAt: new Date('2026-12-31T10:00:00Z'),
    rows: [
      {
        occurredOn: '2026-12-02',
        materialName: '钢丝1.0',
        direction: 'in',
        quantity: '10.500',
        weightKg: '25.250',
        createdAt: '2026-12-02T09:00:00Z',
      },
      {
        occurredOn: '2026-12-03',
        materialName: '钢丝1.0',
        direction: 'out',
        quantity: '3.000',
        weightKg: '7.500',
        createdAt: '2026-12-03T09:00:00Z',
      },
    ],
  });

  assert.equal(workbook.rowCount, 2);
  assert.deepEqual(DETAIL_SHEET_NAMES, [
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
  ]);

  const book = openWorkbook(workbook.bytes);
  assert.deepEqual(book.sheetNames, [...DETAIL_SHEET_NAMES]);
  assert.equal(book.entries.size, 8 + DETAIL_SHEET_NAMES.length, '每个工作表各占一个 XML 部件');

  const detail = book.cells('明细表');
  assert.equal(detail.get('A1')?.value, '出入库明细');
  assert.deepEqual(
    DETAIL_HEADERS.map((_header, index) => detail.get(`${String.fromCharCode(65 + index)}2`)?.value),
    [
      '日期',
      '编号',
      '商品名称',
      '单价',
      '入库',
      '出库',
      '备注',
      '入库重量',
      '出库重量',
    ],
  );

  // 入库行：只写 A/C/E/H，B/D/G 留空、F/I 不写值
  assert.equal(detail.get('A3')?.value, String(excelDateSerial('2026-12-02')));
  assert.equal(detail.get('B3')?.value, '', 'B 列（编号）应留空');
  assert.equal(detail.get('C3')?.value, '钢丝1.0');
  assert.equal(detail.get('D3')?.value, '', 'D 列（单价）应留空');
  assert.equal(detail.get('E3')?.value, '10.500');
  assert.equal(detail.get('F3')?.value, '', '入库行的 F 列（出库）应留空');
  assert.equal(detail.get('G3')?.value, '', 'G 列（备注）应留空');
  assert.equal(detail.get('H3')?.value, '25.250');
  assert.equal(detail.get('I3')?.value, '', '入库行的 I 列（出库重量）应留空');

  // 出库行：只写 A/C/F/I
  assert.equal(detail.get('A4')?.value, String(excelDateSerial('2026-12-03')));
  assert.equal(detail.get('C4')?.value, '钢丝1.0');
  assert.equal(detail.get('E4')?.value, '', '出库行的 E 列（入库）应留空');
  assert.equal(detail.get('F4')?.value, '3.000');
  assert.equal(detail.get('I4')?.value, '7.500');
  assert.equal(detail.get('H4')?.value, '', '出库行的 H 列（入库重量）应留空');

  // 明细表内容不得包含职工、创建人、去向等隐私字段
  const detailXml = book.sheetXml('明细表');
  for (const forbidden of ['职工', '创建人', '去向']) {
    assert.equal(detailXml.includes(`>${forbidden}<`), false, `明细表不应包含「${forbidden}」表头`);
  }
  const allShared = book.shared.join('\n');
  for (const forbidden of ['王师傅', '客户甲', '王建国']) {
    assert.equal(allShared.includes(forbidden), false, `工作簿不应包含「${forbidden}」`);
  }
});

test('跨多日导出：明细按业务日期与创建时间升序且 A 列写入每行自身日期', () => {
  const workbook = buildMovementDetailsWorkbook({
    from: '2026-11-01',
    to: '2026-11-30',
    rows: [
      {
        occurredOn: '2026-11-20',
        materialName: '铝箔2.0',
        direction: 'out',
        quantity: '2.000',
        weightKg: '4.000',
        createdAt: '2026-11-20T10:00:00Z',
      },
      {
        occurredOn: '2026-11-02',
        materialName: '钢丝1.0',
        direction: 'in',
        quantity: '5.000',
        weightKg: '12.000',
        createdAt: '2026-11-02T09:00:00Z',
      },
      {
        occurredOn: '2026-11-02',
        materialName: '钢丝1.0',
        direction: 'out',
        quantity: '1.000',
        weightKg: '2.000',
        createdAt: '2026-11-02T08:00:00Z',
      },
    ],
  });

  const detail = openWorkbook(workbook.bytes).cells('明细表');
  // 11-02 的两条按 createdAt 升序：08:00 的出库在前
  assert.equal(detail.get('A3')?.value, String(excelDateSerial('2026-11-02')));
  assert.equal(detail.get('F3')?.value, '1.000');
  assert.equal(detail.get('A4')?.value, String(excelDateSerial('2026-11-02')));
  assert.equal(detail.get('E4')?.value, '5.000');
  assert.equal(detail.get('A5')?.value, String(excelDateSerial('2026-11-20')));
  assert.equal(detail.get('F5')?.value, '2.000');
});

test('出入库汇总：常规物料用 SUMIFS 公式，含超精度数值时按 BigInt 三位定点精确汇总', () => {
  const standard = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      { occurredOn: '2026-12-01', materialName: '钢丝1.0', direction: 'in', quantity: '10.500', weightKg: '25.250' },
      { occurredOn: '2026-12-01', materialName: '钢丝1.0', direction: 'out', quantity: '3.000', weightKg: '7.500' },
    ],
  });
  const standardSummary = openWorkbook(standard.bytes).cells('出入库汇总');
  assert.equal(standardSummary.get('A3')?.value, '钢丝1.0');
  // 常规精度走公式：Excel 打开时按明细表实时求和
  assert.equal(
    standardSummary.get('B3')?.formula,
    'SUMIFS(明细表!E$2:E$999995,明细表!$C$2:$C$999995,"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($A3,"~","~~"),"*","~*"),"?","~?"))',
  );
  assert.equal(standardSummary.get('D3')?.formula, 'B3-C3');
  assert.equal(
    standardSummary.get('E3')?.formula,
    'SUMIFS(明细表!H$2:H$999995,明细表!$C$2:$C$999995,"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($A3,"~","~~"),"*","~*"),"?","~?"))',
  );
  assert.equal(standardSummary.get('G3')?.formula, 'E3-F3');

  // 超 15 位精度物料改由导出服务静态写入十进制精确结果
  const precise = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      { occurredOn: '2026-12-01', materialName: '超精', direction: 'in', quantity: '0.100', weightKg: '123456789012345.125' },
      { occurredOn: '2026-12-01', materialName: '超精', direction: 'in', quantity: '0.200', weightKg: '0.400' },
      { occurredOn: '2026-12-01', materialName: '超精', direction: 'in', quantity: '123456789012345.125', weightKg: '0.100' },
      { occurredOn: '2026-12-01', materialName: '超精', direction: 'out', quantity: '0.150', weightKg: '0.100' },
    ],
  });
  const preciseSummary = openWorkbook(precise.bytes).cells('出入库汇总');
  // 浮点下 0.100 + 0.200 会得到 0.30000000000000004，BigInt 定点必须严格为 0.300
  assert.equal(preciseSummary.get('B3')?.type, 's');
  assert.equal(preciseSummary.get('B3')?.value, '123456789012345.425');
  assert.equal(preciseSummary.get('C3')?.value, '0.150');
  assert.equal(preciseSummary.get('D3')?.value, '123456789012345.275');
  assert.equal(preciseSummary.get('E3')?.value, '123456789012345.625');
  assert.equal(preciseSummary.get('F3')?.value, '0.100');
  assert.equal(preciseSummary.get('G3')?.value, '123456789012345.525');
});

test('超 15 位有效数字的数量按文本原样保留，并用隐藏分段公式精确汇总', () => {
  const high = '123456789012345.125';
  assert.equal(isExcelExactDecimal(high), false);
  const workbook = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      { occurredOn: '2026-12-01', materialName: '超精', direction: 'in', quantity: high, weightKg: '1.000' },
      { occurredOn: '2026-12-01', materialName: '超精', direction: 'out', quantity: '0.875', weightKg: '0.500' },
    ],
  });

  const book = openWorkbook(workbook.bytes);
  const detail = book.cells('明细表');
  assert.equal(detail.get('E3')?.type, 's', '超 15 位必须是文本单元格');
  assert.equal(detail.get('E3')?.value, high);
  // 隐藏分段列：数量 × 1000 拆成高位 / 低位 7 位 / 小数 3 位
  assert.equal(detail.get('J3')?.value, '12345678');
  assert.equal(detail.get('K3')?.value, '9012345');
  assert.equal(detail.get('L3')?.value, '125');
  // 出库行的分段列写在第 13~15 列
  assert.equal(detail.get('M4')?.value, '0');
  assert.equal(detail.get('N4')?.value, '0');
  assert.equal(detail.get('O4')?.value, '875');

  // 汇总直接写十进制精确结果，而不是 SUMIFS 公式
  const summary = book.cells('出入库汇总');
  assert.equal(summary.get('B3')?.type, 's');
  assert.equal(summary.get('B3')?.value, '123456789012345.125');
  assert.equal(summary.get('C3')?.value, '0.875');
  assert.equal(summary.get('D3')?.value, '123456789012344.250');

  // 查询页改用隐藏分段公式聚合（SUMIFS 会忽略文本单元格），列 H/I 整段隐藏
  const query = book.cells('查询');
  assert.match(book.sheetXml('查询'), /<col min="8" max="9"[^>]*hidden="1"\/>/, 'H/I 分段公式列应隐藏');
  const sumFormula = (range: string) =>
    `IF($B$3="",IF($D$3="",SUM(明细表!${range}),SUMIFS(明细表!${range},明细表!$C$2:$C$999995,"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($D$3,"~","~~"),"*","~*"),"?","~?"))),IF($D$3="",SUMIFS(明细表!${range},明细表!$A$2:$A$999995,$B$3),SUMIFS(明细表!${range},明细表!$A$2:$A$999995,$B$3,明细表!$C$2:$C$999995,"="&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($D$3,"~","~~"),"*","~*"),"?","~?"))))`;
  // 入库 / 出库的数量分段列分别求和（J~L 为入库、M~O 为出库）
  const expectedHelpers: Record<string, string> = {
    H10: sumFormula('J$2:J$999995'),
    I10: sumFormula('M$2:M$999995'),
    H11: sumFormula('K$2:K$999995'),
    I11: sumFormula('N$2:N$999995'),
    H12: sumFormula('L$2:L$999995'),
    I12: sumFormula('O$2:O$999995'),
    H13: 'MOD(H12,1000)',
    I13: 'MOD(I12,1000)',
    H14: 'MOD(H11+INT(H12/1000),10000000)',
    I14: 'MOD(I11+INT(I12/1000),10000000)',
    H15: 'H10+INT((H11+INT(H12/1000))/10000000)',
    I15: 'I10+INT((I11+INT(I12/1000))/10000000)',
    H16: 'IF(OR(H15>I15,AND(H15=I15,H14>I14),AND(H15=I15,H14=I14,H13>=I13)),1,-1)',
    H17: 'H13-I13',
    I17: 'I13-H13',
    H18: 'IF(H17<0,H17+1000,H17)',
    I18: 'IF(I17<0,I17+1000,I17)',
    H19: 'IF(H17<0,1,0)',
    I19: 'IF(I17<0,1,0)',
    H20: 'H14-I14-H19',
    I20: 'I14-H14-I19',
    H21: 'IF(H20<0,H20+10000000,H20)',
    I21: 'IF(I20<0,I20+10000000,I20)',
    H22: 'IF(H20<0,1,0)',
    I22: 'IF(I20<0,1,0)',
    H23: 'H15-I15-H22',
    I23: 'I15-H15-I22',
  };
  for (const [ref, formula] of Object.entries(expectedHelpers)) {
    assert.equal(query.get(ref)?.formula, formula, `查询页隐藏分段公式 ${ref} 不符`);
  }
  // 出库侧没有方向比较行（H16），I16 必须不存在
  assert.equal(query.has('I16'), false, 'I16 不应写公式');

  // C6:C8 用文本拼接公式还原「高位+低位+小数」三段，保持与静态文本一致的十进制输出
  const textFormula = (high: string, low: string, fraction: string) =>
    `IF(${high}=0,IF(${low}=0,"0",TEXT(${low},"0")),TEXT(${high},"0")&TEXT(${low},"0000000"))&"."&TEXT(${fraction},"000")`;
  assert.equal(query.get('C6')?.type, 'n');
  assert.equal(query.get('C6')?.formula, textFormula('H15', 'H14', 'H13'));
  assert.equal(query.get('C7')?.formula, textFormula('I15', 'I14', 'I13'));
  // 库存：先按三段比较定符号，负数再借用出库侧分段做文本输出
  assert.equal(
    query.get('C8')?.formula,
    `IF(H16>=0,${textFormula('H23', 'H21', 'H18')},"-"&${textFormula('I23', 'I21', 'I18')})`,
  );
});

test('查询页仅在数量超 15 位时写隐藏分段公式，常规精度不写', () => {
  const standard = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [{ occurredOn: '2026-12-01', materialName: 'M1', direction: 'in', quantity: '1.000', weightKg: '1.000' }],
  });
  const standardQuery = openWorkbook(standard.bytes);
  assert.equal(standardQuery.cells('查询').has('H10'), false, '常规精度不应有隐藏分段公式');
  assert.equal(standardQuery.sheetXml('查询').includes('hidden="1"'), false, '常规精度不应隐藏列');
});

test('数量/重量超过 3 位有效小数抛 TypeError，末尾补零不计入', () => {
  const base = { occurredOn: '2026-12-01', materialName: '超精', direction: 'in' as const };
  // 存在超 15 位数值时工作簿改走 BigInt 三位定点精确汇总，此时所有行都必须能精确转成千分位
  const HIGH = '123456789012345.125';
  const build = (rows: Array<{ quantity: string; weightKg: string }>) =>
    buildMovementDetailsWorkbook({
      from: '2026-12-01',
      to: '2026-12-01',
      rows: [{ ...base, ...rows[0]! }, ...rows.slice(1).map((row) => ({ ...base, ...row }))],
    });

  // 数量第 4 位起出现有效数字
  assert.throws(() => build([{ quantity: '1.2345', weightKg: '1.000' }, { quantity: HIGH, weightKg: '1.000' }]), TypeError);
  // 超 15 位数值本身也带超 3 位小数
  assert.throws(() => build([{ quantity: '123456789012345.1255', weightKg: '1.000' }]), TypeError);
  // 重量侧同样校验（物料因重量超精度而走静态汇总时触发）
  assert.throws(
    () =>
      build([
        { quantity: '1.000', weightKg: '0.0001' },
        { quantity: '1.000', weightKg: HIGH },
      ]),
    TypeError,
  );
  // 第 4 位起仅为 0 时仍可精确汇总（末尾补零不计入有效小数）
  assert.equal(
    build([
      { quantity: '1.2340', weightKg: '2.5000' },
      { quantity: HIGH, weightKg: '1.000' },
    ]).rowCount,
    2,
  );
});

test('空数据仍生成有效工作簿，汇总与商品名称表为空、明细表只有标题与表头', () => {
  const workbook = buildMovementDetailsWorkbook({ from: '2026-12-01', to: '2026-12-05', rows: [] });
  assert.equal(workbook.rowCount, 0);

  const book = openWorkbook(workbook.bytes);
  assert.equal(book.sheetNames.length, 10);

  const detailXml = book.sheetXml('明细表');
  assert.equal((detailXml.match(/<row /g) ?? []).length, 2, '空数据只保留标题行与表头行');

  const summary = book.cells('出入库汇总');
  assert.equal(summary.get('A1')?.value, '出入库汇总');
  assert.equal(summary.has('A3'), false, '无物料时不应有数据行');

  const names = book.cells('商品名称');
  assert.equal(names.get('A1')?.value, '商品名称');
  assert.equal(names.has('A2'), false);
});

test('查询页默认日期：单日预填当天，跨多日留空以便汇总整个时间段', () => {
  const single = buildMovementDetailsWorkbook({
    from: '2026-12-03',
    to: '2026-12-03',
    rows: [{ occurredOn: '2026-12-03', materialName: 'M1', direction: 'in', quantity: '1.000', weightKg: '1.000' }],
  });
  const singleQuery = openWorkbook(single.bytes).cells('查询');
  assert.equal(singleQuery.get('B3')?.value, String(excelDateSerial('2026-12-03')));
  // 空日期 + 空商品条件下汇总公式直接 SUM 全部明细行
  const qtyFormula = singleQuery.get('C6')?.formula ?? '';
  assert.match(qtyFormula, /^IF\(\$B\$3="",IF\(\$D\$3="",SUM\(明细表!E\$2:E\$999995\),SUMIFS\(明细表!E\$2:E\$999995/);
  assert.ok(qtyFormula.includes('明细表!$A$2:$A$999995'), '应支持按日期筛选');
  assert.ok(qtyFormula.includes('明细表!$C$2:$C$999995'), '应支持按商品名称筛选');
  assert.equal(singleQuery.get('C7')?.formula?.includes('SUM(明细表!F$2:F$999995)'), true);
  assert.equal(singleQuery.get('C8')?.formula, 'C6-C7');

  const multi = buildMovementDetailsWorkbook({ from: '2026-12-01', to: '2026-12-05', rows: [] });
  const multiQuery = openWorkbook(multi.bytes).cells('查询');
  assert.equal(multiQuery.get('B3')?.value, '', '跨多日时默认日期留空');
});

test('商品名称下拉引用商品名称表，与明细表排序后的物料去重一致', () => {
  const workbook = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      { occurredOn: '2026-12-01', materialName: 'B料', direction: 'in', quantity: '1.000', weightKg: '1.000' },
      { occurredOn: '2026-12-01', materialName: 'A料', direction: 'out', quantity: '1.000', weightKg: '1.000' },
      { occurredOn: '2026-12-01', materialName: 'A料', direction: 'in', quantity: '2.000', weightKg: '2.000' },
    ],
  });

  const book = openWorkbook(workbook.bytes);
  const names = book.cells('商品名称');
  assert.equal(names.get('A2')?.value, 'A料');
  assert.equal(names.get('A3')?.value, 'B料');
  assert.equal(names.has('A4'), false, '物料名需去重');

  assert.match(book.sheetXml('明细表'), /<dataValidation[^>]*sqref="C3:C5"[^>]*><formula1>商品名称!\$A\$2:\$A\$3<\/formula1>/);
});

test('XML 非法字符与 _xHHHH_ 字面量按 OOXML 规则清洗与转义', () => {
  const workbook = buildMovementDetailsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      {
        occurredOn: '2026-12-01',
        materialName: '物料\u0000\u0007_x0041_<&"\'>',
        direction: 'in',
        quantity: '1.000',
        weightKg: '2.000',
      },
    ],
  });

  const book = openWorkbook(workbook.bytes);
  // 控制字符替换为 U+FFFD，`_x0041_` 转义为字面量，XML 特殊字符正常转义
  assert.deepEqual(book.shared.filter((value) => value.startsWith('物料')), ['物料\uFFFD\uFFFD_x0041_<&"\'>']);
  assert.equal(book.sheetXml('明细表').includes('物料'), false, '文本应存在共享字符串表中');
  assert.equal(book.cells('明细表').get('C3')?.value, '物料\uFFFD\uFFFD_x0041_<&"\'>');
});

test('非法日期、起止倒挂与非法方向抛出 TypeError', () => {
  const row = { occurredOn: '2026-12-01', materialName: 'M1', direction: 'in' as const, quantity: '1.000', weightKg: '1.000' };

  assert.throws(() => buildMovementDetailsWorkbook({ from: '2026-02-30', to: '2026-03-01', rows: [] }), TypeError);
  assert.throws(() => buildMovementDetailsWorkbook({ from: '2026-12-01', to: '2026-13-01', rows: [] }), TypeError);
  assert.throws(() => buildMovementDetailsWorkbook({ from: 'not-a-date', to: '2026-12-01', rows: [] }), TypeError);
  assert.throws(() => buildMovementDetailsWorkbook({ from: '2026-12-05', to: '2026-12-01', rows: [] }), TypeError);
  assert.throws(
    () => buildMovementDetailsWorkbook({ from: '2026-12-01', to: '2026-12-01', rows: [{ ...row, occurredOn: '2026-11-31' }] }),
    TypeError,
  );
  assert.throws(
    () =>
      buildMovementDetailsWorkbook({
        from: '2026-12-01',
        to: '2026-12-01',
        // 故意绕过类型检查，验证运行期校验
        rows: [{ ...row, direction: 'sideways' as unknown as 'in' }],
      }),
    TypeError,
  );
});
