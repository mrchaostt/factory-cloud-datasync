/**
 * material-api 的数据访问层：所有 SQL 都在这里显式拼装。
 *
 * ExecutePGSql 只接受整条 SQL 文本（无占位符绑定），因此入参一律经 literal() 转成
 * PostgreSQL 字面量：字符串用 E'' 并把反斜杠与单引号转义，数字只接受整数。
 * 业务入参在 index.js 已按 packages/shared 的口径校验过（uuid/十进制/日期/枚举），
 * 这里再做一次格式断言，避免把未校验的值拼进 SQL。
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_PATTERN = /^\d{1,15}(\.\d{1,3})?$/;

/** 字符串字面量：E'' 同时兼容 standard_conforming_strings 开/关两种服务端设置。 */
export function literal(value) {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new TypeError(`SQL 数字字面量只支持整数，收到 ${value}`);
    }
    return String(value);
  }
  if (typeof value !== 'string') {
    throw new TypeError(`不支持的 SQL 字面量类型：${typeof value}`);
  }
  return `E'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

export function uuidLiteral(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new TypeError(`非法 uuid：${String(value)}`);
  }
  return `${literal(value)}::uuid`;
}

export function dateLiteral(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new TypeError(`非法日期：${String(value)}`);
  }
  return `${literal(value)}::date`;
}

export function numericLiteral(value) {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    throw new TypeError(`非法十进制字符串：${String(value)}`);
  }
  return `${value}::numeric`;
}

export function jsonLiteral(value) {
  return `${literal(JSON.stringify(value))}::jsonb`;
}

// numeric 全链路字符串；时间统一压成 UTC ISO 串（与旧实现 JS Date#toISOString 输出一致）
const MOVEMENT_COLUMNS = `m.id,
       m.direction,
       to_char(m.occurred_on, 'YYYY-MM-DD') as occurred_on,
       m.material_id,
       m.material_name,
       m.quantity::numeric(18,3)::text as quantity,
       m.weight_kg::numeric(18,3)::text as weight_kg,
       m.created_by,
       coalesce(created_user.display_name, '') as created_by_name,
       m.updated_by,
       coalesce(updated_user.display_name, '') as updated_by_name,
       to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
       to_char(m.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at`;

const MOVEMENT_JOINS = `left join users created_user on created_user.id = m.created_by
       left join users updated_user on updated_user.id = m.updated_by`;

export function createStore(db) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('createStore 需要一个带 query(sql) 方法的执行器。');
  }

  async function query(sql) {
    return db.query(sql);
  }

  return {
    async ping() {
      const { rows } = await query('select 1 as ok');
      return rows.length > 0;
    },

    async findActiveUser(userId) {
      const { rows } = await query(
        `select id, display_name, role, enabled from users where id = ${uuidLiteral(userId)}`,
      );
      return rows[0] ?? null;
    },

    async findUserForLogin(username) {
      const { rows } = await query(
        `select id, password_hash, display_name, role, enabled
           from users
          where username = ${literal(username)}`,
      );
      return rows[0] ?? null;
    },

    async listMovements({ keyword, direction, from, to, page, pageSize }) {
      const conditions = ['m.deleted_at is null'];
      if (keyword !== '') {
        conditions.push(`position(lower(${literal(keyword)}) in lower(m.material_name)) > 0`);
      }
      if (direction !== undefined) {
        conditions.push(`m.direction = ${literal(direction)}`);
      }
      if (from !== undefined) {
        conditions.push(`m.occurred_on >= ${dateLiteral(from)}`);
      }
      if (to !== undefined) {
        conditions.push(`m.occurred_on <= ${dateLiteral(to)}`);
      }
      const whereSql = conditions.join(' and ');

      const countResult = await query(`select count(*)::int as total from movements m where ${whereSql}`);
      const offset = (page - 1) * pageSize;
      const listResult = await query(
        `select ${MOVEMENT_COLUMNS}
           from movements m
           ${MOVEMENT_JOINS}
          where ${whereSql}
          order by m.occurred_on desc, m.id desc
          limit ${literal(pageSize)} offset ${literal(offset)}`,
      );
      return { total: countResult.rows[0]?.total ?? 0, items: listResult.rows };
    },

    async listStock({ keyword, page, pageSize }) {
      let keywordClause = '';
      if (keyword !== '') {
        keywordClause = `and position(lower(${literal(keyword)}) in lower(mat.name)) > 0`;
      }

      const countResult = await query(
        `select count(*)::int as total
           from (
             select m.material_id
               from movements m
               join materials mat on mat.id = m.material_id
              where m.deleted_at is null ${keywordClause}
              group by m.material_id
           ) grouped`,
      );
      const offset = (page - 1) * pageSize;
      const listResult = await query(
        `select m.material_id,
                mat.name as material_name,
                sum(case when m.direction = 'in' then m.quantity else 0 end)::numeric(18,3)::text as in_qty,
                sum(case when m.direction = 'in' then m.weight_kg else 0 end)::numeric(18,3)::text as in_weight,
                sum(case when m.direction = 'out' then m.quantity else 0 end)::numeric(18,3)::text as out_qty,
                sum(case when m.direction = 'out' then m.weight_kg else 0 end)::numeric(18,3)::text as out_weight,
                sum(case when m.direction = 'in' then m.quantity else -m.quantity end)::numeric(18,3)::text as balance_qty,
                sum(case when m.direction = 'in' then m.weight_kg else -m.weight_kg end)::numeric(18,3)::text as balance_weight
           from movements m
           join materials mat on mat.id = m.material_id
          where m.deleted_at is null ${keywordClause}
          group by m.material_id, mat.name
          order by mat.name asc, m.material_id asc
          limit ${literal(pageSize)} offset ${literal(offset)}`,
      );
      return { total: countResult.rows[0]?.total ?? 0, items: listResult.rows };
    },

    async statsToday() {
      const { rows } = await query(
        `select (now() at time zone 'Asia/Shanghai')::date::text as date,
                count(*) filter (where direction = 'in')::int as in_count,
                coalesce(sum(quantity) filter (where direction = 'in'), 0)::numeric(18,3)::text as in_qty,
                coalesce(sum(weight_kg) filter (where direction = 'in'), 0)::numeric(18,3)::text as in_weight,
                count(*) filter (where direction = 'out')::int as out_count,
                coalesce(sum(quantity) filter (where direction = 'out'), 0)::numeric(18,3)::text as out_qty,
                coalesce(sum(weight_kg) filter (where direction = 'out'), 0)::numeric(18,3)::text as out_weight
           from movements
          where deleted_at is null
            and occurred_on = (now() at time zone 'Asia/Shanghai')::date`,
      );
      return rows[0];
    },

    async listMaterials(keyword) {
      const { rows } = await query(
        keyword === ''
          ? 'select id, name from materials order by name asc, id asc'
          : `select id, name
               from materials
              where position(lower(${literal(keyword)}) in lower(name)) > 0
              order by name asc, id asc`,
      );
      return rows;
    },

    async createMaterial(name) {
      // ExecutePGSql 只回传 SELECT 的结果（INSERT ... RETURNING 的 Rows 为 null），
      // 因此用 data-modifying CTE 套一层 SELECT；冲突时子查询为 null，由上层报 400。
      const { rows } = await query(
        `with inserted as (
           insert into materials (name)
           values (${literal(name)})
           on conflict (name) do nothing
           returning id, name
         )
         select (select jsonb_build_object('id', id, 'name', name) from inserted) as result`,
      );
      return rows[0]?.result ?? null;
    },

    async quickMaterials(direction) {
      // 冷启动兜底：实时频次（未删除流水）优先，不足 10 条时用 material_quick_seed 按 rank 补齐。
      // 兜底只取 materials 里真实存在的同名物料，保证 chips 带可用的 material_id。
      const { rows } = await query(
        `with live as (
           select m.material_id as id,
                  mat.name as name,
                  row_number() over (
                    order by count(*) desc, max(m.occurred_on) desc, mat.name asc, m.material_id asc
                  ) as ord
             from movements m
             join materials mat on mat.id = m.material_id
            where m.deleted_at is null and m.direction = ${literal(direction)}
            group by m.material_id, mat.name
         ), seed as (
           select mat.id as id, mat.name as name, s.rank as ord
             from material_quick_seed s
             join materials mat on mat.name = s.material_name
            where s.direction = ${literal(direction)}
         ), merged as (
           select id, name, ord, 0 as source from live
           union all
           select seed.id, seed.name, seed.ord, 1 as source
             from seed
            where not exists (select 1 from live where live.id = seed.id or live.name = seed.name)
         )
         select id, name
           from merged
          order by source, ord
          limit 10`,
      );
      return rows;
    },

    /** §6 写事务：整条写路径＝一次 ExecutePGSql 调用内的 apply_movement()，单事务、可回滚。 */
    async applyMovement(payload) {
      const { rows } = await query(`select apply_movement(${jsonLiteral(payload)}) as result`);
      return rows[0]?.result ?? null;
    },
  };
}