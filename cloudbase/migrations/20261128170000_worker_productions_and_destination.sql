-- 第二期业务口径细化：工人产量表双写（worker_productions）+ 出库去向（destination）。
-- 1) 入库（direction = 'in'）同事务双写 movements 与 worker_productions，编辑/删除同步联动。
-- 2) 出库（direction = 'out'）不关联工人（worker_id/worker_name = NULL），记录出库去向 destination，不写 worker_productions。

-- 工人产量表：专门追踪每个工人的入库产量，不做任何出库操作。
CREATE TABLE public.worker_productions (
  id            uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_id   uuid            UNIQUE NOT NULL REFERENCES public.movements (id),
  worker_id     uuid            NOT NULL REFERENCES public.workers (id),
  worker_name   varchar(50)     NOT NULL,
  occurred_on   date            NOT NULL,
  material_id   uuid            NOT NULL REFERENCES public.materials (id),
  material_name varchar(100)    NOT NULL,
  quantity      numeric(18, 3)  NOT NULL CHECK (quantity > 0),
  weight_kg     numeric(18, 3)  NOT NULL CHECK (weight_kg > 0),
  created_by    uuid            NOT NULL REFERENCES public.users (id),
  updated_by    uuid            NOT NULL REFERENCES public.users (id),
  created_at    timestamptz     NOT NULL DEFAULT now(),
  updated_at    timestamptz     NOT NULL DEFAULT now(),
  deleted_at    timestamptz     NULL,
  deleted_by    uuid            NULL REFERENCES public.users (id),
  CONSTRAINT worker_productions_worker_name_check
    CHECK (worker_name = btrim(worker_name) AND char_length(worker_name) BETWEEN 1 AND 50),
  CONSTRAINT worker_productions_material_name_check
    CHECK (material_name = btrim(material_name) AND char_length(material_name) BETWEEN 1 AND 100)
);

CREATE INDEX idx_worker_productions_worker_occurred
  ON public.worker_productions (worker_id, occurred_on DESC, id DESC)
  WHERE deleted_at IS NULL;

REVOKE ALL ON TABLE public.worker_productions FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('revoke all on table public.worker_productions from %I', v_role);
    END IF;
  END LOOP;
END;
$$;

ALTER TABLE public.worker_productions ENABLE ROW LEVEL SECURITY;

-- 幂等回填已有入库数据（包含软删字段）
INSERT INTO public.worker_productions
  (movement_id, worker_id, worker_name, occurred_on, material_id, material_name,
   quantity, weight_kg, created_by, updated_by, created_at, updated_at, deleted_at, deleted_by)
SELECT m.id,
       m.worker_id,
       coalesce(nullif(btrim(m.worker_name), ''), w.name),
       m.occurred_on,
       m.material_id,
       m.material_name,
       m.quantity,
       m.weight_kg,
       m.created_by,
       m.updated_by,
       m.created_at,
       m.updated_at,
       m.deleted_at,
       m.deleted_by
  FROM public.movements m
  JOIN public.workers w ON w.id = m.worker_id
 WHERE m.direction = 'in'
   AND m.worker_id IS NOT NULL
ON CONFLICT (movement_id) DO NOTHING;

-- 流水扩展：出库去向（如 xx公司、xx人），去首尾空格，最长 100 字符。
ALTER TABLE public.movements
  ADD COLUMN destination varchar(100) NULL,
  ADD CONSTRAINT movements_destination_check
    CHECK (destination IS NULL OR (destination = btrim(destination) AND char_length(destination) BETWEEN 1 AND 100));

-- 单条流水的对外 JSON：新增 destination 字段。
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
           'destination', m.destination,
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

