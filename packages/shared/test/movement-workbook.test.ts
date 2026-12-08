import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';

import {
  SUMMARY_HEADERS,
  SUMMARY_SHEET_NAME,
  WORKER_DETAIL_HEADERS,
  buildMovementsWorkbook,
  excelDateSerial,
  isExcelExactDecimal,
  sanitizeSheetName,
} from '../src/movement-workbook.js';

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

function parseSheetCells(xml: string, sharedStrings: readonly string[]): Map<string, { type: string; value: string }> {
  const cells = new Map<string, { type: string; value: string }>();
  for (const match of xml.matchAll(/<c ([^>]*?)>(?:<v>([\s\S]*?)<\/v>)?<\/c>/g)) {
    const attrs = match[1] ?? '';
    const refMatch = /r="([A-Z]+\d+)"/.exec(attrs);
    if (!refMatch) continue;
    const typeMatch = /t="([^"]+)"/.exec(attrs);
    const type = typeMatch?.[1] ?? 'n';
    const raw = match[2] ?? '';
    const value = type === 's' ? (sharedStrings[Number(raw)] ?? '') : raw;
    cells.set(refMatch[1]!, { type, value });
  }
  return cells;
}

function parseWorkbookSheets(xml: string): string[] {
  return [...xml.matchAll(/<sheet name="([^"]+)"/g)].map((m) => unescapeXml(m[1]!));
}

test('buildMovementsWorkbook 生成首表产量汇总 + 每位职工独立明细表', () => {
  const workbook = buildMovementsWorkbook({
    from: '2026-12-01',
    to: '2026-12-05',
    rows: [
      {
        occurredOn: '2026-12-02',
        workerId: 'w-zhang',
        workerName: '张三',
        materialName: 'A100规格',
        quantity: '10.500',
        weightKg: '25.250',
        createdAt: '2026-12-02T09:00:00Z',
      },
      {
        occurredOn: '2026-12-01',
        workerId: 'w-zhang',
        workerName: '张三',
        materialName: 'A100规格',
        quantity: '4.500',
        weightKg: '10.750',
        createdAt: '2026-12-01T08:00:00Z',
      },
      {
        occurredOn: '2026-12-03',
        workerId: 'w-zhang',
        workerName: '张三',
        materialName: 'B200规格',
        quantity: '3.000',
        weightKg: '6.000',
        createdAt: '2026-12-03T10:00:00Z',
      },
      {
        occurredOn: '2026-12-04',
        workerId: 'w-li',
        workerName: '李四',
        materialName: 'A100规格',
        quantity: '8.000',
        weightKg: '16.000',
        createdAt: '2026-12-04T11:00:00Z',
      },
    ],
  });

  assert.equal(workbook.rowCount, 4);
  assert.equal(workbook.workerCount, 2);
  assert.equal(workbook.sheetNames[0], SUMMARY_SHEET_NAME);
  assert.equal(workbook.sheetNames.length, 3);
  assert.ok(workbook.sheetNames.includes('张三'));
  assert.ok(workbook.sheetNames.includes('李四'));

  const entries = unzipEntries(workbook.bytes);
  const sheetNames = parseWorkbookSheets(entries.get('xl/workbook.xml')!);
  assert.deepEqual(sheetNames, workbook.sheetNames);

  const shared = parseSharedStrings(entries.get('xl/sharedStrings.xml')!);
  const summaryCells = parseSheetCells(entries.get('xl/worksheets/sheet1.xml')!, shared);

  assert.equal(summaryCells.get('A1')?.value, '职工产量汇总（2026-12-01 至 2026-12-05）');
  assert.deepEqual(
    SUMMARY_HEADERS.map((_h, i) => summaryCells.get(`${String.fromCharCode(65 + i)}3`)?.value),
    [...SUMMARY_HEADERS],
  );

  // 总计行检查：张三 18.000 / 42.000 + 李四 8.000 / 16.000 = 26.000 / 58.000
  const allValues = [...summaryCells.values()].map((c) => c.value);
  assert.ok(allValues.includes('总计'));
  assert.ok(allValues.includes('26.000'));
  assert.ok(allValues.includes('58.000'));
  assert.ok(allValues.includes('15.000')); // 张三 A100 合并 10.500 + 4.500
  assert.ok(allValues.includes('36.000')); // 张三 A100 重量 25.250 + 10.750

  // 校验张三的明细 Sheet（按日期升序：12-01 在 12-02 之前）
  const zhangIndex = workbook.sheetNames.indexOf('张三') + 1;
  const zhangCells = parseSheetCells(entries.get(`xl/worksheets/sheet${zhangIndex}.xml`)!, shared);
  assert.equal(zhangCells.get('A1')?.value, '张三 产量明细（2026-12-01 至 2026-12-05）');
  assert.deepEqual(
    WORKER_DETAIL_HEADERS.map((_h, i) => zhangCells.get(`${String.fromCharCode(65 + i)}3`)?.value),
    [...WORKER_DETAIL_HEADERS],
  );
  assert.equal(zhangCells.get('A4')?.value, String(excelDateSerial('2026-12-01')));
  assert.equal(zhangCells.get('B4')?.value, '张三');
  assert.equal(zhangCells.get('C4')?.value, 'A100规格');
  assert.equal(zhangCells.get('D4')?.value, '4.500');
  assert.equal(zhangCells.get('E4')?.value, '10.750');
  assert.equal(zhangCells.get('A5')?.value, String(excelDateSerial('2026-12-02')));
  assert.equal(zhangCells.get('A7')?.value, '合计');
  assert.equal(zhangCells.get('D7')?.value, '18.000');
  assert.equal(zhangCells.get('E7')?.value, '42.000');
});

