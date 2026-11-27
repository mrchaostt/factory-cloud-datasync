import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import pg from 'pg';

const { Client } = pg;

const REQUIRED_ENV = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD'];

/** 数据库连接参数只从环境变量读取，禁止硬编码 */
export function dbConfigFromEnv(env = process.env) {
  const missing = REQUIRED_ENV.filter((key) => !(env[key] ?? '').trim());
  if (missing.length > 0) {
    throw new Error(`缺少数据库环境变量：${missing.join(', ')}`);
  }
  const port = Number(env.PGPORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('PGPORT 必须是 1~65535 的整数。');
  }
  return {
    host: env.PGHOST,
    port,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
  };
}

export async function withClient(callback, env = process.env) {
  const client = new Client(dbConfigFromEnv(env));
  await client.connect();
  try {
    return await callback(client);
  } finally {
    await client.end();
  }
}

/** 按文件名顺序执行目录内全部 .sql 迁移 */
export async function applyMigrations(client, migrationsDir) {
  const files = (await readdir(migrationsDir))
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    throw new Error(`迁移目录为空：${migrationsDir}`);
  }
  for (const file of files) {
    await client.query(await readFile(join(migrationsDir, file), 'utf8'));
  }
  return files;
}