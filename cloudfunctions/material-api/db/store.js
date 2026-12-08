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

/**
 * 写事务内重验 actor 用的最小凭据：id + 签发/鉴权时读到的 token_version。
 * 返回 null 表示入参不合法，调用方直接按 actor_unauthorized 拒绝（不落任何写）。
 */
function resolveActorToken(actor) {
  if (!actor || typeof actor.id !== 'string' || !UUID_PATTERN.test(actor.id)) {
    return null;
  }
  const tokenVersion = actor.tokenVersion;
  if (!Number.isSafeInteger(tokenVersion) || tokenVersion < 1) {
    return null;
  }
  return { id: actor.id, tokenVersion };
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
       u.permissions,
       u.enabled,
       u.token_version,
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
                username,
                display_name,
                role,
                permissions,
                enabled,
                token_version,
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
                username,
                password_hash,
                display_name,
                role,
                permissions,
                enabled,
                token_version,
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
      // 若已通过「设置」自定义该方向常用物料，严格按自定义配置（顺序与显隐）返回；
      // 否则走冷启动兜底：实时频次（未删除流水）优先，不足 10 条时用 material_quick_seed 按 rank 补齐。
      const { rows } = await query(
        `with meta as (
           select coalesce(
             (select configured from material_quick_config_meta where direction = ${literal(direction)}),
             false
           ) as is_configured
         ), custom as (
           select mat.id as id, mat.name as name, c.rank as ord
             from material_quick_config c
             join materials mat on mat.id = c.material_id
            where c.direction = ${literal(direction)}
         ), live as (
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
         ), fallback as (
           select id, name, ord, 0 as source from live
           union all
           select seed.id, seed.name, seed.ord, 1 as source
             from seed
            where not exists (select 1 from live where live.id = seed.id or live.name = seed.name)
         ), fallback_top as (
           select id, name, row_number() over (order by source, ord) as ord
             from fallback
            order by source, ord
            limit 10
         )
         select id, name
           from (
             select id, name, ord
               from custom, meta
              where meta.is_configured = true
             union all
             select id, name, ord
               from fallback_top, meta
              where meta.is_configured = false
           ) ordered_quick
          order by ord asc`,
      );
      return rows;
    },

    async saveQuickMaterialsConfig(direction, materialIds, actorId) {
      const arraySql =
        materialIds.length > 0
          ? `ARRAY[${materialIds.map((id) => uuidLiteral(id)).join(', ')}]::uuid[]`
          : `ARRAY[]::uuid[]`;
      const { rows } = await query(
        `select save_material_quick_config(${literal(direction)}, ${arraySql}, ${uuidLiteral(actorId)}) as result`,
      );
      return Array.isArray(rows[0]?.result) ? rows[0].result : [];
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

    async createUser({ actor, username, displayName, role, permissions, passwordHash }) {
      const verifiedActor = resolveActorToken(actor);
      if (!verifiedActor) {
        return { status: 'actor_unauthorized', row: null };
      }
      // 用户名冲突只针对未删除账号（部分唯一索引要求带上 WHERE 谓词）；
      // 收敛成空结果，上层统一报 400（details.field=username）。
      // 整个「重验 actor → 插入」在单条 SQL 内完成，避免鉴权后 actor 被降级/停用仍能写入。
      const { rows } = await query(
        `with locked as materialized (
           select u.id, u.role, u.enabled, u.token_version, u.deleted_at
             from users u
            where u.id = ${uuidLiteral(verifiedActor.id)}
            for update
         ), decision as (
           select case
                    when not exists (select 1 from locked) then 'actor_unauthorized'
                    when (select deleted_at from locked) is not null then 'actor_unauthorized'
                    when (select enabled from locked) = false then 'actor_unauthorized'
                    when (select token_version from locked) <> ${literal(verifiedActor.tokenVersion)}
                      then 'actor_unauthorized'
                    when (select role from locked) not in ('boss', 'admin') then 'actor_forbidden'
                    when ${literal(role)} = 'admin'
                      and (select role from locked) <> 'boss' then 'actor_forbidden'
                    else 'ok'
                  end as status
         ), inserted as (
           insert into users (username, password_hash, display_name, role, permissions)
           select ${literal(username)},
                  ${literal(passwordHash)},
                  ${literal(displayName)},
                  ${literal(role)},
                  ${jsonLiteral(permissions)}
            where (select status from decision) = 'ok'
           on conflict (username) where deleted_at is null do nothing
           returning id, username, display_name, role, permissions, enabled,
                     to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
         )
         select (select status from decision) as status,
                (select jsonb_build_object(
                   'id', id,
                   'username', username,
                   'display_name', display_name,
                   'role', role,
                   'permissions', permissions,
                   'enabled', enabled,
                   'created_at', created_at
                 ) from inserted) as result`,
      );
      const row = rows[0];
      if (row?.status === 'ok') {
        return row.result
          ? { status: 'ok', row: row.result }
          : { status: 'username_taken', row: null };
      }
      return { status: row?.status ?? 'actor_unauthorized', row: null };
    },

    /**
     * 账号更新：单条 SQL 内完成「锁定 actor 与目标 → 重验 actor → 角色层级判定 → 更新」，
     * 保证 ExecutePGSql 的原子性：鉴权后 actor 被降级/停用/改密都不会留下越权写入。
     *
     * 层级口径（与 packages/shared/src/validation.ts 的 canManageAccount / canEditDisplayName 对齐）：
     * - actor 不存在/已删除/已停用/token_version 不一致：actor_unauthorized；
     * - actor 当前角色不是 boss/admin：actor_forbidden；
     * - 目标不存在：not_found；
     * - 目标是 boss：仅本人可改名；改启用/角色/权限一律拒绝；他人不可操作；
     * - 目标是 admin：仅 boss 可操作；admin 本人只能改显示名，其他 admin 不可操作；
     * - 目标是 logger：boss / admin 均可操作；admin 不能提升为 admin。
     * 结果角色为 boss/admin 时权限恒为 []；降级为 logger 且未显式提交权限时回填默认流水写权限。
     */
    async updateUser({ actor, userId, displayName, role, permissions, enabled }) {
      const verifiedActor = resolveActorToken(actor);
      if (!verifiedActor) {
        return { status: 'actor_unauthorized', row: null };
      }
      const nextDisplayName =
        displayName === undefined ? 'null::text' : `${literal(displayName)}::text`;
      const nextRole = role === undefined ? 'null::text' : `${literal(role)}::text`;
      const nextPermissions = permissions === undefined ? 'null::jsonb' : jsonLiteral(permissions);
      const nextEnabled = enabled === undefined ? 'null::boolean' : `${literal(enabled)}::boolean`;
      const { rows } = await query(
        `with locked as materialized (
           select u.id,
                  u.role,
                  u.enabled,
                  u.permissions,
                  u.token_version,
                  u.deleted_at
             from users u
            where u.id in (${uuidLiteral(verifiedActor.id)}, ${uuidLiteral(userId)})
            order by u.id
            for update
         ), actor as (
           select * from locked where id = ${uuidLiteral(verifiedActor.id)}
         ), target as (
           select * from locked
            where id = ${uuidLiteral(userId)} and deleted_at is null
         ), decision as (
           select case
                    when not exists (select 1 from actor)
                      or (select deleted_at from actor) is not null
                      or (select enabled from actor) = false
                      or (select token_version from actor) <> ${literal(verifiedActor.tokenVersion)}
                      then 'actor_unauthorized'
                    when (select role from actor) not in ('boss', 'admin') then 'actor_forbidden'
                    when not exists (select 1 from target) then 'not_found'
                    when (select role from target) = 'boss' then case
                      when (select id from target) <> ${uuidLiteral(verifiedActor.id)} then 'boss_self_only'
                      when ${nextRole} is not null
                        or ${nextPermissions} is not null
                        or ${nextEnabled} is not null then 'boss_protected'
                      else 'ok'
                    end
                    when (select role from target) = 'admin' then case
                      when (select role from actor) = 'boss' then 'ok'
                      when (select id from target) = ${uuidLiteral(verifiedActor.id)} then case
                        when ${nextRole} is not null
                          or ${nextPermissions} is not null
                          or ${nextEnabled} is not null then 'admin_self_forbidden'
                        else 'ok'
                      end
                      else 'admin_others_forbidden'
                    end
                    when (select role from actor) = 'admin'
                      and ${nextRole} = 'admin' then 'promote_forbidden'
                    else 'ok'
                  end as status
         ), target_values as (
           select id,
                  role,
                  permissions,
                  ${nextDisplayName} as next_display_name,
                  ${nextRole} as next_role,
                  ${nextPermissions} as next_permissions,
                  ${nextEnabled} as next_enabled
             from target
         ), updated as (
           update users u
              set display_name = coalesce(t.next_display_name, u.display_name),
                  role = coalesce(t.next_role, u.role),
                  permissions = case
                    when coalesce(t.next_role, t.role) in ('boss', 'admin') then '[]'::jsonb
                    when t.next_permissions is not null then t.next_permissions
                    -- 仅「降级为 logger」时回填默认流水写权限；身份未变则保留原权限
                    when t.next_role = 'logger' and t.role <> 'logger'
                      then '["movements:write"]'::jsonb
                    else u.permissions
                  end,
                  enabled = coalesce(t.next_enabled, u.enabled),
                  token_version = case
                    when coalesce(t.next_enabled, u.enabled) = false and u.enabled = true
                      then u.token_version + 1
                    else u.token_version
                  end,
                  password_updated_at = case
                    when coalesce(t.next_enabled, u.enabled) = false and u.enabled = true then now()
                    else u.password_updated_at
                  end
             from target_values t
            where u.id = t.id
              and (select status from decision) = 'ok'
           returning u.*
         )
         select (select status from decision) as status,
                (select jsonb_build_object(
                   'id', u.id,
                   'username', u.username,
                   'display_name', u.display_name,
                   'role', u.role,
                   'permissions', u.permissions,
                   'enabled', u.enabled,
                   'created_at', to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                 ) from updated u) as result`,
      );
      const row = rows[0];
      const status = row?.status ?? 'not_found';
      if (status !== 'ok') {
        return { status, row: null };
      }
      return { status: 'ok', row: row.result };
    },

    /**
     * 账号删除：单条 SQL 内完成「锁定 actor 与目标 → 重验 actor → 角色层级判定 → 软删除」。
     * 保留记录以维持历史流水的 created_by / updated_by 关联；自增 token_version 立即失效旧 token。
     */
    async deleteUser({ actor, userId }) {
      const verifiedActor = resolveActorToken(actor);
      if (!verifiedActor) {
        return { status: 'actor_unauthorized' };
      }
      const { rows } = await query(
        `with locked as materialized (
           select u.id, u.role, u.enabled, u.token_version, u.deleted_at
             from users u
            where u.id in (${uuidLiteral(verifiedActor.id)}, ${uuidLiteral(userId)})
            order by u.id
            for update
         ), actor as (
           select * from locked where id = ${uuidLiteral(verifiedActor.id)}
         ), target as (
           select * from locked
            where id = ${uuidLiteral(userId)} and deleted_at is null
         ), decision as (
           select case
                    when not exists (select 1 from actor)
                      or (select deleted_at from actor) is not null
                      or (select enabled from actor) = false
                      or (select token_version from actor) <> ${literal(verifiedActor.tokenVersion)}
                      then 'actor_unauthorized'
                    when (select role from actor) not in ('boss', 'admin') then 'actor_forbidden'
                    when not exists (select 1 from target) then 'not_found'
                    when (select role from target) = 'boss' then 'boss_protected'
                    when (select id from target) = ${uuidLiteral(verifiedActor.id)} then 'self_protected'
                    when (select role from target) = 'admin'
                      and (select role from actor) <> 'boss' then 'admin_protected'
                    else 'ok'
                  end as status
         ), updated as (
           update users u
              set deleted_at = now(),
                  enabled = false,
                  password_updated_at = now(),
                  token_version = u.token_version + 1
            where u.id = ${uuidLiteral(userId)}
              and u.deleted_at is null
              and (select status from decision) = 'ok'
           returning 1 as done
         )
         select status from decision`,
      );
      return { status: rows[0]?.status ?? 'not_found' };
    },

    /**
     * 用户自助改密：仅当库内 token_version 仍等于鉴权时版本才写入，
     * 避免并发密码重置被后到的旧请求覆盖；成功时自增 token_version 立即失效旧 token。
     */
    async changePassword(userId, expectedTokenVersion, passwordHash) {
      if (!Number.isSafeInteger(expectedTokenVersion) || expectedTokenVersion < 1) {
        return { updated: false };
      }
      const { rows } = await query(
        `with updated as (
           update users
              set password_hash = ${literal(passwordHash)},
                  password_updated_at = now(),
                  token_version = token_version + 1
            where id = ${uuidLiteral(userId)}
              and deleted_at is null
              and enabled = true
              and token_version = ${literal(expectedTokenVersion)}
           returning 1 as done
         )
         select count(*)::int as count from updated`,
      );
      return { updated: (rows[0]?.count ?? 0) > 0 };
    },

    async resetUserPassword({ actor, userId, passwordHash }) {
      const verifiedActor = resolveActorToken(actor);
      if (!verifiedActor) {
        return { status: 'actor_unauthorized' };
      }
      const { rows } = await query(
        `with locked as materialized (
           select u.id, u.role, u.enabled, u.token_version, u.deleted_at
             from users u
            where u.id in (${uuidLiteral(verifiedActor.id)}, ${uuidLiteral(userId)})
            order by u.id
            for update
         ), actor as (
           select * from locked where id = ${uuidLiteral(verifiedActor.id)}
         ), target as (
           select * from locked
            where id = ${uuidLiteral(userId)} and deleted_at is null
         ), decision as (
           select case
                    when not exists (select 1 from actor)
                      or (select deleted_at from actor) is not null
                      or (select enabled from actor) = false
                      or (select token_version from actor) <> ${literal(verifiedActor.tokenVersion)}
                      then 'actor_unauthorized'
                    when (select role from actor) not in ('boss', 'admin') then 'actor_forbidden'
                    when not exists (select 1 from target) then 'not_found'
                    when (select role from actor) = 'boss' then 'ok'
                    when (select id from target) = ${uuidLiteral(verifiedActor.id)} then 'ok'
                    when (select role from target) = 'logger' then 'ok'
                    else 'forbidden'
                  end as status
         ), updated as (
           update users u
              set password_hash = ${literal(passwordHash)},
                  password_updated_at = now(),
                  token_version = u.token_version + 1
            where u.id = ${uuidLiteral(userId)}
              and u.deleted_at is null
              and (select status from decision) = 'ok'
           returning 1 as done
         )
         select status from decision`,
      );
      return { status: rows[0]?.status ?? 'not_found' };
    },

    /** §6 写事务：整条写路径＝一次 ExecutePGSql 调用内的 apply_movement()，单事务、可回滚。 */
    async applyMovement(payload) {
      const { rows } = await query(`select apply_movement(${jsonLiteral(payload)}) as result`);
      return rows[0]?.result ?? null;
    },
  };
}