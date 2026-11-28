-- 第二期基础：工人主数据、按工人录入多条规格产量、账号密码管理所需字段。
-- 约定延续一期：名称快照（worker_name）写入时不回写历史；所有校验与权限在服务端收口；
-- 客户端角色（anon / authenticated）一律不授予表级权限，读写在云函数内经表 owner 完成。

-- 工人主数据：允许重名（同名工人在不同班组/时段可能重复），姓名必须去首尾空格。
CREATE TABLE public.workers (
  id             uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  name           varchar(50)  NOT NULL,
  active         boolean      NOT NULL DEFAULT true,
  created_at     timestamptz  NOT NULL DEFAULT now(),
  updated_at     timestamptz  NOT NULL DEFAULT now(),
  deactivated_at timestamptz  NULL,
  CONSTRAINT workers_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 50)
);

-- 流水扩展：worker_id 用于按工人统计；worker_name 为写入时快照，工人改名/离厂不回写历史。
ALTER TABLE public.movements
  ADD COLUMN worker_id   uuid         NULL REFERENCES public.workers (id),
  ADD COLUMN worker_name varchar(50)  NULL,
  ADD CONSTRAINT movements_worker_name_check
    CHECK (worker_name IS NULL OR (worker_name = btrim(worker_name) AND char_length(worker_name) BETWEEN 1 AND 50));

-- 按工人统计/回溯：只覆盖未删除且已关联工人的流水。
CREATE INDEX idx_movements_worker_id
  ON public.movements (worker_id, occurred_on DESC, id DESC)
  WHERE deleted_at IS NULL AND worker_id IS NOT NULL;

-- 账号密码管理：记录最近一次改密时间；存量账号以迁移时间作为基线。
ALTER TABLE public.users
  ADD COLUMN password_updated_at timestamptz NOT NULL DEFAULT now();

-- 与 P0 口径一致：新表只允许表 owner 访问，开启 RLS 默认拒绝。
REVOKE ALL ON TABLE public.workers FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('revoke all on table public.workers from %I', v_role);
    END IF;
  END LOOP;
END;
$$;

ALTER TABLE public.workers ENABLE ROW LEVEL SECURITY;

-- 单条流水的对外 JSON：新增工人字段，键名与云函数 mapMovementRow 的 snake_case 口径一致。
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
           'worker_id', m.worker_id,
           'worker_name', m.worker_name,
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

