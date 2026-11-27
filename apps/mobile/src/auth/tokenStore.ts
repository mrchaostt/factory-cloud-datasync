import * as SecureStore from 'expo-secure-store';
import type { StoredSession } from '../lib/session';
import { parseStoredSession, serializeSession } from '../lib/session';

const SESSION_KEY = 'factorycloud.mobile.session';

let memorySession: StoredSession | null = null;
let secureStoreAvailable: boolean | null = null;

async function canUseSecureStore(): Promise<boolean> {
  if (secureStoreAvailable !== null) {
    return secureStoreAvailable;
  }
  try {
    secureStoreAvailable = await SecureStore.isAvailableAsync();
  } catch {
    secureStoreAvailable = false;
  }
  return secureStoreAvailable;
}

export interface LoadStoredSessionResult {
  session: StoredSession | null;
  /** false 表示只能留在内存，App 重启后需要重新登录 */
  persistent: boolean;
}

export async function loadStoredSession(): Promise<LoadStoredSessionResult> {
  if (memorySession !== null) {
    return { session: memorySession, persistent: await canUseSecureStore() };
  }
  if (!(await canUseSecureStore())) {
    return { session: null, persistent: false };
  }
  try {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    const session = parseStoredSession(raw);
    memorySession = session;
    return { session, persistent: true };
  } catch {
    secureStoreAvailable = false;
    return { session: null, persistent: false };
  }
}

export async function saveStoredSession(session: StoredSession): Promise<boolean> {
  memorySession = session;
  if (!(await canUseSecureStore())) {
    return false;
  }
  try {
    await SecureStore.setItemAsync(SESSION_KEY, serializeSession(session));
    return true;
  } catch {
    secureStoreAvailable = false;
    return false;
  }
}

export async function clearStoredSession(): Promise<void> {
  memorySession = null;
  if (!(await canUseSecureStore())) {
    return;
  }
  try {
    await SecureStore.deleteItemAsync(SESSION_KEY);
  } catch {
    // 安全存储已不可用：内存已清空，磁盘残留也无法再被本 App 读取
  }
}