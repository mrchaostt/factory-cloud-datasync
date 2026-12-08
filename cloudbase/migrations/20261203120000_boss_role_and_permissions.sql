-- 四期口径：新增 boss（老板）角色与细粒度权限（permissions）。
-- 1) users.permissions jsonb：权限码数组，取值 'movements:write' / 'workers:manage'。
-- 2) 角色由 admin / logger 扩展为 boss / admin / logger，其中 boss 为唯一老板账号。
-- 3) 存量 admin 账号平滑升级为 boss（仅当当前没有 boss 时），其余账号按角色回填默认权限。
-- 4) boss 唯一性由部分唯一索引在库层面兜底（仅约束未删除账号），在用 boss 不允许被停用。
-- 5) users.token_version：令牌版本号，改密/重置密码/停用/删除时自增，用于立即失效旧 JWT（角色与权限变更通过每次请求实时查库生效）。
-- 约定延续前几期：客户端角色不授予表级权限，读写均由云函数以表 owner 完成；
-- 新增列沿用 users 已有 RLS 与 REVOKE 口径，无需额外表级授权变更。
-- 幂等：ADD COLUMN IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / CREATE INDEX IF NOT EXISTS，
-- 回填与升级语句均带状态前置条件，重复执行无副作用。

-- 令牌版本：改密、重置密码、停用或删除账号时自增，使已签发的旧 JWT 立即失效（角色与权限变更通过每次请求实时查库生效）。
-- 存量行统一从 1 开始，登录签发的 token 记录当时版本，校验时与库内值比对。
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS token_version bigint NOT NULL DEFAULT 1;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_token_version_check;

ALTER TABLE public.users ADD CONSTRAINT users_token_version_check CHECK (token_version >= 1);

-- 权限列：先以 NULL 加入，回填后再收紧为 NOT NULL DEFAULT '[]'，避免存量行违反非空约束。
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS permissions jsonb NULL;

-- 存量回填：logger 默认拥有流水写权限（与三期行为一致），其余角色默认无附加权限。
UPDATE public.users SET permissions = '["movements:write"]'::jsonb
 WHERE permissions IS NULL AND role = 'logger';

UPDATE public.users SET permissions = '[]'::jsonb
 WHERE permissions IS NULL;

ALTER TABLE public.users ALTER COLUMN permissions SET DEFAULT '[]'::jsonb;

ALTER TABLE public.users ALTER COLUMN permissions SET NOT NULL;

-- 权限列必须是 jsonb 数组，拒绝对象与标量。
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_permissions_check;

ALTER TABLE public.users ADD CONSTRAINT users_permissions_check
  CHECK (jsonb_typeof(permissions) = 'array');

-- 角色约束：放开 boss。先重建约束再执行角色升级，避免存量数据违反新约束。
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('boss', 'admin', 'logger'));

-- 平滑升级：仅当系统内没有在用的 boss 时，把「在用且启用」的 admin 账号升级为 boss；其他 admin 保持 admin。
-- 已停用账号保持原角色，避免升级后立即违反 users_boss_enabled_check。
UPDATE public.users
   SET role = 'boss',
       permissions = '[]'::jsonb
 WHERE username = 'admin'
   AND deleted_at IS NULL
   AND enabled = true
   AND role = 'admin'
   AND NOT EXISTS (
     SELECT 1 FROM public.users WHERE role = 'boss' AND deleted_at IS NULL
   );

-- 老板唯一性：库层面保证最多一位在用 boss（删除账号不占用名额）。
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_boss
  ON public.users (role)
  WHERE role = 'boss' AND deleted_at IS NULL;

-- 在用 boss 不允许被停用：与「老板是唯一最高权限账号」的口径配套，避免系统失去 boss。
-- 放在角色升级之后，保证升级语句先把存量账号置为合规状态，重复执行无副作用。
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_boss_enabled_check;

ALTER TABLE public.users ADD CONSTRAINT users_boss_enabled_check
  CHECK (role <> 'boss' OR deleted_at IS NOT NULL OR enabled = true);
