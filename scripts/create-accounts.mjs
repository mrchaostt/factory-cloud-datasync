import { runCli } from './lib/cli.mjs';
import { hashPassword, PASSWORD_MIN_LENGTH } from './lib/password.mjs';
import { withClient } from './lib/pg.mjs';

/** 每个角色对应一组环境变量；用户名/密码/显示名一律不硬编码。旧变量名保留兼容。 */
export const ACCOUNT_ENV = {
  admin: {
    username: 'ADMIN_USERNAME',
    password: 'ADMIN_PASSWORD',
    displayName: 'ADMIN_DISPLAY_NAME',
    legacyUsername: 'VIEWER_USERNAME',
    legacyPassword: 'VIEWER_PASSWORD',
    legacyDisplayName: 'VIEWER_DISPLAY_NAME',
  },
  logger: {
    username: 'LOGGER_USERNAME',
    password: 'LOGGER_PASSWORD',
    displayName: 'LOGGER_DISPLAY_NAME',
    legacyUsername: 'EDITOR_USERNAME',
    legacyPassword: 'EDITOR_PASSWORD',
    legacyDisplayName: 'EDITOR_DISPLAY_NAME',
  },
};

/** 新变量优先；未设置时回退旧变量名（VIEWER_* / EDITOR_*）。 */
function readEnvValue(env, key, legacyKey) {
  const value = env[key];
  if (value !== undefined && value !== '') {
    return value;
  }
  return env[legacyKey];
}

export function readAccountsFromEnv(env = process.env) {
  const accounts = Object.entries(ACCOUNT_ENV).map(([role, keys]) => {
    const username = (readEnvValue(env, keys.username, keys.legacyUsername) ?? '').trim();
    const password = readEnvValue(env, keys.password, keys.legacyPassword) ?? '';
    const displayName =
      (readEnvValue(env, keys.displayName, keys.legacyDisplayName) ?? '').trim() || username;
    if (username === '') {
      throw new Error(
        `缺少环境变量 ${keys.username}（或旧变量 ${keys.legacyUsername}，${role} 账号用户名）。`,
      );
    }
    if (username.length > 50) {
      throw new Error(`${keys.username} 不能超过 50 个字符。`);
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      throw new Error(`${keys.password} 至少 ${PASSWORD_MIN_LENGTH} 位。`);
    }
    if (displayName.length > 50) {
      throw new Error(`${keys.displayName} 不能超过 50 个字符。`);
    }
    return { role, username, password, displayName };
  });

  const usernames = new Set();
  for (const account of accounts) {
    if (usernames.has(account.username)) {
      throw new Error(`admin 与 logger 的用户名不能重复：${account.username}`);
    }
    usernames.add(account.username);
  }
  return accounts;
}

export async function createAccounts({ env = process.env, log = console.log } = {}) {
  const accounts = readAccountsFromEnv(env);
  return withClient(async (client) => {
    const results = [];
    for (const account of accounts) {
      const passwordHash = await hashPassword(account.password);
      const query = await client.query(
        `INSERT INTO users (username, password_hash, display_name, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (username) WHERE deleted_at IS NULL DO NOTHING
         RETURNING username`,
        [account.username, passwordHash, account.displayName, account.role],
      );
      const created = (query.rowCount ?? 0) > 0;
      results.push({ role: account.role, username: account.username, created });
      log(`create-accounts: ${account.username}（${account.role}）${created ? '已创建' : '已存在，跳过（改密码请用 reset-password）'}`);
    }
    return results;
  }, env);
}

async function main() {
  await createAccounts();
}

runCli(import.meta.url, 'create-accounts', main);
