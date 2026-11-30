import { describe, expect, it } from 'vitest';
import { shanghaiDateISO } from '../src/lib/format';

describe('shanghaiDateISO', () => {
  it('按 Asia/Shanghai 跨日：UTC 16:00 起算作次日', () => {
    expect(shanghaiDateISO(new Date('2026-11-29T15:59:59.000Z'))).toBe('2026-11-29');
    expect(shanghaiDateISO(new Date('2026-11-29T16:00:00.000Z'))).toBe('2026-11-30');
  });

  it('不随本机时区偏移（同一时刻始终返回上海日期）', () => {
    expect(shanghaiDateISO(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01-01');
    expect(shanghaiDateISO(new Date('2025-12-31T23:30:00.000Z'))).toBe('2026-01-01');
  });
});
