-- 导出超过单次响应上限时的短期分块暂存：
-- CloudBase HTTP 云函数单次响应受平台限制（约 6MB），大文件直接放 base64 会被截断。
-- 云函数先按业务日生成完整 XLSX，再切成有界小片写入本表；全部写完才把 job 标记 ready，
-- 客户端按顺序下载分片、校验顺序/长度/SHA-256 后在本机拼回同一个文件。
--
-- 关键约束：
-- - 隐藏状态只放数据库，不依赖云函数实例亲和（可跨请求、可重启）；
-- - 分片只能由 job 的所有者经现有业务 JWT 读取，anon / authenticated 无表权限；
-- - expires_at 到期后不可读取，并由下一次导出或显式清理删除，避免长期占用空间。

CREATE TABLE public.export_jobs (
  id           uuid        PRIMARY KEY,
  owner_id     uuid        NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  occurred_on  date        NOT NULL,
  file_name    text        NOT NULL,
  row_count    integer     NOT NULL,
  total_bytes  bigint      NOT NULL,
  sha256       text        NOT NULL,
  chunk_size   integer     NOT NULL,
  total_chunks integer     NOT NULL,
  status       text        NOT NULL DEFAULT 'building',
  created_at   timestamptz NOT NULL DEFAULT now(),
  ready_at     timestamptz NULL,
  expires_at   timestamptz NOT NULL,
  CONSTRAINT export_jobs_status_check CHECK (status IN ('building', 'ready', 'failed')),
  CONSTRAINT export_jobs_row_count_check CHECK (row_count >= 0),
  CONSTRAINT export_jobs_total_bytes_check CHECK (total_bytes > 0),
  CONSTRAINT export_jobs_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT export_jobs_chunk_size_check CHECK (chunk_size > 0),
  CONSTRAINT export_jobs_total_chunks_check CHECK (total_chunks > 0),
  CONSTRAINT export_jobs_ready_at_check CHECK (status <> 'ready' OR ready_at IS NOT NULL)
);

CREATE INDEX idx_export_jobs_expires_at ON public.export_jobs (expires_at);
CREATE INDEX idx_export_jobs_owner_created ON public.export_jobs (owner_id, created_at DESC);

CREATE TABLE public.export_chunks (
  job_id      uuid        NOT NULL REFERENCES public.export_jobs (id) ON DELETE CASCADE,
  chunk_index integer     NOT NULL,
  content     text        NOT NULL,
  byte_size   integer     NOT NULL,
  sha256      text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, chunk_index),
  CONSTRAINT export_chunks_index_check CHECK (chunk_index >= 0),
  CONSTRAINT export_chunks_content_check CHECK (length(content) > 0),
  CONSTRAINT export_chunks_byte_size_check CHECK (byte_size > 0),
  CONSTRAINT export_chunks_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$')
);

-- 与 P0 收口口径一致：业务表只由表 owner（云函数经 ExecutePGSql）访问。
ALTER TABLE public.export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.export_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.export_jobs, public.export_chunks FROM anon, authenticated;
