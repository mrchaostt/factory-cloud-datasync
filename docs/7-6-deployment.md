# #7-6 部署联调与端到端验收

目标：把 `material-api` 部署到 CloudBase 环境 `handsome-coral-d3gfzgcs3fa4cb26c`（ap-shanghai，体验版），
走通「默认域名 → 网关路由 → HTTP 云函数 → CloudBase PostgreSQL」链路，并按实现文档 §9 逐条留下实跑证据。

> 状态（2026-11-27 23:00）：本地侧全部完成并留证；**PG 口令已解决**（经 MCP `callCloudApi tcb:ResetPGAccountPassword`
> 重置为本机生成的 26 位强口令，平台 SQL 通路照常），当前唯一缺口是**云函数可达的 PG 内网地址**：
> SQL 会话看到的 `29.31.170.34:50442` 从云函数 TCP 超时，CloudBase API 也没有任何「读连接信息」的 Action。

## 1. 环境

| 项 | 值 |
|---|---|
| 环境 ID | `handsome-coral-d3gfzgcs3fa4cb26c` |
| 地域 / 套餐 | ap-shanghai / 体验版（2027-05-27 到期） |
| PostgreSQL | `postgres-7edlsjgo`（SHARED，PostgreSQL 17.11） |
| 连接参数（SQL 会话视角） | host `29.31.170.34`、port `50442`、db `postgres-7edlsjgo`、会话角色 `cloudbase_postgres_postgres_7edlsjgo` |
| 账号口令 | 2026-11-27 由 `tcb:ResetPGAccountPassword` 重置为本机 26 位强口令，仅存 `~/.config/factory-datasnyc/pg.env`（600） |
| CLI | CloudBase CLI 3.9.5（已 login，账号 uin 100055709557） |
| MCP | `@cloudbase/cloudbase-mcp` v2.37.9（42 个工具，账号级登录 READY，环境已绑定） |
| 函数计划 | `material-api`，Nodejs24.11，超时 30s，内存 256MB，`PGPOOL_MAX=3` |
| 网关路由 | `/material-api` → `function:material-api`，`enableAuth:false`（业务 JWT 自鉴权），不传前缀 |

### 1.1 凭据路径的实测结论（勿重复尝试）

| 尝试 | 结果 |
|---|---|
| `tcb db pg` / `tcb api` 读连接信息 | 无此类命令／`postgres` 云 API 无权限 |
| `CREATE ROLE app_rw ...`（`tcb db execute`） | `ERROR: permission denied to create role (SQLSTATE 42501)`；10 个可登录角色全部 `rolcreaterole=false`，唯一有 CREATEROLE 的 `cloudbase_dashboard_user_postgres_7edlsjgo` 不可 SET ROLE |
| 云函数是否被注入 PG 变量 | 探针实测 63 个环境变量，仅 `TENCENTCLOUD_SECRETID/KEY`，无任何 `PG*/POSTGRES*` |
| 外网 IPv4＋白名单 | 老板否决（安全优先），不再走 |
| CloudBase MCP 建账号 | 无相关工具（`queryPermissions`/`managePermissions` 只管应用侧 auth 用户） |
| CloudBase MCP 重置口令 | **可用**：`callCloudApi(service="tcb", action="ResetPGAccountPassword", params={EnvId,Password})` 成功（RequestId `ae61810a…`）；重置后 `tcb db execute` 不受影响 |
| CloudBase MCP 读连接信息 | 无相关 Action；`postgres:DescribeDBInstances` 被 CAM 拒 |
| 云函数连 `29.31.170.34:50442` | TCP `timeout`；`postgres-7edlsjgo` / `.internal` 均 `ENOTFOUND` |

结论：口令已就绪，卡在「云函数可达的内网地址 / VPC 子网」。候选解决路径：①控制台连接信息取内网 host；
②开外网 IPv4＋仅放行本机与函数出口；③给出 PG 的 VPC/子网 ID，用 `cloudbaserc` 的 `vpc` 字段把函数挂进去；
④改架构走平台 pgdb RESTful `exec-pgsql`（需产品决策，事务与 advisory lock 语义需重评）。

## 1.2 P0 安全收口与 PG 接入可行性实测（2026-11-28）

### ① P0 安全收口（已执行并固化为迁移）

