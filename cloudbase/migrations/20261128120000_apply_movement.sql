-- §6 库存写事务下沉到服务端：CloudBase SHARED PG 无直连内网入口，云函数改经 ExecutePGSql 访问，
-- 而「一次 ExecutePGSql 调用 = 一个事务」已实测成立，故把 advisory lock、负结存校验与写操作
-- 收进同一个 PL/pgSQL 函数，保证两条并发出库只有一条能提交、回滚时整单生效。
--
-- 错误约定：业务错误用 RAISE 抛出，MESSAGE 为单行 JSON {code,message,details}，ERROR 的
-- SQLSTATE 固定为 22023（入参非法）/ P0002（不存在）/ P0001（业务冲突，如负结存）。
-- ExecutePGSql 只透传 MESSAGE 与 SQLSTATE（DETAIL 会丢），云函数侧据此还原错误信封。

-- 单条流水的对外 JSON：键名与旧实现 SQL 别名一致，numeric 一律转文本，时间转 UTC ISO 串。
CREATE OR REPLACE FUNCTION public.movement_json(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
           'id', m.id,
           'direction', m.direction,
           'occurred_on', to_char(m.occurred_on, 'YYYY-MM-DD'),
           'material_id', m.material_id,
           'material_name', m.material_name,
           'quantity', m.quantity::numeric(18, 3)::text,
           'weight_kg', m.weight_kg::numeric(18, 3)::text,
           'created_by', m.created_by,
           'created_by_name', coalesce(created_user.display_name, ''),
           'updated_by', m.updated_by,
           'updated_by_name', coalesce(updated_user.display_name, ''),
           'created_at', to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'updated_at', to_char(m.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         )
    FROM public.movements m
    LEFT JOIN public.users created_user ON created_user.id = m.created_by
    LEFT JOIN public.users updated_user ON updated_user.id = m.updated_by
   WHERE m.id = p_id
$$;

-- 负结存校验：任一受影响物料的数量或重量结存 < 0 即抛 P0001，由云函数映射为 409。
CREATE OR REPLACE FUNCTION public.assert_stock_non_negative(p_material_ids uuid[])
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_items jsonb;
  v_first jsonb;
  v_display_name text;
BEGIN
  WITH agg AS (
    SELECT m.material_id,
           coalesce(sum(CASE WHEN m.direction = 'in' THEN m.quantity ELSE -m.quantity END), 0) AS balance_qty,
           coalesce(sum(CASE WHEN m.direction = 'in' THEN m.weight_kg ELSE -m.weight_kg END), 0) AS balance_weight
      FROM public.movements m
     WHERE m.deleted_at IS NULL
       AND m.material_id = ANY (p_material_ids)
     GROUP BY m.material_id
  ), negative AS (
    SELECT a.material_id,
           mat.name AS material_name,
           a.balance_qty,
           a.balance_weight
      FROM agg a
      LEFT JOIN public.materials mat ON mat.id = a.material_id
     WHERE a.balance_qty < 0 OR a.balance_weight < 0
  )
  SELECT jsonb_agg(
           jsonb_build_object(
             'materialId', n.material_id,
             'materialName', n.material_name,
             'quantityBalance', n.balance_qty::numeric(18, 3)::text,
             'weightBalance', n.balance_weight::numeric(18, 3)::text
           )
           ORDER BY n.material_id
         )
    INTO v_items
    FROM negative n;

  IF v_items IS NULL THEN
    RETURN;
  END IF;

  v_first := v_items -> 0;
  v_display_name := coalesce(v_first ->> 'materialName', v_first ->> 'materialId');
  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = jsonb_build_object(
      'code', 'INSUFFICIENT_STOCK',
      'message', format('操作后物料「%s」结存小于 0，已回滚。', v_display_name),
      'details', jsonb_build_object(
        'materialId', v_first -> 'materialId',
        'materialName', v_first -> 'materialName',
        'quantityBalance', v_first ->> 'quantityBalance',
        'weightBalance', v_first ->> 'weightBalance',
        'items', v_items
      )
    )::text;
END;
$$;

-- 写路径统一入口：一次调用内完成 advisory lock → 读 → 写 → 重聚合校验，异常即整单回滚。
CREATE OR REPLACE FUNCTION public.apply_movement(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  -- 与旧实现同一固定键（文档 §6 第 2 步），改键等于让并发出库重新变成竞态。
  c_lock_key constant bigint := 1;
  v_op text := payload ->> 'op';
  v_actor uuid := nullif(payload ->> 'actorId', '')::uuid;
  v_id uuid := nullif(payload ->> 'id', '')::uuid;
  v_existing public.movements%ROWTYPE;
  v_material public.materials%ROWTYPE;
  v_material_id uuid;
  v_material_name varchar(100);
  v_direction text;
  v_occurred_on date;
  v_quantity numeric(18, 3);
  v_weight_kg numeric(18, 3);
  v_movement_id uuid;
BEGIN
  IF v_op IS NULL OR v_op NOT IN ('create', 'update', 'delete') THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = jsonb_build_object(
        'code', 'VALIDATION_ERROR',
        'message', '未知的写操作。',
        'details', '{}'::jsonb
      )::text;
  END IF;
  IF v_actor IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = jsonb_build_object(
        'code', 'UNAUTHORIZED',
        'message', '登录已失效，请重新登录。',
        'details', '{}'::jsonb
      )::text;
  END IF;

  PERFORM pg_advisory_xact_lock(c_lock_key);

  IF v_op = 'create' THEN
    v_material_id := (payload ->> 'materialId')::uuid;
    SELECT * INTO v_material FROM public.materials WHERE id = v_material_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING
        ERRCODE = '22023',
        MESSAGE = jsonb_build_object(
          'code', 'VALIDATION_ERROR',
          'message', '物料不存在，请先在物料主数据中创建。',
          'details', jsonb_build_object('field', 'materialId')
        )::text;
    END IF;

    INSERT INTO public.movements
      (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by)
    VALUES
      (payload ->> 'direction', (payload ->> 'occurredOn')::date, v_material.id, v_material.name,
       (payload ->> 'quantity')::numeric, (payload ->> 'weightKg')::numeric, v_actor, v_actor)
    RETURNING id INTO v_movement_id;

    PERFORM public.assert_stock_non_negative(ARRAY[v_material.id]);
    RETURN public.movement_json(v_movement_id);

  ELSIF v_op = 'update' THEN
    SELECT * INTO v_existing
      FROM public.movements
     WHERE id = v_id AND deleted_at IS NULL
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0002',
        MESSAGE = jsonb_build_object(
          'code', 'NOT_FOUND',
          'message', '流水不存在或已删除。',
          'details', '{}'::jsonb
        )::text;
    END IF;

    v_direction := coalesce(payload ->> 'direction', v_existing.direction);
    v_occurred_on := coalesce((payload ->> 'occurredOn')::date, v_existing.occurred_on);
    v_quantity := coalesce((payload ->> 'quantity')::numeric, v_existing.quantity);
    v_weight_kg := coalesce((payload ->> 'weightKg')::numeric, v_existing.weight_kg);

    IF payload ? 'materialId' THEN
      v_material_id := (payload ->> 'materialId')::uuid;
      SELECT * INTO v_material FROM public.materials WHERE id = v_material_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING
          ERRCODE = '22023',
          MESSAGE = jsonb_build_object(
            'code', 'VALIDATION_ERROR',
            'message', '物料不存在，请先在物料主数据中创建。',
            'details', jsonb_build_object('field', 'materialId')
          )::text;
      END IF;
      v_material_name := v_material.name;
    ELSE
      -- 名称是写入时的快照：未改物料时即便主数据已改名也不回写历史流水
      v_material_id := v_existing.material_id;
      v_material_name := v_existing.material_name;
    END IF;

    UPDATE public.movements
       SET direction = v_direction,
           occurred_on = v_occurred_on,
           material_id = v_material_id,
           material_name = v_material_name,
           quantity = v_quantity,
           weight_kg = v_weight_kg,
           updated_by = v_actor,
           updated_at = now()
     WHERE id = v_id;

    -- 改料时新旧分组都要重算，避免把出库搬到别的物料后旧分组变负
    PERFORM public.assert_stock_non_negative(ARRAY[v_existing.material_id, v_material_id]);
    RETURN public.movement_json(v_id);

  ELSE
    SELECT * INTO v_existing
      FROM public.movements
     WHERE id = v_id AND deleted_at IS NULL
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0002',
        MESSAGE = jsonb_build_object(
          'code', 'NOT_FOUND',
          'message', '流水不存在或已删除。',
          'details', '{}'::jsonb
        )::text;
    END IF;

    UPDATE public.movements
       SET deleted_at = now(),
           deleted_by = v_actor,
           updated_at = now(),
           updated_by = v_actor
     WHERE id = v_id;

    PERFORM public.assert_stock_non_negative(ARRAY[v_existing.material_id]);
    RETURN NULL;
  END IF;
END;
$$;

-- 只允许表 owner（云函数经 ExecutePGSql 固定以该角色执行）调用，收回 PUBLIC 的默认执行权，
-- 防止匿名/登录客户端经 PostgREST rpc 绕过云函数鉴权直接触发写路径。
REVOKE ALL ON FUNCTION public.movement_json(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assert_stock_non_negative(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_movement(jsonb) FROM PUBLIC;