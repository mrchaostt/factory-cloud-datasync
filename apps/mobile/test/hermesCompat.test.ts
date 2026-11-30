import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DELIVERY_SOURCE = readFileSync(
  path.resolve(HERE, '../src/lib/excelDelivery.ts'),
  'utf8',
);

/**
 * Android Hermes 不保证提供 Buffer / atob / btoa / TextEncoder 等全局。
 * 交付层只把导出的 base64 原样交给 expo-file-system 原生写盘，
 * 不在 JS 侧二次解码或重组字节，避免大文件在手机上触发内存或兼容问题。
 */
test('Excel 交付层不依赖 Hermes 不保证的二进制全局', () => {
  for (const name of ['Buffer', 'atob', 'btoa', 'TextEncoder', 'TextDecoder']) {
    assert.equal(
      new RegExp(`\\b${name}\\b`).test(DELIVERY_SOURCE),
      false,
      `excelDelivery.ts 不应使用 ${name}`,
    );
  }
});
