-- CloudBase PostgreSQL 初始化迁移（决策 D1：物料主数据独立成表，流水按 material_id 关联 + material_name 快照）
-- 依赖 PostgreSQL 13+（gen_random_uuid() 内置）。
-- 约定：所有时间由服务端维护；库存不建冗余表，按 material_id 聚合未删除流水。

CREATE TABLE users (
  id            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  username      varchar(50)  UNIQUE NOT NULL,
  password_hash text         NOT NULL,
  display_name  varchar(50)  NOT NULL,
  role          text         NOT NULL,
  enabled       boolean      NOT NULL DEFAULT true,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT users_role_check CHECK (role IN ('editor', 'viewer')),
  CONSTRAINT users_username_check CHECK (username = btrim(username) AND char_length(username) BETWEEN 1 AND 50),
  CONSTRAINT users_display_name_check CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 50)
);

-- 物料主数据：名称唯一，写入前必须去首尾空格（脚本与 POST /materials 共用此口径）
CREATE TABLE materials (
  id         uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  name       varchar(100) UNIQUE NOT NULL,
  created_at timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT materials_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100)
);

CREATE TABLE movements (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  direction     text          NOT NULL,
  occurred_on   date          NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Shanghai')::date,
  material_id   uuid          NOT NULL REFERENCES materials (id),
  -- 名称快照：物料改名不回写历史流水；结存展示取快照名称
  material_name varchar(100)  NOT NULL,
  quantity      numeric(18,3) NOT NULL,
  weight_kg     numeric(18,3) NOT NULL,
  created_by    uuid          NOT NULL REFERENCES users (id),
  updated_by    uuid          NOT NULL REFERENCES users (id),
  created_at    timestamptz   NOT NULL DEFAULT now(),
  updated_at    timestamptz   NOT NULL DEFAULT now(),
  deleted_at    timestamptz   NULL,
  deleted_by    uuid          NULL REFERENCES users (id),
  CONSTRAINT movements_direction_check CHECK (direction IN ('in', 'out')),
  CONSTRAINT movements_material_name_check CHECK (material_name = btrim(material_name) AND char_length(material_name) BETWEEN 1 AND 100),
  CONSTRAINT movements_quantity_check CHECK (quantity > 0),
  CONSTRAINT movements_weight_kg_check CHECK (weight_kg > 0)
);

-- 流水列表：按 occurred_on DESC, id DESC 取未删除记录
CREATE INDEX idx_movements_occurred_on
  ON movements (occurred_on DESC, id DESC)
  WHERE deleted_at IS NULL;

-- 结存聚合：按物料分组，覆盖列避免回表
CREATE INDEX idx_movements_material_id
  ON movements (material_id)
  INCLUDE (direction, quantity, weight_kg)
  WHERE deleted_at IS NULL;