# material-api（CloudBase HTTP 云函数）

登录鉴权、物料主数据与库存事务接口。运行时零第三方依赖，数据库访问统一走
「TC3 签名调云 API `tcb:ExecutePGSql`」，不再直连 PostgreSQL
（SHARED 实例没有云函数可达的内网地址，实测见 `docs/7-6-deployment.md`）。

## 目录

```text
index.js              HTTP 路由、JWT、字段校验、错误信封（契约与 packages/shared 一致）
db/execute-pgsql.js   TC3 签名、超时、结果归一（numeric 保字符串）、错误映射
db/store.js           全部 SQL 与字面量转义；写路径调用服务端函数 apply_movement
db/index.js           默认 store 装配（运行时临时凭据）
scf_bootstrap         SCF 启动脚本（LF、执行位、/var/lang/node24/bin/node）
test/api.test.mjs     嵌入式 PostgreSQL 集成测试（HTTP 全链路 + §9 语义）
test/execute-pgsql.test.mjs  适配层单测（签名向量、归一、错误映射、超时不重试）
test/quick-fallback.test.mjs 常用物料冷启动兜底与频次优先
```

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `JWT_SECRET` | 是 | HS256 签名密钥，部署时经 `{{env.JWT_SECRET}}` 注入，不入仓 |
| `CLOUDBASE_ENV_ID` | 是 | 目标环境 ID（`cloudbaserc.json` 固定写入） |
| `CLOUDBASE_REGION` | 否 | 默认 `ap-shanghai`，与云 API 地域一致 |
| `TENCENTCLOUD_SECRETID` / `SECRETKEY` / `SESSIONTOKEN` | 运行时注入 | 平台给函数的临时凭据，代码只读不存 |
| `EXECUTE_PGSQL_TIMEOUT_MS` | 否 | 单次调用的总预算，默认 8000ms（1000~30000 之间生效） |

数据库口令、`PG*` 变量已全部移除；函数侧无任何存储型密钥。

## 角色与权限（四期口径）

角色：`boss`（老板，唯一，库层部分唯一索引兜底）/ `admin`（管理员）/ `logger`（录入员）。
细粒度权限存于 `users.permissions jsonb`：`movements:write`、`workers:manage`；
`boss` / `admin` 视为拥有全部业务权限，`permissions` 恒为 `[]`。

| 能力 | boss | admin | logger |
|---|---|---|---|
| 桌面端写流水（`movements:write`） | ✅ | ✅ | 按权限 |
| 手机端登录 / 访问 | ✅ | ✅ | ❌ 403 |
| 手机端写流水 | ❌ 403 | ❌ 403 | ❌ 403 |
| 职工写操作与产量查询（`workers:manage`） | ✅ | ✅ | 按权限 |
| 账号管理接口（`/users*`） | ✅ | ✅（仅 logger） | ❌ 403 |
| 新增 / 删除 / 升降级 admin | ✅ | ❌ 403 | ❌ 403 |
| 编辑自身显示名 / 改自身密码 | ✅ | ✅ | ❌ |
| 停用 / 删除 / 降级 boss | ❌ 400 | ❌ 400/403 | ❌ |

- 层级判定全部收敛在 `db/store.js` 的单条 data-modifying CTE 内（`updateUser` / `deleteUser` /
  `resetUserPassword`），一次 `ExecutePGSql` 调用即一个事务，避免「先查后写」的竞态。
- `enabled: true → false` 会同步推进 `password_updated_at`，旧 Token 立即 401；
  重新启用不会复活停用前的 Token。
- 登录与 `GET /auth/me` 返回 `{ id, username, displayName, role, permissions }`，
  `permissions` 已归一化（`ExecutePGSql` 可能以字符串回传 jsonb，`normalizePermissions` 先解析再过滤）。

## 调用成本：限频 20 次/秒 + 每请求一跳

`ExecutePGSql` 官方限频 **20 次/秒**（API＋地域＋子账号维度）；每次调用是一次
HTTPS 往返，`ExecutionTimeMs` 只有个位数毫秒（实测 2~19ms），主要成本是网络与平台排队。

单请求的调用次数：

