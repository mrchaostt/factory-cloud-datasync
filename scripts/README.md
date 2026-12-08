# 运维脚本

三个脚本都只从环境变量读连接信息与凭据，**不含任何硬编码账号 / 密码 / 连接串**，也不会把密码打印到日志。

## 数据库连接（三个脚本共用）

| 变量 | 说明 |
|---|---|
| `PGHOST` / `PGPORT` / `PGDATABASE` / `PGUSER` / `PGPASSWORD` | CloudBase PostgreSQL 连接参数（本地测试用嵌入式 PG 的临时实例） |

## seed-materials.mjs

把工厂在用的 `简易出入库表(1).xlsx` 的「商品名称」表导入 `materials`：跳过表头与空行、去首尾空格、按出现顺序去重，`INSERT ... ON CONFLICT (name) DO NOTHING`（可重复执行）。

```bash
MATERIALS_XLSX="/path/to/简易出入库表(1).xlsx" node scripts/seed-materials.mjs
# 或
node scripts/seed-materials.mjs "/path/to/简易出入库表(1).xlsx"
```

2026-11-27 实跑：读 88 行有效数据，去重后 **87 个名称**（`钢丝2.35` 出现两次）。

## create-accounts.mjs

预建账号（已存在则跳过，不改密码）。角色可选 `boss`（老板，唯一）、`admin`（管理员）、`logger`（录入员）：

```bash
# 老板账号（可选）：不设置 BOSS_USERNAME 时跳过
BOSS_USERNAME=... BOSS_PASSWORD=... BOSS_DISPLAY_NAME=... \
ADMIN_USERNAME=... ADMIN_PASSWORD=... ADMIN_DISPLAY_NAME=... \
LOGGER_USERNAME=... LOGGER_PASSWORD=... LOGGER_DISPLAY_NAME=... \
node scripts/create-accounts.mjs
```

- 用户名 ≤50 字符；密码 ≥6 位；`*_DISPLAY_NAME` 缺省时用用户名。
- 旧变量名 `VIEWER_*`（映射 `admin`）与 `EDITOR_*`（映射 `logger`）仍兼容。
- 权限落库口径与迁移/云函数一致：`logger` 写 `["movements:write"]`，`boss` / `admin` 写 `[]`。
- 密码用 `crypto.scrypt`（`N=16384, r=8, p=1, keylen=64` + 16 字节随机盐）。

## reset-password.mjs

按用户名重置密码（找不到用户名时退出码 1）：

```bash
RESET_USERNAME=... RESET_PASSWORD=... node scripts/reset-password.mjs
```

## 密码哈希格式（云函数登录校验必须复用）

```text
scrypt$<N>$<r>$<p>$<salt base64>$<derived key base64>
例：scrypt$16384$8$1$<16 字节盐>$<64 字节派生键>
```

参数写在哈希里，校验时按哈希内参数重算并 `timingSafeEqual` 比较（见 `scripts/lib/password.mjs` 的 `verifyPassword`）。

## 本地验证（embedded-postgres）

`scripts/test/foundation.test.mjs` 会在临时目录启动嵌入式 PostgreSQL（项目内自包含，无需 brew / docker），
实跑迁移、种子、账号、重置脚本并断言 schema / 87 条种子 / scrypt 校验。

```bash
npm run test:integration
# 附带真实 Excel 校验 87 条（未设置时该子测试跳过，其余仍全跑）：
MATERIALS_XLSX="/path/to/简易出入库表(1).xlsx" npm run test:integration
```

`scripts/lib/xlsx.mjs` 是零依赖的 XLSX 读取器（`node:zlib` 解压 + 轻量 XML 解析），只服务种子脚本。