-- 写路径统一入口：advisory lock → 校验/读 → 写 → 重聚合校验，异常即整单回滚。
-- create_batch 用于「按工人一次录入多条规格产量」：同一事务内插入多条流水后统一做负结存校验。
CREATE OR REPLACE FUNCTION public.apply_movement(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  -- 与一期同一固定键（文档 §6 第 2 步），改键等于让并发出库重新变成竞态。
  c_lock_key constant bigint := 1;
  v_op text := payload ->> 'op';
  v_actor uuid := nullif(payload ->> 'actorId', '')::uuid;
  v_id uuid := nullif(payload ->> 'id', '')::uuid;
  v_existing public.movements%ROWTYPE;
  v_material public.materials%ROWTYPE;
  v_worker public.workers%ROWTYPE;
  v_material_id uuid;
  v_material_name varchar(100);
  v_worker_id uuid;
  v_worker_name varchar(50);
  v_direction text;
  v_occurred_on date;
  v_quantity numeric(18, 3);
  v_weight_kg numeric(18, 3);
  v_movement_id uuid;
  v_movement_ids uuid[] := ARRAY[]::uuid[];
  v_material_ids uuid[] := ARRAY[]::uuid[];
  v_items jsonb;
  v_item jsonb;
  v_index integer := 0;
  v_batch_result jsonb;
BEGIN
  IF v_op IS NULL OR v_op NOT IN ('create', 'update', 'delete', 'create_batch') THEN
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

    -- 工人可选：一期历史录入仍可写入 NULL；传入则必须是未离厂的工人。
    v_worker_id := nullif(payload ->> 'workerId', '')::uuid;
    IF v_worker_id IS NOT NULL THEN
      SELECT * INTO v_worker FROM public.workers WHERE id = v_worker_id AND active = true;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING
          ERRCODE = '22023',
          MESSAGE = jsonb_build_object(
            'code', 'VALIDATION_ERROR',
            'message', '工人不存在或已离厂，请刷新后重试。',
            'details', jsonb_build_object('field', 'workerId')
          )::text;
      END IF;
      v_worker_name := v_worker.name;
    END IF;

    INSERT INTO public.movements
      (direction, occurred_on, material_id, material_name, worker_id, worker_name,
       quantity, weight_kg, created_by, updated_by)
    VALUES
      (payload ->> 'direction', (payload ->> 'occurredOn')::date, v_material.id, v_material.name,
       v_worker_id, v_worker_name,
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

    IF payload ? 'workerId' THEN
      v_worker_id := nullif(payload ->> 'workerId', '')::uuid;
      IF v_worker_id IS NULL THEN
        -- 允许清除工人关联（历史补录或改错）
        v_worker_name := NULL;
      ELSIF v_worker_id = v_existing.worker_id THEN
        -- 保持原快照：工人即便已离厂，也只编辑历史记录本身时不要求重新在职
        v_worker_name := v_existing.worker_name;
      ELSE
        -- 切换工人时必须是在职工人；快照同步为新工人姓名
        SELECT * INTO v_worker FROM public.workers WHERE id = v_worker_id AND active = true;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING
            ERRCODE = '22023',
            MESSAGE = jsonb_build_object(
              'code', 'VALIDATION_ERROR',
              'message', '工人不存在或已离厂，请刷新后重试。',
              'details', jsonb_build_object('field', 'workerId')
            )::text;
        END IF;
        v_worker_name := v_worker.name;
      END IF;
    ELSE
      -- 未提交 workerId 时保持原关联与姓名快照，不回写
      v_worker_id := v_existing.worker_id;
      v_worker_name := v_existing.worker_name;
    END IF;

    UPDATE public.movements
       SET direction = v_direction,
           occurred_on = v_occurred_on,
           material_id = v_material_id,
           material_name = v_material_name,
           worker_id = v_worker_id,
           worker_name = v_worker_name,
           quantity = v_quantity,
           weight_kg = v_weight_kg,
           updated_by = v_actor,
           updated_at = now()
     WHERE id = v_id;

    -- 改料时新旧分组都要重算，避免把出库搬到别的物料后旧分组变负
    PERFORM public.assert_stock_non_negative(ARRAY[v_existing.material_id, v_material_id]);
    RETURN public.movement_json(v_id);

  ELSIF v_op = 'delete' THEN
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

  ELSE
    -- create_batch：一次录入多条规格产量，逐条校验物料，最后对全部物料统一做负结存校验
    v_items := payload -> 'items';
    IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
      RAISE EXCEPTION USING
        ERRCODE = '22023',
        MESSAGE = jsonb_build_object(
          'code', 'VALIDATION_ERROR',
          'message', '至少需要提交一条规格产量。',
          'details', jsonb_build_object('field', 'items')
        )::text;
    END IF;

    v_worker_id := nullif(payload ->> 'workerId', '')::uuid;
    IF v_worker_id IS NOT NULL THEN
      SELECT * INTO v_worker FROM public.workers WHERE id = v_worker_id AND active = true;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING
          ERRCODE = '22023',
          MESSAGE = jsonb_build_object(
            'code', 'VALIDATION_ERROR',
            'message', '工人不存在或已离厂，请刷新后重试。',
            'details', jsonb_build_object('field', 'workerId')
          )::text;
      END IF;
      v_worker_name := v_worker.name;
    END IF;

    v_direction := payload ->> 'direction';
    v_occurred_on := (payload ->> 'occurredOn')::date;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
    LOOP
      v_index := v_index + 1;
      v_material_id := (v_item ->> 'materialId')::uuid;
      SELECT * INTO v_material FROM public.materials WHERE id = v_material_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING
          ERRCODE = '22023',
          MESSAGE = jsonb_build_object(
            'code', 'VALIDATION_ERROR',
            'message', '物料不存在，请先在物料主数据中创建。',
            'details', jsonb_build_object('field', 'materialId', 'index', v_index - 1)
          )::text;
      END IF;

      INSERT INTO public.movements
        (direction, occurred_on, material_id, material_name, worker_id, worker_name,
         quantity, weight_kg, created_by, updated_by)
      VALUES
        (v_direction, v_occurred_on, v_material.id, v_material.name,
         v_worker_id, v_worker_name,
         (v_item ->> 'quantity')::numeric, (v_item ->> 'weightKg')::numeric, v_actor, v_actor)
      RETURNING id INTO v_movement_id;

      v_movement_ids := v_movement_ids || v_movement_id;
      v_material_ids := v_material_ids || v_material.id;
    END LOOP;

    PERFORM public.assert_stock_non_negative(v_material_ids);

    SELECT jsonb_agg(public.movement_json(mid) ORDER BY ord)
      INTO v_batch_result
      FROM unnest(v_movement_ids) WITH ORDINALITY AS inserted(mid, ord);

    RETURN coalesce(v_batch_result, '[]'::jsonb);
  END IF;
END;
$$;

-- 与一期口径一致：函数只允许表 owner（云函数经 ExecutePGSql 固定以该角色执行）调用。
REVOKE ALL ON FUNCTION public.movement_json(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assert_stock_non_negative(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_movement(jsonb) FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('revoke all on function public.apply_movement(jsonb) from %I', v_role);
      EXECUTE format('revoke all on function public.assert_stock_non_negative(uuid[]) from %I', v_role);
      EXECUTE format('revoke all on function public.movement_json(uuid) from %I', v_role);
    END IF;
  END LOOP;
END;
$$;
