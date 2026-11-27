import { ApiError, isApiError } from '@factory-cloud-datasnyc/shared';
import { clampGap, compareDecimal, normalizeDecimal, subtractDecimal } from './decimal';

export function asApiError(error: unknown): ApiError {
  if (isApiError(error)) {
    return error;
  }
  return new ApiError('INTERNAL_ERROR', error instanceof Error ? error.message : '操作失败，请稍后重试。');
}

export const WRITE_ERROR_TITLES: Record<string, string> = {
  NETWORK_ERROR: '网络不可用，记录未保存',
  UNAUTHORIZED: '登录已过期',
  TIMEOUT: '请求超时，结果未知',
  VALIDATION_ERROR: '请检查填写内容',
  FORBIDDEN: '没有新建物料的权限',
  NOT_FOUND: '记录不存在或已删除',
  INSUFFICIENT_STOCK: '结存不足，保存已取消',
  INTERNAL_ERROR: '服务异常，记录未保存'
};

export interface InsufficientStockInfo {
  materialName: string;
  availableQuantity: string;
  availableWeightKg: string;
  quantity: string;
  weightKg: string;
  quantityBad: boolean;
  weightBad: boolean;
  gapQuantity: string;
  gapWeightKg: string;
}

function readString(details: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = details[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }
  return undefined;
}

function readDecimal(details: Record<string, unknown>, keys: string[], fallback: string): string {
  const raw = readString(details, keys);
  return (raw !== undefined ? normalizeDecimal(raw) : null) ?? fallback;
}

/**
 * 409 明细归一：兼容服务端 details 的常见命名（quantityBalance / availableQuantity 等），
 * 缺失的差额由提交值与可用量精确相减得出，不使用浮点。
 */
export function describeInsufficientStock(
  error: ApiError,
  fallback: { materialName: string; quantity: string; weightKg: string }
): InsufficientStockInfo {
  const details = error.details;
  const materialName = readString(details, ['materialName', 'name']) ?? fallback.materialName;
  const availableQuantity = readDecimal(details, ['quantityBalance', 'availableQuantity', 'availableQty'], '0.000');
  const availableWeightKg = readDecimal(details, ['weightBalance', 'availableWeightKg', 'availableWeight'], '0.000');
  const quantity = readDecimal(details, ['changeQuantity', 'quantity'], fallback.quantity);
  const weightKg = readDecimal(details, ['changeWeight', 'weightKg'], fallback.weightKg);

  const rawInsufficient = details.insufficient;
  const insufficient = Array.isArray(rawInsufficient)
    ? rawInsufficient.filter((item): item is string => typeof item === 'string')
    : [];

  const quantityExceeds = (compareDecimal(quantity, availableQuantity) ?? 0) > 0;
  const weightExceeds = (compareDecimal(weightKg, availableWeightKg) ?? 0) > 0;
  const quantityBad = insufficient.length
    ? insufficient.includes('quantity')
    : quantityExceeds;
  const weightBad = insufficient.length
    ? insufficient.some((item) => item === 'weight' || item === 'weightKg')
    : weightExceeds;

  return {
    materialName,
    availableQuantity,
    availableWeightKg,
    quantity,
    weightKg,
    quantityBad,
    weightBad,
    gapQuantity: clampGap(subtractDecimal(quantity, availableQuantity)),
    gapWeightKg: clampGap(subtractDecimal(weightKg, availableWeightKg))
  };
}

export function fieldOfError(error: ApiError): string | null {
  const field = error.details.field;
  return typeof field === 'string' ? field : null;
}