收口前实测：`anon` 对 `users/materials/movements` 全部有 `SELECT`（`users.password_hash` 可被匿名读），
`authenticated` 有全量 DML，`service_role` 有全量 DML 且 `BYPASSRLS`。

执行内容（`cloudbase/migrations/20261128090000_harden_grants_rls.sql`，经 `tcb db pg migration up` 落地，
远端 history 2/2，幂等）：

```sql
REVOKE ALL ON TABLE public.users, public.materials, public.movements FROM anon, authenticated;
ALTER TABLE public.users     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.movements ENABLE ROW LEVEL SECURITY;
```

实测结果：

| 检查 | 结果 |
|---|---|
| `--role anon` 读 `users` / `materials` | `ERROR: permission denied for table … (SQLSTATE 42501)` |
| `--role authenticated` 读 `users` | 同上 42501 |
| `pg_class.relrowsecurity` | 三表均 `true`（无 policy → 默认拒绝；表 owner 天然绕过，服务端通路不受影响） |
| owner（`cloudbase_postgres_postgres_7edlsjgo`）读写 | 正常 |

遗留判断：`service_role` 仍保留全量 DML 且 `BYPASSRLS`（PostgREST 服务端管理角色，对应长期 API Key）。
本轮按任务口径未动；若后续确认不使用 PostgREST 客户端直连，建议一并收回。

### ② TenantType（权威字段原值）

`tcb api tcb DescribeEnvs` / MCP `queryEnv(action="info")` 返回：

```json
{ "Name": "postgres-7edlsjgo", "InstanceName": "postgres-7edlsjgo",
  "Status": 0, "Region": "ap-shanghai", "TenantType": "SHARED", "DocumentExt": true }
```

即**共享租户（SHARED）**，个人版套餐，无实例级内网直连入口。

### ③ pg 接入可行性（探针实测，探针与临时表/函数均已清理）

| 探测项 | 实测结果 |
|---|---|
| 网关 `POST /v1/rdb/rest/rpc/<fn>` 无凭据 | `401 MISSING_CREDENTIALS`（必须带 AccessToken/API Key） |
| 网关 `POST /v1/rdb/exec-pgsql` 无凭据 | 同上 401；文档标注「仅管理员（TC3 签名 / 管理员 Token / API Key）」，固定以 `cloudbase_postgres`（BYPASSRLS）执行 |
| 云函数运行时凭据 | 注入 `TENCENTCLOUD_SECRETID / SECRETKEY / SESSIONTOKEN`（无任何 PG 变量） |
| 函数内用注入凭据 TC3 调 `tcb:ExecutePGSql` | **成功**（HTTP 200，返回 `Rows/Columns/ExecutionTimeMs`，SQL 错误透出 `FailedOperation.PGExecuteSqlError`），全程无需人工配置 Key |
| 单次调用是否一个事务 | **是**：一次调用里 `insert + select count(*)` 得到 1；`insert + select 1/0` 报错后该 insert **已回滚**（复查 count 仍为 1） |
| advisory lock 语义 | 单次调用内 `pg_advisory_xact_lock(42)` 可见（`pg_locks=1`），调用结束后释放（`0`） |
| 服务端函数形态 | `select public.probe_stock('<uuid>'::uuid)` 返回 jsonb 正常（SQL/PL-pgSQL 函数可承载聚合与事务逻辑） |
| 服务端耗时 | `ExecutionTimeMs` 7–19 ms（不含一次 HTTPS 往返） |

结论：**A 方案（网关/云 API Data API＋服务端函数保事务）可行且零密钥**——云函数用运行时注入的临时凭据
TC3 调 `ExecutePGSql`，单次调用即单事务，advisory lock 与多语句原子性都成立。需要注意两点：
① `ExecutePGSql` 官方限频 20 次/秒（API＋地域＋子账号维度），需在应用层做并发/排队评估；
② 每次写请求会多一次平台 API 往返，需重测端到端延迟与超时预算。

## 2. 已完成（含实跑证据）

### 2.1 建表迁移（云 PG）

```bash
tcb db pg migration up -e handsome-coral-d3gfzgcs3fa4cb26c
# → migration up completed; task ID: task-96c9bd4ac61f42cd；+ 20261127121753_init.sql
```

校验：

```bash
tcb db execute -e <envId> --sql "select table_name from information_schema.tables where table_schema='public'"
# → materials / movements / users（owner=cloudbase_postgres_postgres_7edlsjgo）
```

