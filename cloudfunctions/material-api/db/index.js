import { createExecutePgsqlFromEnv } from './execute-pgsql.js';
import { createStore } from './store.js';

/** 默认数据访问层：TC3 调 ExecutePGSql（运行时临时凭据），测试可注入自己的执行器。 */
export function createDefaultStore(env = process.env) {
  return createStore(createExecutePgsqlFromEnv(env));
}

export { createStore };