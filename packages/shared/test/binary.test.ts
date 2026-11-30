import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';

import { base64ToBytes, bytesToBase64, sha256Hex } from '../src/binary.js';

test('base64 编解码与 Node Buffer 一致，覆盖空串/边界长度/随机字节', () => {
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
    assert.deepEqual(Buffer.from(base64ToBytes(expected)), Buffer.from(bytes));
  }
});

test('base64 拒绝非法字符与错误长度', () => {
  for (const value of ['A', 'AAA', 'AAAA=', 'AA=A', '!!!!', 'A===']) {
    assert.throws(() => base64ToBytes(value), value);
  }
});

test('sha256 与 node:crypto 对已知向量和随机块一致', () => {
  const vectors: Array<[string, string]> = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ];
  for (const [input, expected] of vectors) {
    assert.equal(sha256Hex(new TextEncoder().encode(input)), expected);
  }
  for (const size of [1, 55, 56, 57, 63, 64, 65, 127, 128, 129, 4096]) {
    const bytes = new Uint8Array(randomBytes(size));
    assert.equal(sha256Hex(bytes), createHash('sha256').update(bytes).digest('hex'), `size=${size}`);
  }
});