### 2.2 物料与账号（云 PG）

CloudBase PG 只暴露内网地址，本机 `node scripts/*.mjs` 无法直连，故本轮改由 `tcb db execute`
执行等价 SQL（数据与脚本同一口径：`materials` 去重插入、账号 scrypt 哈希取自 `scripts/lib/password.mjs`）：

```bash
MATERIALS_XLSX="/Users/wanlf/Downloads/简易出入库表(1).xlsx" \
  node .tmp/gen-cloud-sql.mjs seed   # 生成 INSERT ... unnest(ARRAY[...]) ON CONFLICT DO NOTHING
tcb db execute -e <envId> --sql "$(cat .tmp/seed.sql)"      # → Affected rows: 87

ACCOUNTS_ENV=~/.config/factory-datasnyc/demo-accounts.env \
  node .tmp/gen-cloud-sql.mjs accounts
tcb db execute -e <envId> --sql "$(cat .tmp/accounts.sql)"  # → Affected rows: 2
```

校验：

```text
materials=87 users=2（editor 1 / viewer 1）movements=0
editor01 scrypt$16384$8$...（130 字符）  viewer01 同格式
```

演示账号：`editor01`（录入员）/ `viewer01`（查看员），20 位随机口令，仅存本机
`~/.config/factory-datasnyc/demo-accounts.env`（600 权限），未入仓库、未发群。

### 2.3 函数部署包准备

```bash
cd cloudfunctions/material-api && npm install --omit=dev --no-package-lock   # → added 14 packages，832K
```

`scf_bootstrap` 已由 #7-2 的测试守护（LF 换行 + 执行位 + `/var/lang/node24/bin/node index.js`），
`cloudbaserc.json` 声明 `type: HTTP`、`runtime: Nodejs24.11`、`timeout: 30`、`installDependency: false`。

### 2.4 桌面端安装包（Windows 原生构建 / macOS 交叉构建）

Windows 原生构建（推荐，2026-11-28 #7-8 实测）：

```powershell
cd apps\desktop
npm run dist          # = npm run build && electron-builder --win nsis --x64
# → release\FactoryMaterial-Desktop-0.1.0-setup.exe（116.5 MB，未签名）
```

macOS arm64 交叉构建：

```bash
cd apps/desktop && npm run build
ELECTRON_BUILDER_NSIS_DIR=/tmp/nsis-bundle \
ELECTRON_BUILDER_NSIS_RESOURCES_DIR="$HOME/Library/Caches/electron-builder/nsis-resources-3.4.1/nsis-resources-3.4.1-2jx2y" \
  npx electron-builder --win nsis --x64
# → release/FactoryMaterial-Desktop-0.1.0-setup.exe（116 MB，未签名）
```

asar 校验：`/dist/electron/main.js`、`/dist/electron/preload.js`、`/dist/renderer/index.html` 均在包内（107 项）。

### 2.5 移动端

```bash
npm run test:unit  -w @factory-cloud-datasnyc/mobile   # → 32 passed（含只读源码审计：无业务写请求/无写入口）
npm run export:android -w @factory-cloud-datasnyc/mobile  # → Android Bundled 658 modules，index-*.hbc 1.6MB
```

Android release APK（Windows 原生，2026-11-28 #7-8 实测）：

```powershell
# 依赖 JDK 17 + Android SDK（platform-tools / platforms;android-36 / build-tools;36.0.0）
$env:EXPO_PUBLIC_API_BASE_URL = 'https://handsome-coral-d3gfzgcs3fa4cb26c-1542663628.ap-shanghai.app.tcloudbase.com/material-api'
cd apps\mobile
npx expo prebuild --platform android --no-install
cd android
.\gradlew.bat assembleRelease --init-script <aliyun-mirror.init.gradle>
# → app\build\outputs\apk\release\app-release.apk
#   64.5 MB，debug keystore 签名，minSdk 24 / targetSdk 36，ABI：arm64-v8a + armeabi-v7a + x86 + x86_64
```

`EXPO_PUBLIC_API_BASE_URL` 在 Metro 打包时内联进 `assets/index.android.bundle`（实测该 URL 出现 1 次），
优先级高于 `app.json` 的 `extra.apiBaseUrl`，release 走 HTTPS 满足 Android 明文流量限制。

