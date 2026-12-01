-- 三期优化：
-- 1) movement_request_dedup：支持桌面端离线同步通过 clientRequestId 幂等防重（单条与批量共用）。
-- 2) material_quick_config / material_quick_config_meta：支持在「设置」页维护入库/出库常用物料显隐与排序。
-- 3) apply_movement(jsonb)：在 advisory lock 内先查 clientRequestId 幂等命中，命中直接返回已落库流水；未命中写入并登记 dedup。

CREATE TABLE IF NOT EXISTS public.movement_request_dedup (
  client_request_id varchar(128) PRIMARY KEY,
  op                text         NOT NULL CHECK (op IN ('create', 'create_batch')),
  movement_ids      uuid[]       NOT NULL,
  created_by        uuid         NOT NULL REFERENCES public.users (id),
  created_at        timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT movement_request_dedup_id_check
    CHECK (client_request_id = btrim(client_request_id) AND char_length(client_request_id) BETWEEN 1 AND 128)
);

CREATE TABLE IF NOT EXISTS public.material_quick_config (
  direction   text        NOT NULL,
  rank        integer     NOT NULL,
  material_id uuid        NOT NULL REFERENCES public.materials (id),
  updated_by  uuid        NULL REFERENCES public.users (id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT material_quick_config_pkey PRIMARY KEY (direction, rank),
  CONSTRAINT material_quick_config_unique_mat UNIQUE (direction, material_id),
  CONSTRAINT material_quick_config_direction_check CHECK (direction IN ('in', 'out')),
  CONSTRAINT material_quick_config_rank_check CHECK (rank >= 1)
);

CREATE TABLE IF NOT EXISTS public.material_quick_config_meta (
  direction  text        PRIMARY KEY CHECK (direction IN ('in', 'out')),
  configured boolean     NOT NULL DEFAULT false,
  updated_by uuid        NULL REFERENCES public.users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE public.movement_request_dedup FROM PUBLIC;
REVOKE ALL ON TABLE public.material_quick_config FROM PUBLIC;
REVOKE ALL ON TABLE public.material_quick_config_meta FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('revoke all on table public.movement_request_dedup from %I', v_role);
      EXECUTE format('revoke all on table public.material_quick_config from %I', v_role);
      EXECUTE format('revoke all on table public.material_quick_config_meta from %I', v_role);
    END IF;
  END LOOP;
END;
$$;

ALTER TABLE public.movement_request_dedup ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_quick_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_quick_config_meta ENABLE ROW LEVEL SECURITY;

-- 更新写路径统一入口：增加 clientRequestId 幂等防重（advisory lock 内先查后写）。
CREATE OR REPLACE FUNCTION public.apply_movement(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  c_lock_key constant bigint := 1;
  v_op text := payload ->> 'op';
  v_actor uuid := nullif(payload ->> 'actorId', '')::uuid;
  v_id uuid := nullif(payload ->> 'id', '')::uuid;
  v_client_request_id varchar(128) := nullif(btrim(coalesce(payload ->> 'clientRequestId', '')), '');
  v_dedup_ids uuid[];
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

  IF v_client_request_id IS NOT NULL AND char_length(v_client_request_id) > 128 THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = jsonb_build_object(
        'code', 'VALIDATION_ERROR',
        'message', 'clientRequestId 长度不能超过 128 个字符。',
        'details', jsonb_build_object('field', 'clientRequestId')
      )::text;
  END IF;

  PERFORM pg_advisory_xact_lock(c_lock_key);

  v_destination := nullif(btrim(coalesce(payload ->> 'destination', '')), '');

  IF v_op = 'create' THEN
    IF v_client_request_id IS NOT NULL THEN
      SELECT movement_ids INTO v_dedup_ids
        FROM public.movement_request_dedup
       WHERE client_request_id = v_client_request_id;
      IF FOUND AND array_length(v_dedup_ids, 1) >= 1 THEN
        RETURN public.movement_json(v_dedup_ids[1]);
      END IF;
    END IF;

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

    IF v_client_request_id IS NOT NULL THEN
      INSERT INTO public.movement_request_dedup
        (client_request_id, op, movement_ids, created_by)
      VALUES
        (v_client_request_id, 'create', ARRAY[v_movement_id], v_actor);
    END IF;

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
    -- create_batch：支持 clientRequestId 幂等防重；入库同事务双写 worker_productions；出库去向可空
    IF v_client_request_id IS NOT NULL THEN
      SELECT movement_ids INTO v_dedup_ids
        FROM public.movement_request_dedup
       WHERE client_request_id = v_client_request_id;
      IF FOUND THEN
        SELECT jsonb_agg(public.movement_json(mid) ORDER BY ord)
          INTO v_batch_result
          FROM unnest(v_dedup_ids) WITH ORDINALITY AS existing_batch(mid, ord);
        RETURN coalesce(v_batch_result, '[]'::jsonb);
      END IF;
    END IF;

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

    IF v_client_request_id IS NOT NULL THEN
      INSERT INTO public.movement_request_dedup
        (client_request_id, op, movement_ids, created_by)
      VALUES
        (v_client_request_id, 'create_batch', v_movement_ids, v_actor);
    END IF;

    SELECT jsonb_agg(public.movement_json(mid) ORDER BY ord)
      INTO v_batch_result
      FROM unnest(v_movement_ids) WITH ORDINALITY AS inserted(mid, ord);

    RETURN coalesce(v_batch_result, '[]'::jsonb);
  END IF;
END;
$$;

-- 安全红线：CloudBase public schema 默认授予新建/重建函数 EXECUTE 给客户端角色，必须显式收回。
CREATE OR REPLACE FUNCTION public.save_material_quick_config(
  p_direction    text,
  p_material_ids uuid[],
  p_actor_id     uuid
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF p_direction IS NULL OR p_direction NOT IN ('in', 'out') THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = jsonb_build_object(
        'code', 'VALIDATION_ERROR',
        'message', 'direction 必须是 in 或 out。',
        'details', jsonb_build_object('field', 'direction')
      )::text;
  END IF;

  DELETE FROM public.material_quick_config
   WHERE direction = p_direction;

  INSERT INTO public.material_quick_config (direction, rank, material_id, updated_by, updated_at)
  SELECT p_direction,
         row_number() OVER (ORDER BY min_ord)::int,
         m.id,
         p_actor_id,
         now()
    FROM (
      SELECT id, min(ord) AS min_ord
        FROM unnest(coalesce(p_material_ids, ARRAY[]::uuid[])) WITH ORDINALITY AS u(id, ord)
       GROUP BY id
    ) dedup
    JOIN public.materials m ON m.id = dedup.id
   ORDER BY min_ord;

  INSERT INTO public.material_quick_config_meta (direction, configured, updated_by, updated_at)
  VALUES (p_direction, true, p_actor_id, now())
  ON CONFLICT (direction) DO UPDATE
    SET configured = true,
        updated_by = EXCLUDED.updated_by,
        updated_at = now();

  SELECT coalesce(
           jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name) ORDER BY c.rank ASC),
           '[]'::jsonb
         )
    INTO v_result
    FROM public.material_quick_config c
    JOIN public.materials m ON m.id = c.material_id
   WHERE c.direction = p_direction;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_movement(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_material_quick_config(text, uuid[], uuid) FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('revoke all on function public.apply_movement(jsonb) from %I', v_role);
      EXECUTE format('revoke all on function public.save_material_quick_config(text, uuid[], uuid) from %I', v_role);
    END IF;
  END LOOP;
END;
$$;
