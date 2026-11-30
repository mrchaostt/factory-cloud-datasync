# material-api（CloudBase HTTP 云函数）

登录鉴权、物料主数据与库存事务接口。运行时零第三方依赖，数据库访问统一走
「TC3 签名调云 API `tcb:ExecutePGSql`」，不再直连 PostgreSQL
（SHARED 实例没有云函数可达的内网地址，实测见 `docs/7-6-deployment.md`）。

## 目录

```text
index.js              HTTP 路由、JWT、字段校验、错误信封（契约与 packages/shared 一致）
db/execute-pgsql.js   TC3 签名、超时、结果归一（numeric 保字符串）、错误映射
db/store.js           全部 SQL 与字面量转义；写路径调用服务端函数 apply_movement；导出大文件分块暂存
db/index.js           默认 store 装配（运行时临时凭据）
lib/movement-workbook.js  按业务日生成同构 XLSX（零依赖 OOXML + ZIP；仅允许列，无工人/创建人/去向）
scf_bootstrap         SCF 启动脚本（LF、执行位、/var/lang/node24/bin/node）
test/api.test.mjs     嵌入式 PostgreSQL 集成测试（HTTP 全链路 + §9 语义）
test/export.test.mjs  导出接口集成测试（权限/日期/姓名排除/XLSX 结构/分批快照导出/并发改动拒绝/字面匹配/高精度与 XML 转义/超过 6MB 分块完整交付/失败与过期）
test/execute-pgsql.test.mjs  适配层单测（签名向量、归一、错误映射、超时不重试）
test/quick-fallback.test.mjs 常用物料冷启动兜底与频次优先
test/movement-workbook-query.test.mjs 查询页整数/高精度公式求值测试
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

## 导出超过 6MB：数据库分块暂存

平台对 HTTP 云函数单次响应有约 6MB 上限，直接把整个 XLSX 放 base64 会在网关被截断。
`GET /movements/export?date=YYYY-MM-DD` 现在按体积二选一：

| 序列化后响应 | 行为 |
|---|---|
| ≤ 5MiB | 原样返回 `{ fileName, base64, rowCount }`（小文件兼容，桌面/手机无需改动） |
| > 5MiB | 生成完整 XLSX 后写入短期分块暂存，返回小清单 `{ fileName, rowCount, exportId, totalChunks, totalBytes, chunkSize, sha256 }` |

客户端 `ApiClient.exportMovementsExcel(date)` 检测到清单后，按 `0..totalChunks-1`
逐片请求 `GET /movements/export/<exportId>/chunks/<index>`（需同一登录账号），校验：

1. 分片序号、总数与清单一致，且严格按顺序下载；
2. 每片解码长度等于声明值，单片的 SHA-256 与清单一致；
3. 拼回后的总字节数与整文件 SHA-256 与清单一致。

任一校验或请求失败都会抛错，不会把半文件交给页面；分片下载失败/过期也按 404 处理。

暂存设计（迁移 `20261130120000_export_chunk_staging.sql`）：

- `export_jobs`：所有者、业务日、文件大小、分片数、整文件 sha256、`status`（building/ready/failed）、
  `expires_at`（默认 15 分钟）；`export_chunks` 按 `(job_id, chunk_index)` 存 base64 小片，外键级联删除；
- 单次写库只写 1MiB 原始字节（base64 约 1.34MiB），不把整文件塞进一条 SQL；
- 全部 `totalChunks` 写完后才把 job 置为 `ready`，读接口只认 `ready` 且未过期且
  `owner_id = 当前用户` 的 job，构建失败会立即删除 job，进程中断则由下一次导出/显式清理删除过期数据；
- 不使用云函数 `/tmp`、内存或实例亲和保存跨请求状态，任意实例都能读取同一份分块；
- 新表与业务表同口径：开启 RLS 并收回 `anon` / `authenticated` 的全部表权限。

剩余平台边界（未做“只提高上限”的假修复）：

- 首个导出请求仍要在一次函数调用内完成取数、生成 XLSX、逐片写库；受函数 30s 超时与
  256MB 内存限制，超大单日导出（粗估数百个 1MiB 分片）可能超过函数超时，需要再评估云存储直传；
- 每个分片是一次 `ExecutePGSql` 往返，暂存写库与下载都受平台 20 次/秒限频约束；
- 客户端超时按“单次请求”计算：首次导出请求至少 45s（覆盖函数 30s 预算），普通接口与分片下载仍用默认 15s；
  每个分片响应都远低于 6MB。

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

顺序要求：`20261130120000_export_chunk_staging.sql` 是新增表，必须先执行迁移再部署函数；
旧函数不引用新表，迁移本身可先行，回滚只回滚函数即可。迁移不修改既有业务数据。

## 本地测试

本地没有云 API 临时凭据，也不允许直连云 PG，因此集成测试把 `store` 注入成
「嵌入式 PostgreSQL 执行器」（`test/helpers/pg-executor.mjs`）：SQL、PL/pgSQL 函数与
结果归一都跑真实实现，只有 TC3 传输层用单测覆盖。

```bash
# 仓库根：npm ci --workspaces=false（或 npm install）
node --test cloudfunctions/material-api/test/api.test.mjs \
           cloudfunctions/material-api/test/execute-pgsql.test.mjs \
           cloudfunctions/material-api/test/quick-fallback.test.mjs \
           cloudfunctions/material-api/test/export.test.mjs \
           cloudfunctions/material-api/test/movement-workbook-query.test.mjs
# 或（material-api 不在根 workspaces 中，需进入目录）
cd cloudfunctions/material-api && npm test
```

本地直接 `node index.js` 需要真实运行时凭据（`TENCENTCLOUD_*`），仅用于排障。