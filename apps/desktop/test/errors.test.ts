import { describe, expect, it } from 'vitest';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { asApiError, describeInsufficientStock, fieldOfError } from '../src/lib/errors';

describe('错误归一与 409 明细', () => {
  it('服务端 details 齐全时直接采用并算出差额', () => {
    const error = new ApiError('INSUFFICIENT_STOCK', '结存不足，操作已回滚。', {
      details: {
        materialName: '钢丝2.0',
        quantityBalance: '5.000',
        weightBalance: '0.750',
        changeQuantity: '10.000',
        changeWeight: '0.500',
        insufficient: ['quantity']
      }
    });
    const info = describeInsufficientStock(error, {
      materialName: '备用名',
      quantity: '1.000',
      weightKg: '1.000',
      direction: 'out'
    });
    expect(info).toMatchObject({
      materialName: '钢丝2.0',
      availableQuantity: '5.000',
      availableWeightKg: '0.750',
      quantity: '10.000',
      weightKg: '0.500',
      quantityBad: true,
      weightBad: false,
      gapQuantity: '5.000',
      gapWeightKg: '0.000'
    });
  });

  it('details 缺失时按提交值与可用结存推算不足项', () => {
    const error = new ApiError('INSUFFICIENT_STOCK', '结存不足。', {
      details: { availableQuantity: '5.000', availableWeightKg: '0.750' }
    });
    const info = describeInsufficientStock(error, {
      materialName: '钢丝2.0',
      quantity: '4.000',
      weightKg: '1.250',
      direction: 'out'
    });
    expect(info.quantityBad).toBe(false);
    expect(info.weightBad).toBe(true);
    expect(info.gapQuantity).toBe('0.000');
    expect(info.gapWeightKg).toBe('0.500');
  });

  it('#7-2 真实接口：quantityBalance 是操作后结存（可为负），可用量按「操作后 + 本次」反推', () => {
    const error = new ApiError('INSUFFICIENT_STOCK', '操作后结存小于 0，已回滚。', {
      details: {
        materialId: 'm-1',
        materialName: '钢丝2.0',
        quantityBalance: '-5.000',
        weightBalance: '0.750',
        items: [{ materialId: 'm-1', materialName: '钢丝2.0' }]
      }
    });
    const info = describeInsufficientStock(error, {
      materialName: '钢丝2.0',
      quantity: '10.000',
      weightKg: '0.500',
      direction: 'out'
    });
    expect(info.availableQuantity).toBe('5.000');
    expect(info.availableWeightKg).toBe('1.250');
    expect(info.quantityBad).toBe(true);
    expect(info.weightBad).toBe(false);
    expect(info.gapQuantity).toBe('5.000');
    expect(info.gapWeightKg).toBe('0.000');
  });

  it('非 ApiError 归一为 INTERNAL_ERROR', () => {
    expect(asApiError(new Error('boom')).code).toBe('INTERNAL_ERROR');
    expect(asApiError(new Error('boom')).message).toBe('boom');
  });

  it('读取字段定位信息', () => {
    const error = new ApiError('VALIDATION_ERROR', '数量必须大于 0。', {
      details: { field: 'quantity' }
    });
    expect(fieldOfError(error)).toBe('quantity');
    expect(fieldOfError(new ApiError('INTERNAL_ERROR', 'x'))).toBeNull();
  });
});