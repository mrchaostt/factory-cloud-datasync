import { runCli } from './lib/cli.mjs';
import { withClient } from './lib/pg.mjs';
import { readWorkbook } from './lib/xlsx.mjs';

export const SHEET_NAME = '商品名称';
export const HEADER_TEXT = '商品名称';

/**
 * 取工作表首列：跳过表头、空行，去首尾空格，按出现顺序去重。
 * 名称是否合法（≤100 字符）由数据库约束兜底。
 */
export function extractMaterialNames(rows) {
  const names = [];
  const seen = new Set();
  rows.forEach((row, index) => {
    const name = (row[0] ?? '').trim();
    if (name === '') {
      return;
    }
    if (index === 0 && name === HEADER_TEXT) {
      return;
    }
    if (seen.has(name)) {
      return;
    }
    seen.add(name);
    names.push(name);
  });
  return names;
}

export async function seedMaterials({ xlsxPath, env = process.env, log = console.log } = {}) {
  if (!xlsxPath) {
    throw new Error('缺少 Excel 路径：node scripts/seed-materials.mjs <xlsx 路径>，或设置 MATERIALS_XLSX。');
  }
  const workbook = await readWorkbook(xlsxPath);
  const names = extractMaterialNames(workbook.readSheetRows(SHEET_NAME));
  if (names.length === 0) {
    throw new Error(`工作表「${SHEET_NAME}」没有读到任何物料名称。`);
  }

  const result = await withClient(async (client) => {
    const query = await client.query(
      `INSERT INTO materials (name)
       SELECT * FROM unnest($1::text[])
       ON CONFLICT (name) DO NOTHING`,
      [names],
    );
    return query.rowCount ?? 0;
  }, env);

  log(`seed-materials: 工作表「${SHEET_NAME}」读到 ${names.length} 个名称，新增 ${result} 条，已存在 ${names.length - result} 条。`);
  return { total: names.length, inserted: result, skipped: names.length - result };
}

async function main() {
  await seedMaterials({ xlsxPath: process.argv[2] ?? process.env.MATERIALS_XLSX });
}

runCli(import.meta.url, 'seed-materials', main);