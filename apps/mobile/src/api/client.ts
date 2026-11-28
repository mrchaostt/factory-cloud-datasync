import { ApiClient } from '@factory-cloud-datasnyc/shared';
import { API_BASE_URL, API_TIMEOUT_MS } from '../config';

/** 全 App 单例：token 由登录/登出流程统一写入 */
export const apiClient = new ApiClient({
  baseUrl: API_BASE_URL,
  clientType: 'mobile',
  timeoutMs: API_TIMEOUT_MS,
});

export function setApiToken(token: string | null): void {
  apiClient.setToken(token);
}