| 请求 | ExecutePGSql 调用次数 |
|---|---|
| `GET /health` | 1 |
| `POST /auth/login` | 1 |
| 所有受保护读接口（`/movements`、`/stock`、`/materials`…） | 2~3（鉴权回库 + count + list） |
| 写接口（`POST/PATCH/DELETE /movements`） | 2（鉴权回库 + `apply_movement`，单事务） |
| `POST /materials` | 2 |

实测（2026-11-28，云上 app 域，warm，各 10 次取中位数）：

```text
404 路由（不查库，仅网关+函数）  median 566ms
GET /health（1 次 ExecutePGSql） median 710ms   → 单跳约 +144ms
GET /movements 单次实测 1.9~4.2s（含网关与冷启动抖动，与是否查库无强相关）
```

评估：本项目是**单厂低频**场景（录入/查看，峰值也远低于 1 请求/秒，写请求通常每分钟几次），
按最重的读请求 3 跳计算约 3 次/请求，离 20 次/秒 有一个数量级余量；
写路径固定 2 跳且一次调用即一个事务，并发两笔出库也能串行化（§9-4 实测只过一个）。
若未来出现多厂共享同一环境或批量导入，需要先按 20/s 做排队/批量化，否则会触发限频。

## 错误约定

PL/pgSQL 用单行 JSON 放进 `RAISE ... MESSAGE`（平台只透传 MESSAGE 与 SQLSTATE，DETAIL 会丢）：

| SQLSTATE | 场景 | 对外 |
|---|---|---|
| `22023` | 入参非法/物料不存在 | 400 `VALIDATION_ERROR` |
| `P0002` | 流水不存在或已删 | 404 `NOT_FOUND` |
| `P0001` | 负结存等业务冲突 | 409 `INSUFFICIENT_STOCK`（details 含 materialId/materialName/结存/items） |
| `42501` / `28xxx` | 权限/认证 | 403 / 401 |
| 其它 | 未预期 | 500 `INTERNAL_ERROR`（只记平台码、SQLSTATE、RequestId） |

`mapSqlError()` 在 `db/execute-pgsql.js`，HTTP 信封组装在 `index.js`。

## 常用物料（GET /materials/quick）的冷启动规则

两个方向的 Top10 chips 是录入表单的默认候选，新环境零流水时也必须可用（原型是写死清单）：

1. 先按该方向**未删除流水**的使用次数取 Top10（同次数按最近发生日期、名称、`material_id` 排序）；
2. 不足 10 条时，用 `material_quick_seed` 按 `rank` 补齐，跳过已在实时结果里的物料，保持种子顺序；
3. 种子清单与 `design/prototype/js/core/demo-data.js` 逐字一致（老板批准），且只取 `materials`
   里真实存在的同名物料，保证 chips 带回可用的 `material_id`；
4. 真实数据积累后自然退化为纯频次排序；响应契约不变 `{direction, items:[{id,name}]}`。

种子落在独立小表（迁移 `20261128140000_material_quick_seed.sql`），不写 `materials`、不伪造 `movements`，
并对 `anon` / `authenticated` 收回读权限、开启 RLS（与 P0 口径一致）。

## 部署与迁移

```bash
# 1) 数据库函数（apply_movement 等，幂等 create or replace）
tcb db pg migration up -e <envId>

# 2) 函数（无依赖，直接打包；env 见 cloudbaserc.json）
set -a; . ~/.config/factory-datasnyc/app.env; set +a
tcb fn deploy material-api --force

# 3) 网关路由（声明式）
tcb deploy --only gateway

# 4) 链路
curl -s https://<app 域>/material-api/health   # {"data":{"status":"ok","database":"up"}}
```

## 本地测试

本地没有云 API 临时凭据，也不允许直连云 PG，因此集成测试把 `store` 注入成
「嵌入式 PostgreSQL 执行器」（`test/helpers/pg-executor.mjs`）：SQL、PL/pgSQL 函数与
结果归一都跑真实实现，只有 TC3 传输层用单测覆盖。

```bash
# 仓库根：npm ci --workspaces=false（或 npm install）
node --test cloudfunctions/material-api/test/api.test.mjs \
           cloudfunctions/material-api/test/execute-pgsql.test.mjs \
           cloudfunctions/material-api/test/quick-fallback.test.mjs
# 或
npm test -w material-api
```

本地直接 `node index.js` 需要真实运行时凭据（`TENCENTCLOUD_*`），仅用于排障。