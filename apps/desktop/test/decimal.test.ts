import { describe, expect, it } from 'vitest';
import {
  addDecimal,
  clampBalance,
  clampGap,
  compareDecimal,
  fromUnits,
  normalizeDecimal,
  normalizeSignedDecimal,
  subtractDecimal,
  toUnits
} from '../src/lib/decimal';

describe('decimal（BigInt 定点，3 位小数）', () => {
  it('规范化输入并补齐 3 位小数', () => {
    expect(normalizeDecimal('12')).toBe('12.000');
    expect(normalizeDecimal('12.5')).toBe('12.500');
    expect(normalizeDecimal('  0.75 ')).toBe('0.750');
    expect(normalizeDecimal('000.5')).toBe('0.500');
    expect(normalizeDecimal('0')).toBe('0.000');
  });

  it('拒绝浮点写法与超过 3 位小数', () => {
    expect(normalizeDecimal('1.2345')).toBeNull();
    expect(normalizeDecimal('1e3')).toBeNull();
    expect(normalizeDecimal('-1')).toBeNull();
    expect(normalizeDecimal('')).toBeNull();
  });

  it('加减与比较不经过浮点', () => {
    expect(addDecimal('0.100', '0.200')).toBe('0.300');
    expect(subtractDecimal('5.000', '0.750')).toBe('4.250');
    expect(subtractDecimal('60.000', '61.000')).toBe('-1.000');
    expect(compareDecimal('12.500', '12.500')).toBe(0);
    expect(compareDecimal('12.500', '12.501')).toBe(-1);
    expect(compareDecimal('0.000', '0.001')).toBe(-1);
    expect(addDecimal('123456789012345.678', '0.001')).toBe('123456789012345.679');
  });

  it('支持带符号的展示运算（服务端操作后结存可能为负）', () => {
    expect(normalizeSignedDecimal('-5.000')).toBe('-5.000');
    expect(normalizeSignedDecimal('-0.000')).toBe('0.000');
    expect(normalizeSignedDecimal('5')).toBe('5.000');
    expect(toUnits('-5.000')).toBe(-5000n);
    expect(addDecimal('-5.000', '10.000')).toBe('5.000');
    expect(compareDecimal('-1.000', '0.000')).toBe(-1);
  });

  it('大整数往返仍精确', () => {
    expect(fromUnits(123456789012345678n)).toBe('123456789012345.678');
    expect(toUnits('123456789012345.678')).toBe(123456789012345678n);
  });

  it('展示用差额/结存不为负', () => {
    expect(clampGap('-1.000')).toBe('0.000');
    expect(clampGap('2.000')).toBe('2.000');
    expect(clampBalance('-0.001')).toBe('0.000');
    expect(clampBalance('7.500')).toBe('7.500');
  });
});