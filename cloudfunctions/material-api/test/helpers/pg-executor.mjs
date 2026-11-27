import { normalizeRows, SqlError, parseExecuteSqlError } from '../../db/execute-pgsql.js';
import { createStore } from '../../db/store.js';

/**
 * 集成测试用的执行器：直接跑在嵌入式 PostgreSQL 上，但按 ExecutePGSql 的口径回填结果
 * （列名 + 列类型 + 字符串化的值），确保生产侧的 normalizeRows 与错误映射同样被覆盖。
 */

// pg 结果字段 OID → ExecutePGSql ColumnTypes 里的类型名
const TYPE_NAMES = {
  16: 'bool',
  20: 'int8',
  21: 'int2',
  23: 'int4',
  25: 'text',
  1043: 'varchar',
  1082: 'date',
  1114: 'timestamp',
  1184: 'timestamptz',
  1700: 'numeric',
  2950: 'uuid',
  114: 'json',
  3802: 'jsonb',
};

export function createPgExecutor(client) {
  return {
    async query(sql) {
      let result;
      try {
        result = await client.query(sql);
      } catch (error) {
        if (error && typeof error.code === 'string') {
          // 平台把 SQLSTATE 写在错误消息里；这里还原成同一个 SqlError，走同一套映射
          const parsed = parseExecuteSqlError('FailedOperation.PGExecuteSqlError', error.message);
          throw new SqlError(error.message, {
            sqlstate: error.code,
            platformCode: 'FailedOperation.PGExecuteSqlError',
            payload: parsed.payload,
            cause: error,
          });
        }
        throw error;
      }
      const columns = result.fields.map((field) => field.name);
      const columnTypes = result.fields.map((field) => TYPE_NAMES[field.dataTypeID] ?? 'text');
      const rawRows = result.rows.map((row) => columns.map((column) => row[column]));
      return {
        rows: normalizeRows(columns, columnTypes, rawRows),
        affectedRows: result.rowCount ?? 0,
        executionTimeMs: null,
        requestId: null,
      };
    },
  };
}

export function createPgStore(client) {
  return createStore(createPgExecutor(client));
}