import { describe, expect, it } from 'vitest';
import { sortMaterialsByRelevance } from '../src/lib/materials';
import { mkMaterial } from './helpers';

describe('sortMaterialsByRelevance', () => {
  it('精确 → 前缀 → 包含 → 其他，并保持名称稳定', () => {
    const items = [
      mkMaterial('m-3', '镀锌钢丝2.0A'),
      mkMaterial('m-1', '钢丝2.05'),
      mkMaterial('m-4', '钢丝1.6'),
      mkMaterial('m-2', '钢丝2.0')
    ];
    expect(sortMaterialsByRelevance(items, '钢丝2.0').map((item) => item.name)).toEqual([
      '钢丝2.0',
      '钢丝2.05',
      '镀锌钢丝2.0A',
      '钢丝1.6'
    ]);
  });

  it('空关键字保持原顺序', () => {
    const items = [mkMaterial('m-1', '钢丝2.05'), mkMaterial('m-2', '钢丝2.0')];
    expect(sortMaterialsByRelevance(items, '  ')).toBe(items);
  });
});