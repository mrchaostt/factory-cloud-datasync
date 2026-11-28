/**
 * dec —— 十进制字符串运算（定点 3 位，BigInt 实现）
 * 职责：数量/重量的解析、加法、比较与格式化，全程不使用浮点数运算。
 * 入参/出参一律为十进制字符串（如 "12.500"）或 BigInt 最小单位（1e-3）。
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const FACTOR = 1000n;
  const PATTERN = /^(\d{1,15})(?:\.(\d{1,3}))?$/;

  /** "12.5" -> 12500n；非法返回 null */
  function parse(value) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    const m = PATTERN.exec(text);
    if (!m) return null;
    const frac = (m[2] || '') + '000';
    return BigInt(m[1]) * FACTOR + BigInt(frac.slice(0, 3));
  }

  /** 12500n -> "12.500" */
  function format(units) {
    const negative = units < 0n;
    const abs = negative ? -units : units;
    const int = abs / FACTOR;
    const frac = abs % FACTOR;
    return (negative ? '-' : '') + int.toString() + '.' + frac.toString().padStart(3, '0');
  }

  /** "120.000" -> "120"；"0.000" -> "0"；"-5.000" -> "-5" */
  function formatInt(value) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    if (!text) return '0';
    const m = /^(-?)(\d+)(?:\.\d+)?$/.exec(text);
    if (!m) return text;
    const intPart = m[2].replace(/^0+(?=\d)/, '');
    return (m[1] && intPart !== '0' ? '-' : '') + intPart;
  }

  /** 归一化为 3 位小数字符串；非法返回 null */
  function normalize(value) {
    const units = parse(value);
    return units === null ? null : format(units);
  }

  function isValid(value) {
    return parse(value) !== null;
  }

  function isPositive(value) {
    const units = parse(value);
    return units !== null && units > 0n;
  }

  function add(a, b) {
    return parse(a) + parse(b);
  }

  function sub(a, b) {
    return parse(a) - parse(b);
  }

  function units(value) {
    return parse(value) || 0n;
  }

  P.dec = {
    ZERO: 0n,
    parse: parse,
    format: format,
    formatInt: formatInt,
    formatQuantity: formatInt,
    normalize: normalize,
    isValid: isValid,
    isPositive: isPositive,
    add: add,
    sub: sub,
    units: units
  };
})(window.Proto);