实测构建机（Windows 11 Pro 10.0.26200，x64）：Node 24.14.1 / npm 11.11.0 / Temurin JDK 17.0.21 /
Android SDK 36（`D:\Android\Sdk`，platform-tools 37.0.3、build-tools 36.0.0）/ CMake 3.22.1 /
Gradle 9.4.1（wrapper）／electron-builder 26.18.0。

Windows 原生构建的两个环境前提（本机构建环境的坑，不涉及仓库代码）：

- **Maven 仓库**：本机 JVM 到 `plugins.gradle.org`（及偶发 `repo.maven.apache.org`）的 TLS 握手会被网络中断，
  需用 init 脚本把 `pluginManagement` / `buildscript` / `allprojects` / `dependencyResolutionManagement`
  的仓库前置为阿里云镜像（`https://maven.aliyun.com/repository/{public,google,gradle-plugin}`），原仓库留兜底。
- **长路径**：RN 新架构 codegen 的 ninja 对象路径在本仓库布局下最短也有 ~307 字符，SDK 自带 ninja 1.10.2 会报
  `Filename longer than 260 characters`；把 `cmake\<ver>\bin\ninja.exe` 换成 ≥ 1.12（实测 1.13.1 通过）即可，
  仅开 `LongPathsEnabled` 不够（ninja 1.10 仍用 ANSI API 判长）。

### 2.6 验收工具

- `scripts/acceptance-e2e.mjs`：§9 十条 + 物料三键，全部走 HTTP（不直连库），对任意 `API_BASE_URL` 可跑，
  输出 `[PASS]/[FAIL]` 清单与可选 `--json` 报告。
- `scripts/desktop-walkthrough.mjs`：CDP 驱动真实 Electron，完成「登录 → 首页 → 流水 → 结存 →
  内联新建物料 → 新增入库 → 回查流水/结存」并逐屏截图；对云 API 的走查证据（10 张）已持久化到
  `docs/7-6-walkthrough/`（2026-11-28 #7-7 重跑，含冷启动常用物料 chips 的表单页），顺序：
  `01-login` / `02-home` / `03-movements` / `04-stock` / `05-editor-empty` / `05b-create-material-confirm` /
  `06-editor-filled` / `07-after-save` / `08-movements-after-save` / `09-stock-after-save`。

## 3. 本地验证结果（嵌入式 PostgreSQL）

```bash
node --test cloudfunctions/material-api/test/api.test.mjs
# → tests 20, pass 19, skipped 1（shared 未构建时的口径比对）

API_BASE_URL=http://127.0.0.1:<port> EDITOR_USERNAME=editor_t ... node scripts/acceptance-e2e.mjs
# → 10/10 通过（selftest1/2/3 连跑三次结果一致）
```

| 检查 | 结果 |
|---|---|
| §9-1 录入入库 A/S/10 件/20 千克，查看员可见同记录与结存 | PASS |
| §9-2 出库超量 409 且无新增记录 | PASS |
| §9-3 改/删历史入库致负结存整单回滚；合法修改提交 | PASS |
| §9-4 两并发出库超库存只过一个 | PASS |
| §9-5 改物料同时校验新旧分组 | PASS |
| §9-6 查看员写 403、未登录 401 | PASS |
| §9-7 筛选/分页/今日统计/结存与台账一致，软删排除 | PASS |
| 物料-唯一 / 内联新建 / quick Top10 | PASS |

桌面实机走查（本地 API）：

```text
movementRow: 2026-11-27 入库 走查物料-script 10.000 20.000 王建国
stockRow:    走查物料-script 10.000 件 20.000 千克 0.000 件 0.000 千克 10.000 件 20.000 千克
```

§9-8 断网保存（TCP 代理中途掐断，模拟断网）：

```json
{ "dialogStillOpen": true, "retainedQuantity": "5.000",
  "bannerText": "网络不可用，记录未保存网络不可用，请检查连接后重试。", "serverRecords": 0 }
```

## 4. 平台行为实测（临时探针函数）

为在凭据到位前先钉住平台不确定项，部署了一个临时 HTTP 函数 `deploy-probe`（同样的
`scf_bootstrap` + Nodejs24.11 + `installDependency:false`），实测后删除：

