-- CloudBase 在本环境 public schema 上给表 owner 配置了
-- ALTER DEFAULT PRIVILEGES ... GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role，
-- 因此 20261128120000 里 REVOKE ... FROM PUBLIC 对这三个角色无效（实测 proacl 仍有 X 授权）。
-- §6 写入口只允许表 owner（云函数经 ExecutePGSql 固定以该角色执行）调用，
-- 这里在建函数之后逐个角色收回；角色不存在则跳过，保证嵌入式 PG 也能重放。
-- 说明：service_role 仍有全量表级 DML 与 BYPASSRLS（#7-6 P0 的已知遗留），本次只收回函数执行权。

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