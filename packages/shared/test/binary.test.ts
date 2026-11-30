import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';

import { bytesToBase64 } from '../src/binary.js';

test('base64 编码与 Node Buffer 一致，覆盖空串/边界长度/随机字节', () => {
  const samples = [
    new Uint8Array(0),
    Uint8Array.from([0]),
    Uint8Array.from([0, 1]),
    Uint8Array.from([0, 1, 2]),
    Uint8Array.from([255, 254, 253, 252]),
    new Uint8Array(randomBytes(1023)),
    new Uint8Array(randomBytes(1024)),
    new Uint8Array(randomBytes(1025)),
  ];
  for (const bytes of samples) {
    const expected = Buffer.from(bytes).toString('base64');
    assert.equal(bytesToBase64(bytes), expected);
  }
});