| 观察点 | 实测结果 |
|---|---|
| HTTP 函数运行时 | `process.version = v24.11.1`，`/var/lang/node24/bin/node` 生效 |
| 访问域名 | `https://handsome-coral-d3gfzgcs3fa4cb26c-1542663628.ap-shanghai.app.tcloudbase.com`（app 域） |
| 路由前缀 | `enablePathTransmission:false` 时 `GET /probe/health` → 函数收到 `req.url=/health`（前缀被剥掉） |
| 路由声明方式 | 必须用 `tcb deploy --only gateway`（按 `cloudbaserc.json` 的 gateway 收口）；`tcb routes add` 对 app 域报「system internal domain 不支持手工创建」 |
| 反例 | `tcb fn deploy --httpFn --path /probe` 自动建出的路由挂在 `*.service.tcloudbase.com` 且类型为 `SCF`，访问返回 `FUNCTIONS_PARAM_INVALID`，不可用于 HTTP 函数 |

结论：现有函数代码（按 `url.pathname` 路由 `/health`、`/auth/login` 等）无需改造；
部署后客户端基址为 `https://<app 域>/material-api`。

白名单来源实测（PG 实例内网地址为空，只能走「外网 IPv4＋白名单」）：

| 来源 | IP | 用途 |
|---|---|---|
| 本机公网出口 | `67.230.161.234` | 本机跑 seed/账号/迁移校验脚本 |
| 云函数出口 | `49.235.84.193` | 部署后 `material-api` 连库（`GET /probe/ip` 两次一致） |

探针函数当前**保留在环境里**用于白名单联调，`material-api` 上线并验证后删除；删除后 app 域上的
`/probe` 路由可能残留（`tcb routes delete` 对该域静默无效，`tcb deploy --only gateway` 不回收），
需控制台清理或忽略，不影响 `material-api` 路由。

## 5. 待执行（凭据到位后）

```bash
# 1) 载入本机凭据（不回显）
set -a; . ~/.config/factory-datasnyc/pg.env; set +a
export JWT_SECRET="$(openssl rand -base64 48)"

# 2) 云函数部署（cloudbaserc.json 里的环境变量是 {{env.*}} 模板，口令不入仓）
tcb fn deploy material-api --force

# 3) 网关路由（声明式收口，落在 app 域）
tcb deploy --only gateway

# 4) 链路验证
BASE=https://handsome-coral-d3gfzgcs3fa4cb26c-1542663628.ap-shanghai.app.tcloudbase.com/material-api
curl -s "$BASE/health"        # → {"data":{"status":"ok","database":"up"}}
curl -s -X POST "$BASE/auth/login" -H 'content-type: application/json' \
  -d '{"username":"editor01","password":"***"}'   # → {"data":{"token":"...","user":{...}}}

# 5) 云上 §9 验收
API_BASE_URL="$BASE" EDITOR_USERNAME=editor01 EDITOR_PASSWORD=*** \
VIEWER_USERNAME=viewer01 VIEWER_PASSWORD=*** \
  node scripts/acceptance-e2e.mjs --json .tmp/acceptance-cloud.json

# 6) 桌面端对云 API 实机走查 + 移动端 export 指向同一地址
WALK_API_BASE_URL="$BASE" WALK_USERNAME=editor01 WALK_PASSWORD=*** WALK_CLEAR_SESSION=1 \
  WALK_OUT_DIR=docs/7-6-walkthrough node scripts/desktop-walkthrough.mjs
EXPO_PUBLIC_API_BASE_URL="$BASE" npm run export:android -w @factory-cloud-datasnyc/mobile
```

移动端 APK：EAS 云构建需 Expo 账号，按主控决定暂缓，先以 `expo export` + 只读接口联调留证，APK 列为待办。

## 6. 凭据与安全（2026-11-28 起改为 ExecutePGSql，PG* 已全部移除，见 §7）

- `PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD/JWT_SECRET` 全部经 `{{env.*}}` 模板注入，
  `cloudbaserc.json` 只有变量名，没有任何口令；函数侧 `PGPOOL_MAX=3`、`connectionTimeoutMillis=3000`、
  `statement_timeout=5000` 由代码固定。
- 本机凭据文件：`~/.config/factory-datasnyc/pg.env`、`~/.config/factory-datasnyc/demo-accounts.env`（均 600）。
- 仓库零凭据：`git grep -n "PGPASSWORD="` 仅命中脚本/文档里的变量名与示例占位。
## 7. A 方案落地：云函数改走 ExecutePGSql（2026-11-28）

