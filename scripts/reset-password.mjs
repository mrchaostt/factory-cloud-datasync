import { runCli } from './lib/cli.mjs';
import { hashPassword, PASSWORD_MIN_LENGTH } from './lib/password.mjs';
import { withClient } from './lib/pg.mjs';

export function readResetFromEnv(env = process.env) {
  const username = (env.RESET_USERNAME ?? '').trim();
  const password = env.RESET_PASSWORD ?? '';
  if (username === '') {
    throw new Error('缺少环境变量 RESET_USERNAME。');
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new Error(`RESET_PASSWORD 至少 ${PASSWORD_MIN_LENGTH} 位。`);
  }
  return { username, password };
}

export async function resetPassword({ env = process.env, log = console.log } = {}) {
  const { username, password } = readResetFromEnv(env);
  const passwordHash = await hashPassword(password);
  const updated = await withClient(async (client) => {
    const query = await client.query(
      'UPDATE users SET password_hash = $2, password_updated_at = now(), token_version = token_version + 1 WHERE username = $1 AND deleted_at IS NULL RETURNING username',
      [username, passwordHash],
    );
    return query.rowCount ?? 0;
  }, env);

  if (updated === 0) {
    throw new Error(`用户名不存在：${username}`);
  }
  log(`reset-password: 已重置 ${username} 的密码。`);
  return { username };
}

async function main() {
  await resetPassword();
}

runCli(import.meta.url, 'reset-password', main);