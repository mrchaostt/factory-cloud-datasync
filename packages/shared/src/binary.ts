/**
 * 跨端二进制工具（桌面 Electron / 手机 React Native / Node 测试共用）。
 *
 * 不依赖 Buffer 或 Web API：不同运行时能力不一致，这里用纯 JS 实现可重复的 base64 编码。
 */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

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