§1.2 已实测「单次 ExecutePGSql 调用＝一个事务、advisory lock 调用内有效」，据此把 DB 访问层
从 `pg.Pool` 直连整体换掉，API 契约、错误码、响应体与 §6 库存原子语义保持不变。

### 7.1 代码与迁移

| 文件 | 变更 |
|---|---|
| `cloudfunctions/material-api/db/execute-pgsql.js` | TC3-HMAC-SHA256 自签（tcb `2018-06-08`）调 `tcb:ExecutePGSql`；8000ms 超时、不重试；结果按 Columns/ColumnTypes 归一（numeric 保字符串、int/bool/jsonb 还原）；错误→400/401/403/404/409/500 |
| `cloudfunctions/material-api/db/store.js` | 全部 SQL 与字面量转义（`E''` 兼容 standard_conforming_strings）；写路径 `select apply_movement(...)` |
| `cloudfunctions/material-api/db/index.js` | 用运行时 `TENCENTCLOUD_*` 临时凭据装配 store |
| `cloudfunctions/material-api/index.js` | 去掉 `pg` 与连接池；handler 改调 store；`respondError` 接数据库错误映射 |
| `cloudbase/migrations/20261128120000_apply_movement.sql` | `apply_movement(payload jsonb)`：advisory lock(1) → 读 → 写 → 按 material_id 重聚合（改料含新旧）→ 负结存抛 409；另含 `movement_json`、`assert_stock_non_negative` |
| `cloudbase/migrations/20261128121500_revoke_apply_movement_execute.sql` | 收回平台默认给 anon/authenticated/service_role 的函数执行权（见 7.4） |

平台差异（实测，已适配）：`INSERT ... RETURNING` 经 ExecutePGSql 时 `Rows` 为 null，
只有 SELECT 的结果会回传；`POST /materials` 因此改用 data-modifying CTE 套 SELECT。

环境变量：`PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD/PGPOOL_MAX` 全部移除；
`cloudbaserc.json` 固定写入 `CLOUDBASE_ENV_ID`、`CLOUDBASE_REGION`，只保留 `JWT_SECRET` 模板。

### 7.2 验证（本机）

```bash
npm ci --workspaces=false                                      # → added 21 packages
node --test cloudfunctions/material-api/test/api.test.mjs \
           cloudfunctions/material-api/test/execute-pgsql.test.mjs
# → tests 31, pass 31, fail 0（§9-4 并发只过一个、负结存回滚、改料跨分组、软删、numeric 精度）
```

嵌入式 PG 还需先补 `anon`/`authenticated` 两个空角色（云上是平台预置，加固迁移要 REVOKE）。

### 7.3 云上落地与验收

```bash
tcb db pg migration up -e handsome-coral-d3gfzgcs3fa4cb26c
# → + 20261128120000_apply_movement.sql（task-4c3b694d21a44b91）
# → + 20261128121500_revoke_apply_movement_execute.sql（task-0eba800b47834677）
tcb fn deploy material-api --force      # → deployed successfully
tcb deploy --only gateway               # → Gateway /material-api
curl -s <app 域>/material-api/health    # → {"data":{"status":"ok","database":"up"}}
```

| 项 | 结果 |
|---|---|
| 云上 §9 十条 + 物料三键（`scripts/acceptance-e2e.mjs`） | **10/10 PASS**（运行号 e2e1795799861533） |
| 桌面端实机走查（CDP，对云 API） | ok=true：登录→流水→结存→内联新建→入库 10/20→复核；10 张截图在 `docs/7-6-walkthrough/` |
| 移动端 export 同址 | `Android Bundled 658 modules`，`.hbc` 1.6MB；`test:unit` 32 passed |
| 函数执行权（云上 `proacl` 实测） | anon/authenticated/service_role 均 `false`，owner `true` |
| 负结存错误跨平台透传 | `ERROR: {"code":"NOT_FOUND",...} (SQLSTATE P0002)` 可被适配层还原 |

延迟（云上 app 域，warm，各 10 次中位）：404（不查库）566ms，`/health`（1 跳）710ms，
即**单跳约 +144ms**；`ExecutionTimeMs` 2~19ms。限频 20 次/秒，单请求 1~3 跳，
单厂低频（<1 请求/秒）余量充足，详见 `cloudfunctions/material-api/README.md`。

