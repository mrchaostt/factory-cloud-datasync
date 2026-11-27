import Constants from 'expo-constants';
import { pickApiBaseUrl } from './lib/config';

const extra = Constants.expoConfig?.extra as { apiBaseUrl?: unknown } | undefined;
const extraBaseUrl = typeof extra?.apiBaseUrl === 'string' ? extra.apiBaseUrl : undefined;

/** 优先级：EXPO_PUBLIC_API_BASE_URL > app.json extra.apiBaseUrl > 本机模拟器默认值 */
export const API_BASE_URL = pickApiBaseUrl([process.env.EXPO_PUBLIC_API_BASE_URL, extraBaseUrl]);

export { API_TIMEOUT_MS } from './lib/config';