-- 写路径统一入口：advisory lock → 校验/读 → 双写/联动 → 重聚合校验，异常即整单回滚。
CREATE OR REPLACE FUNCTION public.apply_movement(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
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
  v_destination varchar(100);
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

  v_destination := nullif(btrim(coalesce(payload ->> 'destination', '')), '');

  IF v_op = 'create' THEN
    v_direction := payload ->> 'direction';
    v_occurred_on := (payload ->> 'occurredOn')::date;
    v_quantity := (payload ->> 'quantity')::numeric;
    v_weight_kg := (payload ->> 'weightKg')::numeric;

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

    IF v_direction = 'in' THEN
      v_destination := NULL;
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
    ELSE
      v_worker_id := NULL;
      v_worker_name := NULL;
    END IF;

    INSERT INTO public.movements
      (direction, occurred_on, material_id, material_name, worker_id, worker_name,
       destination, quantity, weight_kg, created_by, updated_by)
    VALUES
      (v_direction, v_occurred_on, v_material.id, v_material.name,
       v_worker_id, v_worker_name,
       v_destination, v_quantity, v_weight_kg, v_actor, v_actor)
    RETURNING id INTO v_movement_id;

    IF v_direction = 'in' AND v_worker_id IS NOT NULL THEN
      INSERT INTO public.worker_productions
        (movement_id, worker_id, worker_name, occurred_on, material_id, material_name,
         quantity, weight_kg, created_by, updated_by)
      VALUES
        (v_movement_id, v_worker_id, v_worker_name, v_occurred_on, v_material.id, v_material.name,
         v_quantity, v_weight_kg, v_actor, v_actor);
    END IF;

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
      v_material_id := v_existing.material_id;
      v_material_name := v_existing.material_name;
    END IF;

    IF v_direction = 'in' THEN
      v_destination := NULL;
      IF payload ? 'workerId' THEN
        v_worker_id := nullif(payload ->> 'workerId', '')::uuid;
        IF v_worker_id IS NULL THEN
          v_worker_name := NULL;
        ELSIF v_worker_id = v_existing.worker_id THEN
          v_worker_name := v_existing.worker_name;
        ELSE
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
        v_worker_id := v_existing.worker_id;
        v_worker_name := v_existing.worker_name;
      END IF;
    ELSE
      v_worker_id := NULL;
      v_worker_name := NULL;
      IF NOT (payload ? 'destination') THEN
        v_destination := v_existing.destination;
      END IF;
    END IF;

    UPDATE public.movements
       SET direction = v_direction,
           occurred_on = v_occurred_on,
           material_id = v_material_id,
           material_name = v_material_name,
           worker_id = v_worker_id,
           worker_name = v_worker_name,
           destination = v_destination,
           quantity = v_quantity,
           weight_kg = v_weight_kg,
           updated_by = v_actor,
           updated_at = now()
     WHERE id = v_id;

    IF v_direction = 'in' AND v_worker_id IS NOT NULL THEN
      INSERT INTO public.worker_productions
        (movement_id, worker_id, worker_name, occurred_on, material_id, material_name,
         quantity, weight_kg, created_by, updated_by, updated_at, deleted_at, deleted_by)
      VALUES
        (v_id, v_worker_id, v_worker_name, v_occurred_on, v_material_id, v_material_name,
         v_quantity, v_weight_kg, v_existing.created_by, v_actor, now(), NULL, NULL)
      ON CONFLICT (movement_id) DO UPDATE
        SET worker_id = EXCLUDED.worker_id,
            worker_name = EXCLUDED.worker_name,
            occurred_on = EXCLUDED.occurred_on,
            material_id = EXCLUDED.material_id,
            material_name = EXCLUDED.material_name,
            quantity = EXCLUDED.quantity,
            weight_kg = EXCLUDED.weight_kg,
            updated_by = EXCLUDED.updated_by,
            updated_at = now(),
            deleted_at = NULL,
            deleted_by = NULL;
    ELSE
      UPDATE public.worker_productions
         SET deleted_at = now(),
             deleted_by = v_actor,
             updated_at = now(),
             updated_by = v_actor
       WHERE movement_id = v_id AND deleted_at IS NULL;
    END IF;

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

    UPDATE public.worker_productions
       SET deleted_at = now(),
           deleted_by = v_actor,
           updated_at = now(),
           updated_by = v_actor
     WHERE movement_id = v_id AND deleted_at IS NULL;

    PERFORM public.assert_stock_non_negative(ARRAY[v_existing.material_id]);
    RETURN NULL;

  ELSE
    -- create_batch：入库同事务双写 worker_productions；出库写 destination 且不写 worker_productions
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

    v_direction := payload ->> 'direction';
    v_occurred_on := (payload ->> 'occurredOn')::date;

    IF v_direction = 'in' THEN
      v_destination := NULL;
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
    ELSE
      v_worker_id := NULL;
      v_worker_name := NULL;
    END IF;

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

      v_quantity := (v_item ->> 'quantity')::numeric;
      v_weight_kg := (v_item ->> 'weightKg')::numeric;

      INSERT INTO public.movements
        (direction, occurred_on, material_id, material_name, worker_id, worker_name,
         destination, quantity, weight_kg, created_by, updated_by)
      VALUES
        (v_direction, v_occurred_on, v_material.id, v_material.name,
         v_worker_id, v_worker_name,
         v_destination, v_quantity, v_weight_kg, v_actor, v_actor)
      RETURNING id INTO v_movement_id;

      IF v_direction = 'in' AND v_worker_id IS NOT NULL THEN
        INSERT INTO public.worker_productions
          (movement_id, worker_id, worker_name, occurred_on, material_id, material_name,
           quantity, weight_kg, created_by, updated_by)
        VALUES
          (v_movement_id, v_worker_id, v_worker_name, v_occurred_on, v_material.id, v_material.name,
           v_quantity, v_weight_kg, v_actor, v_actor);
      END IF;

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
