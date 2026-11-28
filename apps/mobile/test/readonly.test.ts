import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(HERE, '../src');
/** App.tsx 位于 src 之外，纳入同一套只读审计 */
const EXTRA_SOURCE_FILES = [path.resolve(HERE, '../App.tsx')];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(fullPath);
    }
    return entry.isFile() && /\.(ts|tsx)$/.test(entry.name) ? [fullPath] : [];
  });
}

const sources = [...sourceFiles(SOURCE_ROOT), ...EXTRA_SOURCE_FILES].map((file) => ({
  file: path.relative(path.resolve(HERE, '..'), file),
  text: readFileSync(file, 'utf8'),
}));

function sourceTogether(): string {
  return sources.map((source) => source.text).join('\n');
}

test('手机端源码不调用流水与物料的业务写接口（工人/账号管理除外）', () => {
  const forbidden =
    /\.(createMovement|createMovementsBatch|updateMovement|deleteMovement|createMaterial)\s*\(/;
  const offenders = sources.filter((source) => forbidden.test(source.text)).map((source) => source.file);
  assert.deepEqual(offenders, []);
});

test('手机端源码不直接发起非 GET 请求，也不裸调 fetch', () => {
  const together = sourceTogether();
  assert.equal(/\b(POST|PATCH|DELETE)\b/.test(together), false);
  assert.equal(/\bfetch\s*\(/.test(together), false);
});

test('手机端不注册长按菜单，也不做轮询', () => {
  const together = sourceTogether();
  assert.equal(/\bonLongPress\b/.test(together), false);
  assert.equal(/\bsetInterval\s*\(/.test(together), false);
  assert.equal(/\bsetTimeout\s*\(/.test(together), false);
});

test('首页、流水与结存仍不提供新增/编辑/删除入口', () => {
  const offenders = sources
    .filter((source) => /(HomeScreen|MovementsScreen|StockScreen)\.tsx$/.test(source.file))
    .filter((source) => /['"`](新增|编辑|删除)/.test(source.text))
    .map((source) => source.file);
  assert.deepEqual(offenders, []);
});