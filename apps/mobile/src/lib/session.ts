import type { Role, User } from '@factory-cloud-datasnyc/shared';

export interface StoredSession {
  token: string;
  user: User;
}

const ROLES: readonly string[] = ['editor', 'viewer'];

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
  return { token: candidate.token, user: candidate.user };
}

export function serializeSession(session: StoredSession): string {
  const role: Role = session.user.role;
  return JSON.stringify({
    token: session.token,
    user: {
      id: session.user.id,
      displayName: session.user.displayName,
      role,
    },
  });
}