### 7.4 安全与遗留

- 函数零存储密钥：只读运行时注入的临时凭据，`JWT_SECRET` 是唯一长期变量。
- 平台在 `public` schema 给 owner 配了 `ALTER DEFAULT PRIVILEGES ... GRANT EXECUTE ON FUNCTIONS TO anon/authenticated/service_role`，
  新建函数会被自动授权；`20261128121500` 已逐个收回（实测 proacl 无 X），写入口只留 owner。
- `service_role` 仍保留全量表级 DML 与 `BYPASSRLS`（§1.2 的已知遗留，未改口径）。
- `scripts/test/foundation.test.mjs` 目前在嵌入式 PG 上失败（`role "anon" does not exist`）：
  该测试直接重放全部迁移，而加固迁移 REVOKE 了云上才有的角色；本轮范围禁碰 `scripts/` 与既有加固迁移，
  未修，建议后续在测试里补同名空角色（与 `material-api/test/api.test.mjs` 的做法一致）。

## 8. 常用物料冷启动兜底与走查证据持久化（#7-7，2026-11-28）

Astra 对已部署 API 实测 `GET /materials/quick?direction=out` 返回空列表：云库 `movements=0`（E2E 数据已清理），
纯实时聚合在新环境必然为空，客户第一天录单就看不到原型里写死的常用 chips。这是体验回退，不是接口错误。

修复（不动 `materials`、不伪造 `movements`）：

- 新增迁移 `20261128140000_material_quick_seed.sql`：独立小表 `material_quick_seed(direction, rank, material_name)`，
  写入老板批准的两个方向 Top10（与 `design/prototype/js/core/demo-data.js` 逐字一致，含「钢丝3.8（82B)」全/半角括号），
  并对 `anon` / `authenticated` 收回读权限、开启 RLS。
- `GET /materials/quick`：先取该方向未删除流水的使用频次 Top10（同次数按最近发生、名称、id），
  不足 10 条时按种子 `rank` 补齐并跳过已出现的物料；兜底只取主数据里真实存在的同名物料，
  保证 chips 带回可用的 `material_id`。真实数据充足后自动退化为纯频次，响应契约不变。
- 规则与维护口径写在 `cloudfunctions/material-api/README.md`。

落地与实测：

```bash
tcb db pg migration up -e handsome-coral-d3gfzgcs3fa4cb26c
# → + 20261128140000_material_quick_seed.sql（task-d200d95b1a8247b5）
tcb fn deploy material-api --force    # → deployed successfully
curl -s "$BASE/materials/quick?direction=in"  -H "authorization: Bearer <editor>"
curl -s "$BASE/materials/quick?direction=out" -H "authorization: Bearer <editor>"
```

| 项 | 结果 |
|---|---|
| 云上 `quick?direction=in`（movements=0） | 10 条：钢丝2.2 / 1.95 / 1.6 / 4.8 / 3.8（82B) / 1.4 / 2.1 / 1.75 / 3.2 / 4.0（与种子逐字一致，id 均来自 materials） |
| 云上 `quick?direction=out`（movements=0） | 10 条：1.95 / 1.6 / 2.2 / 3.8（82B) / 4.0 / 4.8 / 1.75 / 2.05 / 3.0 / 2.1（同上） |
| 本机 material-api 测试 | `node --test test/api.test.mjs test/execute-pgsql.test.mjs test/quick-fallback.test.mjs` → 35 passed（含空库逐字一致、频次优先、软删排除、种子表客户端不可读） |
| 根 `npm test` | 退出码 0：shared 25/25，scripts 9 pass + 1 skip（未设 `MATERIALS_XLSX`） |
| 走查截图持久化 | `scripts/desktop-walkthrough.mjs` 对云 API 重跑 ok=true，10 张截图在 `docs/7-6-walkthrough/`（约 800K） |
| 云上 §9 回归（本次部署后复跑） | 10/10 PASS（运行号 e2e1795801968474），含「物料-Top10 quick 按次数排序、上限 10、查看员可读」 |

截图口径：`WALK_OUT_DIR=docs/7-6-walkthrough`（仓库内持久路径，替换此前 `.tmp/walk-cloud/`）；
走查产生的物料/流水在留证后已清理，云库恢复 `movements=0`，便于 Astra 复核冷启动表现。
