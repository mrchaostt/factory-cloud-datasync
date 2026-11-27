import { ApiError, isApiError } from '@factory-cloud-datasnyc/shared';

export function toApiError(error: unknown): ApiError {
  if (isApiError(error)) {
    return error;
  }
  return new ApiError('INTERNAL_ERROR', '发生未知错误，请稍后重试。', { cause: error });
}

export interface ErrorNotice {
  title: string;
  message: string;
  action: 'relogin' | 'retry' | null;
}

/** 统一错误码 → 手机端只读界面的文案与动作 */
export function describeError(error: ApiError): ErrorNotice {
  switch (error.code) {
    case 'UNAUTHORIZED':
      return { title: '登录已过期', message: '请重新登录后再查看。', action: 'relogin' };
    case 'FORBIDDEN':
      return { title: '没有查看权限', message: '当前账号不能查看这些数据，请联系管理员。', action: null };
    case 'NETWORK_ERROR':
      return { title: '网络不可用', message: '请检查网络后重试；手机端不做离线缓存。', action: 'retry' };
    case 'TIMEOUT':
      return { title: '请求超时', message: '服务器响应超时，请稍后重试。', action: 'retry' };
    case 'VALIDATION_ERROR':
      return { title: '请求参数有误', message: error.message, action: 'retry' };
    case 'NOT_FOUND':
      return { title: '数据不存在', message: '记录可能已被删除，请刷新后重试。', action: 'retry' };
    default:
      return { title: '加载失败', message: '服务暂时不可用，请稍后重试。', action: 'retry' };
  }
}