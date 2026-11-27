-- P0 安全收口：收回 anon / authenticated 对业务表的表级权限，并开启行级安全（默认拒绝）。
-- 背景：本环境为 CloudBase SHARED PostgreSQL，平台默认为 anon / authenticated 授予了
-- 业务表的 SELECT（含 users.password_hash）与 authenticated 的全量 DML。
-- 本项目的鉴权在云函数内用业务 JWT 完成（以表 owner 身份经管理通道访问，owner 天然绕过 RLS），
-- 因此客户端角色一律不需要任何表级权限。
-- 幂等：重复执行 REVOKE / ENABLE ROW LEVEL SECURITY 均为无害操作。

REVOKE ALL ON TABLE public.users, public.materials, public.movements FROM anon, authenticated;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.movements ENABLE ROW LEVEL SECURITY;