test('同名不同 workerId 职工自动区分，未登记职工归入末尾', () => {
  const workbook = buildMovementsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      { occurredOn: '2026-12-01', workerId: 'w-1', workerName: '王五', materialName: 'M1', quantity: '1.000', weightKg: '2.000' },
      { occurredOn: '2026-12-01', workerId: 'w-2', workerName: '王五', materialName: 'M2', quantity: '3.000', weightKg: '4.000' },
      { occurredOn: '2026-12-01', workerId: null, workerName: null, materialName: 'M3', quantity: '5.000', weightKg: '6.000' },
    ],
  });

  assert.deepEqual(workbook.sheetNames, ['产量汇总', '王五', '王五(2)', '未登记职工']);
  assert.equal(workbook.workerCount, 3);
});

test('空时间段仅生成产量汇总并提示无记录', () => {
  const workbook = buildMovementsWorkbook({
    from: '2026-12-01',
    to: '2026-12-07',
    rows: [],
  });
  assert.equal(workbook.rowCount, 0);
  assert.equal(workbook.workerCount, 0);
  assert.deepEqual(workbook.sheetNames, ['产量汇总']);

  const entries = unzipEntries(workbook.bytes);
  const shared = parseSharedStrings(entries.get('xl/sharedStrings.xml')!);
  const summaryCells = parseSheetCells(entries.get('xl/worksheets/sheet1.xml')!, shared);
  assert.equal(summaryCells.get('A4')?.value, '该时间段内暂无职工生产入库记录');
});

test('超 15 位高精度数值按文本精确保留并正确十进制汇总', () => {
  const high = '123456789012345.125';
  assert.equal(isExcelExactDecimal(high), false);
  const workbook = buildMovementsWorkbook({
    from: '2026-12-01',
    to: '2026-12-01',
    rows: [
      { occurredOn: '2026-12-01', workerId: 'w-1', workerName: '精度测试', materialName: '超精', quantity: high, weightKg: '1.000' },
      { occurredOn: '2026-12-01', workerId: 'w-1', workerName: '精度测试', materialName: '超精', quantity: '0.876', weightKg: '2.000' },
    ],
  });
  const entries = unzipEntries(workbook.bytes);
  const shared = parseSharedStrings(entries.get('xl/sharedStrings.xml')!);
  const summaryCells = parseSheetCells(entries.get('xl/worksheets/sheet1.xml')!, shared);
  assert.equal(summaryCells.get('C4')?.type, 's');
  assert.equal(summaryCells.get('C4')?.value, '123456789012346.001');
});

test('sanitizeSheetName 清洗非法字符、首尾单引号空白、控制空白、UTF-16 31 码元并大小写不敏感去重', () => {
  const used = new Set<string>(['产量汇总']);
  assert.equal(sanitizeSheetName("张/三:*?[测试]'", used), '张_三____测试_');
  assert.equal(sanitizeSheetName(" '王师傅\t\n' ", used), '王师傅__');
  assert.equal(sanitizeSheetName('产量汇总', used), '产量汇总(2)');
  const longName = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五';
  const s1 = sanitizeSheetName(longName, used);
  const s2 = sanitizeSheetName(longName, used);
  assert.ok(s1.length <= 31);
  assert.ok(s2.length <= 31);
  assert.notEqual(s1, s2);
  // 含代理对（emoji 每个占 2 个 UTF-16 码元）：严格不超过 31 UTF-16 码元且不截断代理对
  const emojiName = '😀'.repeat(20);
  const sEmoji = sanitizeSheetName(emojiName, used);
  assert.ok(sEmoji.length <= 31);
  assert.equal(sEmoji, '😀'.repeat(15));
});

test('同名与「张三(2)」撞名不冲突，同 workerId 期间改名固定取最新记录姓名', () => {
  const workbook = buildMovementsWorkbook({
    from: '2026-12-01',
    to: '2026-12-05',
    rows: [
      { occurredOn: '2026-12-01', workerId: 'w-1', workerName: '张三', materialName: 'M1', quantity: '1.000', weightKg: '1.000' },
      { occurredOn: '2026-12-02', workerId: 'w-2', workerName: '张三', materialName: 'M1', quantity: '2.000', weightKg: '2.000' },
      { occurredOn: '2026-12-03', workerId: 'w-3', workerName: '张三(2)', materialName: 'M1', quantity: '3.000', weightKg: '3.000' },
      // w-4 先后改名，故意倒序传入，展示名应稳定取 12-04 的最新姓名「赵新名」
      { occurredOn: '2026-12-04', workerId: 'w-4', workerName: '赵新名', materialName: 'M1', quantity: '4.000', weightKg: '4.000' },
      { occurredOn: '2026-12-01', workerId: 'w-4', workerName: '赵旧名', materialName: 'M1', quantity: '1.000', weightKg: '1.000' },
    ],
  });
  assert.equal(new Set(workbook.sheetNames).size, workbook.sheetNames.length);
  assert.ok(workbook.sheetNames.includes('赵新名'));
  assert.ok(!workbook.sheetNames.includes('赵旧名'));
});

test('非法日期或 from > to 抛出 TypeError', () => {
  assert.throws(() => buildMovementsWorkbook({ from: '2026-02-30', to: '2026-03-01', rows: [] }), TypeError);
  assert.throws(() => buildMovementsWorkbook({ from: '2026-12-05', to: '2026-12-01', rows: [] }), TypeError);
});
