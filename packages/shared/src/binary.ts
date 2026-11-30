/**
 * 跨端二进制工具（桌面 Electron / 手机 React Native / Node 测试共用）。
 *
 * 不依赖 Buffer、node:crypto 或 Web Crypto：不同运行时能力不一致，
 * 导出分块需要可重复的 base64 编解码与 SHA-256 校验，这里用纯 JS 实现。
 */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
    table[BASE64_ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/** 标准 base64（带 = 补齐）；非法字符或长度直接抛错，避免静默拼出坏文件。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = hasSecond ? bytes[index + 1]! : 0;
    const third = hasThird ? bytes[index + 2]! : 0;
    output += BASE64_ALPHABET[first >> 2]!;
    output += BASE64_ALPHABET[((first & 0x03) << 4) | (second >> 4)]!;
    output += hasSecond ? BASE64_ALPHABET[((second & 0x0f) << 2) | (third >> 6)]! : '=';
    output += hasThird ? BASE64_ALPHABET[third & 0x3f]! : '=';
  }
  return output;
}

export function base64ToBytes(text: string): Uint8Array {
  if (typeof text !== 'string') {
    throw new TypeError('base64 必须是字符串。');
  }
  const clean = text.replace(/\s+/g, '');
  if (clean.length === 0) {
    return new Uint8Array(0);
  }
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new TypeError('base64 格式不正确。');
  }
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const bytes = new Uint8Array((clean.length / 4) * 3 - padding);
  let offset = 0;
  for (let index = 0; index < clean.length; index += 4) {
    const a = base64Value(clean.charCodeAt(index));
    const b = base64Value(clean.charCodeAt(index + 1));
    const thirdChar = clean.charCodeAt(index + 2);
    const fourthChar = clean.charCodeAt(index + 3);
    const c = thirdChar === 61 ? 0 : base64Value(thirdChar);
    const d = fourthChar === 61 ? 0 : base64Value(fourthChar);
    if (offset < bytes.length) {
      bytes[offset] = (a << 2) | (b >> 4);
      offset += 1;
    }
    if (offset < bytes.length) {
      bytes[offset] = ((b & 0x0f) << 4) | (c >> 2);
      offset += 1;
    }
    if (offset < bytes.length) {
      bytes[offset] = ((c & 0x03) << 6) | d;
      offset += 1;
    }
  }
  return bytes;
}

function base64Value(code: number): number {
  const value = code < 128 ? BASE64_LOOKUP[code]! : -1;
  if (value < 0) {
    throw new TypeError('base64 格式不正确。');
  }
  return value;
}

const SHA256_INITIAL = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function processSha256Block(data: Uint8Array, offset: number, hash: Uint32Array, schedule: Uint32Array): void {
  for (let index = 0; index < 16; index += 1) {
    const position = offset + index * 4;
    schedule[index] =
      ((data[position]! << 24) |
        (data[position + 1]! << 16) |
        (data[position + 2]! << 8) |
        data[position + 3]!) >>>
      0;
  }
  for (let index = 16; index < 64; index += 1) {
    const previous15 = schedule[index - 15]!;
    const previous2 = schedule[index - 2]!;
    const sigma0 = rotateRight(previous15, 7) ^ rotateRight(previous15, 18) ^ (previous15 >>> 3);
    const sigma1 = rotateRight(previous2, 17) ^ rotateRight(previous2, 19) ^ (previous2 >>> 10);
    schedule[index] = (schedule[index - 16]! + sigma0 + schedule[index - 7]! + sigma1) >>> 0;
  }

  let a = hash[0]!;
  let b = hash[1]!;
  let c = hash[2]!;
  let d = hash[3]!;
  let e = hash[4]!;
  let f = hash[5]!;
  let g = hash[6]!;
  let h = hash[7]!;

  for (let index = 0; index < 64; index += 1) {
    const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
    const choice = (e & f) ^ (~e & g);
    const temp1 = (h + sum1 + choice + SHA256_K[index]! + schedule[index]!) >>> 0;
    const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
    const majority = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (sum0 + majority) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  hash[0] = (hash[0]! + a) >>> 0;
  hash[1] = (hash[1]! + b) >>> 0;
  hash[2] = (hash[2]! + c) >>> 0;
  hash[3] = (hash[3]! + d) >>> 0;
  hash[4] = (hash[4]! + e) >>> 0;
  hash[5] = (hash[5]! + f) >>> 0;
  hash[6] = (hash[6]! + g) >>> 0;
  hash[7] = (hash[7]! + h) >>> 0;
}

/** 标准 SHA-256，返回小写十六进制。 */
export function sha256Hex(bytes: Uint8Array): string {
  const hash = new Uint32Array(SHA256_INITIAL);
  const schedule = new Uint32Array(64);
  const fullBlocks = Math.floor(bytes.length / 64);
  for (let block = 0; block < fullBlocks; block += 1) {
    processSha256Block(bytes, block * 64, hash, schedule);
  }

  const remainder = bytes.length % 64;
  const tail = new Uint8Array(remainder < 56 ? 64 : 128);
  tail.set(bytes.subarray(fullBlocks * 64));
  tail[remainder] = 0x80;
  const view = new DataView(tail.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(tail.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(tail.length - 4, bitLength >>> 0);
  for (let block = 0; block < tail.length / 64; block += 1) {
    processSha256Block(tail, block * 64, hash, schedule);
  }

  let output = '';
  for (const value of hash) {
    output += value.toString(16).padStart(8, '0');
  }
  return output;
}
