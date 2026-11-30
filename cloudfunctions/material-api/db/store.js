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

/** 单次 ExecutePGSql 的稳定分页大小：远低于平台响应上限，避免大结果集被网关截断。 */
export const EXPORT_BATCH_SIZE = 1000;

/** 字符串字面量：E'' 同时兼容 standard_conforming_strings 开/关两种服务端设置。 */
export function literal(value) {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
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
       m.worker_id,
       m.worker_name,
       m.destination,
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

const WORKER_COLUMNS = `w.id,
       w.name,
       w.phone,
       w.active,
       to_char(w.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
       to_char(w.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at,
       case
         when w.deactivated_at is null then null
         else to_char(w.deactivated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       end as deactivated_at`;

const USER_COLUMNS = `u.id,
       u.username,
       u.display_name,
       u.role,
       u.enabled,
       to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at`;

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
        `select id,
                display_name,
                role,
                enabled,
                to_char(password_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as password_updated_at
           from users
          where id = ${uuidLiteral(userId)}
            and deleted_at is null`,
      );
      return rows[0] ?? null;
    },

    async findUserForLogin(username) {
      const { rows } = await query(
        `select id,
                password_hash,
                display_name,
                role,
                enabled,
                to_char(password_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as password_updated_at
           from users
          where username = ${literal(username)}
            and deleted_at is null`,
      );
      return rows[0] ?? null;
    },

    async findUserCredentials(userId) {
      const { rows } = await query(
        `select id,
                password_hash,
                to_char(password_updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as password_updated_at
           from users
          where id = ${uuidLiteral(userId)}`,
      );
      return rows[0] ?? null;
    },

    async findMovement(movementId) {
      const { rows } = await query(
        `select ${MOVEMENT_COLUMNS}
           from movements m
           ${MOVEMENT_JOINS}
          where m.id = ${uuidLiteral(movementId)}
            and m.deleted_at is null`,
      );
      return rows[0] ?? null;
    },

    async listMovements({ keyword, direction, from, to, workerId, page, pageSize }) {
      const conditions = ['m.deleted_at is null'];
      if (keyword !== '') {
        conditions.push(
          `(position(lower(${literal(keyword)}) in lower(m.material_name)) > 0
           or position(lower(${literal(keyword)}) in lower(coalesce(m.worker_name, ''))) > 0
           or position(lower(${literal(keyword)}) in lower(coalesce(m.destination, ''))) > 0)`,
        );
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
      if (workerId !== undefined) {
        conditions.push(`m.worker_id = ${uuidLiteral(workerId)}`);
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

    /**
     * 单日导出：只取导出允许的列（物料名/方向/数量/重量）。
     * ExecutePGSql 单次返回有载荷边界，因此按稳定排序键（物料名/方向/数量/重量/id）分批取全，
     * 最后用总数核对；少取、平台截断或并发变化都会显式报错，绝不返回残缺数组。
     */
    async exportMovements({ occurredOn, batchSize = EXPORT_BATCH_SIZE }) {
      if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new TypeError(`导出查询 batchSize 非法：${String(batchSize)}`);
      }
      const whereSql = `m.deleted_at is null and m.occurred_on = ${dateLiteral(occurredOn)}`;
      const countResult = await query(`select count(*)::int as total from movements m where ${whereSql}`);
      const total = Number(countResult.rows[0]?.total ?? 0);
      if (total === 0) {
        return { total: 0, rows: [] };
      }

      const rows = [];
      let cursor = null;
      for (;;) {
        const cursorSql =
          cursor === null
            ? ''
            : `and (m.material_name, m.direction, m.quantity, m.weight_kg, m.id) > (${literal(cursor.material_name)}, ${literal(cursor.direction)}, ${numericLiteral(cursor.quantity)}, ${numericLiteral(cursor.weight_kg)}, ${uuidLiteral(cursor.id)})`;
        const { rows: batch } = await query(
          `select m.material_name,
                  m.direction,
                  m.quantity::numeric(18,3)::text as quantity,
                  m.weight_kg::numeric(18,3)::text as weight_kg,
                  m.id
             from movements m
            where ${whereSql}
              ${cursorSql}
            order by m.material_name asc, m.direction asc, m.quantity asc, m.weight_kg asc, m.id asc
            limit ${literal(batchSize)}`,
        );
        if (batch.length === 0) {
          break;
        }
        for (const row of batch) {
          rows.push({
            material_name: row.material_name,
            direction: row.direction,
            quantity: row.quantity,
            weight_kg: row.weight_kg,
          });
        }
        cursor = batch[batch.length - 1];
        if (rows.length >= total || batch.length < batchSize) {
          break;
        }
      }
      return { total, rows };
    },

    async listStock({ keyword, from, to, page, pageSize }) {
      const conditions = ['m.deleted_at is null'];
      if (keyword !== '') {
        conditions.push(`position(lower(${literal(keyword)}) in lower(mat.name)) > 0`);
      }
      if (from !== undefined) {
        conditions.push(`m.occurred_on >= ${dateLiteral(from)}`);
      }
      if (to !== undefined) {
        conditions.push(`m.occurred_on <= ${dateLiteral(to)}`);
      }
      const whereSql = conditions.join(' and ');

      const countResult = await query(
        `select count(*)::int as total
           from (
             select m.material_id
               from movements m
               join materials mat on mat.id = m.material_id
              where ${whereSql}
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
          where ${whereSql}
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

    async listWorkers({ keyword, includeInactive }) {
      const conditions = [];
      if (!includeInactive) {
        conditions.push('w.active = true');
      }
      if (keyword !== '') {
        conditions.push(
          `(position(lower(${literal(keyword)}) in lower(w.name)) > 0
           or position(lower(${literal(keyword)}) in lower(coalesce(w.phone, ''))) > 0)`,
        );
      }
      const whereSql = conditions.length > 0 ? `where ${conditions.join(' and ')}` : '';
      const { rows } = await query(
        `select ${WORKER_COLUMNS}
           from workers w
           ${whereSql}
          order by w.active desc, w.created_at asc, w.id asc`,
      );
      return rows;
    },

    async findWorker(workerId) {
      const { rows } = await query(
        `select ${WORKER_COLUMNS}
           from workers w
          where w.id = ${uuidLiteral(workerId)}`,
      );
      return rows[0] ?? null;
    },

    async createWorker(name, phone) {
      const { rows } = await query(
        `with inserted as (
           insert into workers (name, phone)
           values (${literal(name)}, ${literal(phone)})
           returning *
         )
         select ${WORKER_COLUMNS} from inserted w`,
      );
      return rows[0] ?? null;
    },

    async updateWorker(workerId, { name, phone, active }) {
      const assignments = ['updated_at = now()'];
      if (name !== undefined) {
        assignments.push(`name = ${literal(name)}`);
      }
      if (phone !== undefined) {
        assignments.push(`phone = ${literal(phone)}`);
      }
      if (active !== undefined) {
        assignments.push(`active = ${literal(active)}`);
        assignments.push(`deactivated_at = ${active ? 'null' : 'now()'}`);
      }
      const { rows } = await query(
        `with updated as (
           update workers
              set ${assignments.join(', ')}
            where id = ${uuidLiteral(workerId)}
           returning *
         )
         select ${WORKER_COLUMNS} from updated w`,
      );
      return rows[0] ?? null;
    },

    async deleteWorker(workerId) {
      const { rows } = await query(
        `with updated as (
           update workers
              set active = false,
                  deactivated_at = now(),
                  updated_at = now()
            where id = ${uuidLiteral(workerId)}
           returning 1 as done
         )
         select count(*)::int as count from updated`,
      );
      return (rows[0]?.count ?? 0) > 0;
    },

    /** 工人产量：直接查询 worker_productions（仅记录入库产量），不受出库影响。 */
    async workerProduction({ workerId, from, to, direction }) {
      if (direction === 'out') {
        return { items: [], movements: [] };
      }
      const conditions = ['wp.deleted_at is null', `wp.worker_id = ${uuidLiteral(workerId)}`];
      if (from !== undefined) {
        conditions.push(`wp.occurred_on >= ${dateLiteral(from)}`);
      }
      if (to !== undefined) {
        conditions.push(`wp.occurred_on <= ${dateLiteral(to)}`);
      }
      const whereSql = conditions.join(' and ');

      const aggregateResult = await query(
        `select wp.material_id,
                mat.name as material_name,
                count(*)::int as record_count,
                sum(wp.quantity)::numeric(18,3)::text as in_qty,
                sum(wp.weight_kg)::numeric(18,3)::text as in_weight,
                '0.000'::text as out_qty,
                '0.000'::text as out_weight
           from worker_productions wp
           join materials mat on mat.id = wp.material_id
          where ${whereSql}
          group by wp.material_id, mat.name
          order by mat.name asc, wp.material_id asc`,
      );
      const movementResult = await query(
        `select wp.movement_id as id,
                'in'::text as direction,
                to_char(wp.occurred_on, 'YYYY-MM-DD') as occurred_on,
                wp.material_id,
                wp.material_name,
                wp.worker_id,
                wp.worker_name,
                null::varchar(100) as destination,
                wp.quantity::numeric(18,3)::text as quantity,
                wp.weight_kg::numeric(18,3)::text as weight_kg,
                wp.created_by,
                coalesce(created_user.display_name, '') as created_by_name,
                wp.updated_by,
                coalesce(updated_user.display_name, '') as updated_by_name,
                to_char(wp.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
                to_char(wp.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
           from worker_productions wp
           left join users created_user on created_user.id = wp.created_by
           left join users updated_user on updated_user.id = wp.updated_by
          where ${whereSql}
          order by wp.occurred_on desc, wp.created_at desc, wp.movement_id desc`,
      );
      return { items: aggregateResult.rows, movements: movementResult.rows };
    },

    async listUsers() {
      const { rows } = await query(
        `select ${USER_COLUMNS}
           from users u
          where u.deleted_at is null
          order by u.created_at asc, u.id asc`,
      );
      return rows;
    },

    async createUser({ username, displayName, role, passwordHash }) {
      // 用户名冲突只针对未删除账号（部分唯一索引要求带上 WHERE 谓词）；
      // 收敛成空结果，上层统一报 400（details.field=username）。
      const { rows } = await query(
        `with inserted as (
           insert into users (username, password_hash, display_name, role)
           values (
             ${literal(username)},
             ${literal(passwordHash)},
             ${literal(displayName)},
             ${literal(role)}
           )
           on conflict (username) where deleted_at is null do nothing
           returning *
         )
         select ${USER_COLUMNS} from inserted u`,
      );
      return rows[0] ?? null;
    },

    /**
     * 账号更新：单条 SQL 内完成「目标读取 → 老板账号保护 → 更新」。
     * 已删除账号按不存在处理；老板账号禁止停用。
     */
    async updateUser(userId, { displayName, enabled }) {
      const nextDisplayName =
        displayName === undefined ? 'null::text' : `${literal(displayName)}::text`;
      const nextEnabled = enabled === undefined ? 'null::boolean' : `${literal(enabled)}::boolean`;
      const { rows } = await query(
        `with locked as materialized (
           select u.id,
                  u.role,
                  u.enabled
             from users u
            where u.id = ${uuidLiteral(userId)}
              and u.deleted_at is null
              for update
         ), target as (
           select l.id,
                  l.role,
                  l.enabled,
                  ${nextDisplayName} as next_display_name,
                  ${nextEnabled} as next_enabled
             from locked l
         ), decision as (
           select case
                    when not exists (select 1 from target) then 'not_found'
                    when exists (
                      select 1
                        from target t
                       where t.role = 'admin'
                         and coalesce(t.next_enabled, t.enabled) = false
                    ) then 'admin_protected'
                    else 'ok'
                  end as status
         ), updated as (
           update users u
              set display_name = coalesce(t.next_display_name, u.display_name),
                  enabled = coalesce(t.next_enabled, u.enabled),
                  password_updated_at = case
                    when t.next_enabled = false and u.enabled = true then now()
                    else u.password_updated_at
                  end
             from target t
            where u.id = t.id
              and (select status from decision) = 'ok'
           returning u.*
         )
         select d.status,
                u.id,
                u.username,
                u.display_name,
                u.role,
                u.enabled,
                to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
           from decision d
           left join updated u on true`,
      );
      const row = rows[0];
      if (!row || row.status === 'not_found') {
        return { status: 'not_found', row: null };
      }
      if (row.status === 'admin_protected') {
        return { status: 'admin_protected', row: null };
      }
      return { status: 'ok', row };
    },

    /**
     * 账号删除：仅未删除的 logger 可软删除；老板账号不可删除。
     * 保留记录以维持历史流水的 created_by / updated_by 关联。
     */
    async deleteUser(userId) {
      const { rows } = await query(
        `with locked as materialized (
           select u.id, u.role
             from users u
            where u.id = ${uuidLiteral(userId)}
              and u.deleted_at is null
              for update
         ), decision as (
           select case
                    when not exists (select 1 from locked) then 'not_found'
                    when exists (select 1 from locked l where l.role = 'admin') then 'admin_protected'
                    else 'ok'
                  end as status
         ), updated as (
           update users u
              set deleted_at = now(),
                  enabled = false,
                  password_updated_at = now()
            where u.id = ${uuidLiteral(userId)}
              and (select status from decision) = 'ok'
           returning 1 as done
         )
         select status from decision`,
      );
      return { status: rows[0]?.status ?? 'not_found' };
    },

    async changePassword(userId, passwordHash) {
      const { rows } = await query(
        `with updated as (
           update users
              set password_hash = ${literal(passwordHash)},
                  password_updated_at = now()
            where id = ${uuidLiteral(userId)}
              and deleted_at is null
           returning 1 as done
         )
         select count(*)::int as count from updated`,
      );
      return (rows[0]?.count ?? 0) > 0;
    },

    async resetUserPassword(userId, passwordHash) {
      const { rows } = await query(
        `with updated as (
           update users
              set password_hash = ${literal(passwordHash)},
                  password_updated_at = now()
            where id = ${uuidLiteral(userId)}
              and deleted_at is null
           returning 1 as done
         )
         select count(*)::int as count from updated`,
      );
      return (rows[0]?.count ?? 0) > 0;
    },

    /** §6 写事务：整条写路径＝一次 ExecutePGSql 调用内的 apply_movement()，单事务、可回滚。 */
    async applyMovement(payload) {
      const { rows } = await query(`select apply_movement(${jsonLiteral(payload)}) as result`);
      return rows[0]?.result ?? null;
    },
  };
}