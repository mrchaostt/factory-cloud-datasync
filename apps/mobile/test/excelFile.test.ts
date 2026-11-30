import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExportFileName } from '../src/lib/excelFile';

test('保留服务端建议名并强制 .xlsx', () => {
  assert.equal(buildExportFileName('流水导出.xlsx', '2026-11-29'), '流水导出.xlsx');
  assert.equal(buildExportFileName('流水导出.xls', '2026-11-29'), '流水导出.xlsx');
  assert.equal(buildExportFileName('流水导出', '2026-11-29'), '流水导出.xlsx');
});

test('只取 basename，清除路径分隔符与控制字符', () => {
  assert.equal(
    buildExportFileName('../../etc/流水:导出?.xlsx', '2026-11-29'),
    '流水_导出_.xlsx',
  );
  assert.equal(
    buildExportFileName('..\\windows\\流水\u0000导出.xlsx', '2026-11-29'),
    '流水_导出.xlsx',
  );
});

test('空名、纯点号与超长名回落到安全文件名', () => {
  assert.equal(buildExportFileName('', '2026-11-29'), 'movements-2026-11-29.xlsx');
  assert.equal(buildExportFileName('.xlsx', '2026-11-29'), 'movements-2026-11-29.xlsx');
  assert.equal(buildExportFileName('..', '2026-11-29'), 'movements-2026-11-29.xlsx');
  assert.equal(buildExportFileName('bad name', 'bad-date'), 'bad name.xlsx');

  const longName = 'a'.repeat(200);
  assert.equal(buildExportFileName(`${longName}.xlsx`, '2026-11-29'), `${'a'.repeat(80)}.xlsx`);
});
