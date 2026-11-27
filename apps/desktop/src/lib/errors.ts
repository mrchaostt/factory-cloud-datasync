import { ApiError, isApiError, type Direction } from '@factory-cloud-datasnyc/shared';
import {
  addDecimal,
  clampBalance,
  clampGap,
  compareDecimal,
  normalizeDecimal,
  normalizeSignedDecimal,
  subtractDecimal
} from './decimal';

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

export interface InsufficientStockFallback {
  materialName: string;
  quantity: string;
  weightKg: string;
  direction: Direction;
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

function readDecimalOrUndefined(details: Record<string, unknown>, keys: string[]): string | undefined {
  const raw = readString(details, keys);
  return raw === undefined ? undefined : (normalizeSignedDecimal(raw) ?? undefined);
}

/**
 * 409 明细归一：
 * - 原型口径：quantityBalance 是「可用结存」，并带 changeQuantity / insufficient；
 * - #7-2 真实接口：quantityBalance 是事务回滚前的「操作后结存」（可能为负），
 *   可用结存需按「操作后 + 本次出库量」反推（仅出库会触发 409）。
 * 缺失的差额由提交值与可用量精确相减得出，不使用浮点。
 */
export function describeInsufficientStock(
  error: ApiError,
  fallback: InsufficientStockFallback
): InsufficientStockInfo {
  const details = error.details;
  const materialName = readString(details, ['materialName', 'name']) ?? fallback.materialName;
  const changeQuantity = readDecimal(details, ['changeQuantity', 'quantity'], fallback.quantity);
  const changeWeight = readDecimal(details, ['changeWeight', 'weightKg'], fallback.weightKg);

  const currentQuantity = readDecimalOrUndefined(details, ['quantityBalance']);
  const currentWeight = readDecimalOrUndefined(details, ['weightBalance']);
  const explicitQuantity = readDecimalOrUndefined(details, ['availableQuantity', 'availableQty']);
  const explicitWeight = readDecimalOrUndefined(details, ['availableWeightKg', 'availableWeight']);
  const prototypeSemantics =
    readString(details, ['changeQuantity', 'attemptedQuantityBalance', 'attemptedWeightBalance']) !==
      undefined || Array.isArray(details.insufficient);

  const resolveAvailable = (
    current: string | undefined,
    explicit: string | undefined,
    change: string
  ): string => {
    if (explicit !== undefined) {
      return explicit;
    }
    if (current === undefined) {
      return '0.000';
    }
    if (prototypeSemantics || fallback.direction !== 'out') {
      return clampBalance(current);
    }
    // 真实接口给的是操作后结存：可用 = 操作后 + 本次出库量
    return clampBalance(addDecimal(current, change));
  };

  const availableQuantity = resolveAvailable(currentQuantity, explicitQuantity, changeQuantity);
  const availableWeightKg = resolveAvailable(currentWeight, explicitWeight, changeWeight);

  const rawInsufficient = details.insufficient;
  const insufficient = Array.isArray(rawInsufficient)
    ? rawInsufficient.filter((item): item is string => typeof item === 'string')
    : [];

  const quantityExceeds = (compareDecimal(changeQuantity, availableQuantity) ?? 0) > 0;
  const weightExceeds = (compareDecimal(changeWeight, availableWeightKg) ?? 0) > 0;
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
    quantity: changeQuantity,
    weightKg: changeWeight,
    quantityBad,
    weightBad,
    gapQuantity: clampGap(subtractDecimal(changeQuantity, availableQuantity)),
    gapWeightKg: clampGap(subtractDecimal(changeWeight, availableWeightKg))
  };
}

export function fieldOfError(error: ApiError): string | null {
  const field = error.details.field;
  return typeof field === 'string' ? field : null;
}