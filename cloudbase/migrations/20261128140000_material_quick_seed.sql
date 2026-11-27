-- 「常用物料」冷启动兜底：原型里两个方向的 Top10 是写死的（老板已批准），
-- 而实时聚合在无流水的新环境返回空列表，客户第一天录单就看不到常用 chips。
-- 这里把原型清单固化为独立小表：不写 materials（不动主数据）、不写 movements（不伪造台账），
-- 只在 GET /materials/quick 实时频次不足 10 条时按 rank 补齐。
-- 名称与 design/prototype/js/core/demo-data.js 逐字一致（注意「钢丝3.8（82B)」全角左括号＋半角右括号）。

CREATE TABLE public.material_quick_seed (
  direction     text         NOT NULL,
  rank          smallint     NOT NULL,
  material_name varchar(100) NOT NULL,
  CONSTRAINT material_quick_seed_pkey PRIMARY KEY (direction, rank),
  CONSTRAINT material_quick_seed_direction_check CHECK (direction IN ('in', 'out')),
  CONSTRAINT material_quick_seed_rank_check CHECK (rank BETWEEN 1 AND 10),
  CONSTRAINT material_quick_seed_name_check CHECK (char_length(btrim(material_name)) BETWEEN 1 AND 100)
);

INSERT INTO public.material_quick_seed (direction, rank, material_name) VALUES
  ('in', 1, '钢丝2.2'),
  ('in', 2, '钢丝1.95'),
  ('in', 3, '钢丝1.6'),
  ('in', 4, '钢丝4.8'),
  ('in', 5, '钢丝3.8（82B)'),
  ('in', 6, '钢丝1.4'),
  ('in', 7, '钢丝2.1'),
  ('in', 8, '钢丝1.75'),
  ('in', 9, '钢丝3.2'),
  ('in', 10, '钢丝4.0'),
  ('out', 1, '钢丝1.95'),
  ('out', 2, '钢丝1.6'),
  ('out', 3, '钢丝2.2'),
  ('out', 4, '钢丝3.8（82B)'),
  ('out', 5, '钢丝4.0'),
  ('out', 6, '钢丝4.8'),
  ('out', 7, '钢丝1.75'),
  ('out', 8, '钢丝2.05'),
  ('out', 9, '钢丝3.0'),
  ('out', 10, '钢丝2.1')
ON CONFLICT (direction, rank) DO UPDATE SET material_name = EXCLUDED.material_name;

-- 与 P0 口径一致：客户端角色不需要读这张兜底表，服务端以 owner（BYPASSRLS）读取。
REVOKE ALL ON TABLE public.material_quick_seed FROM anon, authenticated;
ALTER TABLE public.material_quick_seed ENABLE ROW LEVEL SECURITY;