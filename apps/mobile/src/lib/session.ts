import type { Permission, Role, User } from '@factory-cloud-datasnyc/shared';
import { normalizePermissions } from '@factory-cloud-datasnyc/shared';

export interface StoredSession {
  token: string;
  user: User;
}

const ROLES: readonly string[] = ['boss', 'admin', 'logger'];

function isUser(value: unknown): value is User {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.displayName === 'string' &&
    typeof candidate.role === 'string' &&
    ROLES.includes(candidate.role)
  );
}

/** 存储内容可能被篡改或来自旧版本，读取时必须校验结构 */
export function parseStoredSession(raw: string | null): StoredSession | null {
  if (raw === null || raw.length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const candidate = parsed as { token?: unknown; user?: unknown };
  if (typeof candidate.token !== 'string' || candidate.token.length === 0) {
    return null;
  }
  if (!isUser(candidate.user)) {
    return null;
  }
  const stored = candidate.user as unknown as Record<string, unknown>;
  return {
    token: candidate.token,
    user: {
      id: candidate.user.id,
      ...(typeof candidate.user.username === 'string' ? { username: candidate.user.username } : {}),
      displayName: candidate.user.displayName,
      role: candidate.user.role,
      // 旧版本缓存没有 permissions 字段：按角色默认口径归一化（缺失即无附加权限）
      permissions: normalizePermissions(stored.permissions),
    },
  };
}

export function serializeSession(session: StoredSession): string {
  const role: Role = session.user.role;
  const permissions: Permission[] = normalizePermissions(session.user.permissions);
  return JSON.stringify({
    token: session.token,
    user: {
      id: session.user.id,
      displayName: session.user.displayName,
      role,
      permissions,
    },
  });
}
