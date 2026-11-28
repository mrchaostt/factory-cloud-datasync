-- 第三期口径：角色统一为 admin / logger、账号支持软删除、工人新增联系电话。
-- 1) workers.phone 选填，去首尾空格且长度 1..30（NULL 表示未填写）。
-- 2) users 角色由 editor/viewer 迁移为 logger/admin；删除账号保留历史流水关联，
--    username 唯一性改为仅约束未删除账号，允许删除后同名重建。
-- 约定延续前两期：客户端角色不授予表级权限，读写均由云函数以表 owner 完成。

-- 工人联系电话：选填；未填写为 NULL。
ALTER TABLE public.workers ADD COLUMN IF NOT EXISTS phone varchar(30) NULL;

ALTER TABLE public.workers DROP CONSTRAINT IF EXISTS workers_phone_check;

ALTER TABLE public.workers ADD CONSTRAINT workers_phone_check
  CHECK (phone IS NULL OR (phone = btrim(phone) AND char_length(phone) BETWEEN 1 AND 30));

-- 账号软删除：删除后保留记录，历史流水的 created_by / updated_by 关联不报错。
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz NULL;

-- 角色迁移：editor -> logger，viewer -> admin。
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;

UPDATE public.users SET role = 'admin' WHERE role = 'viewer';
UPDATE public.users SET role = 'logger' WHERE role = 'editor';

-- 存量默认演示用户名平滑迁移：仅当目标用户名不存在时改名，重复执行无副作用。
UPDATE public.users SET username = 'admin' WHERE username = 'viewer01' AND NOT EXISTS (SELECT 1 FROM public.users WHERE username = 'admin');
UPDATE public.users SET username = 'logger' WHERE username = 'editor01' AND NOT EXISTS (SELECT 1 FROM public.users WHERE username = 'logger');

ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'logger'));

-- username 唯一性仅覆盖未删除账号：删除 logger 后原用户名可释放给新账号。
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_username_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_active ON public.users (username) WHERE deleted_at IS NULL;
