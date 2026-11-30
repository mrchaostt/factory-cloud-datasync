# @factory-cloud-datasnyc/shared

桌面端（Electron）、手机端（Expo）与云函数 `material-api` 共用的 DTO、字段校验、API 客户端与按日导出 XLSX 生成器。
库存计算、权限判定、名称快照回填全部在云函数与数据库完成；导出工作簿在客户端本机生成。

```bash
npm run build -w @factory-cloud-datasnyc/shared   # tsc → dist/
npm run test  -w @factory-cloud-datasnyc/shared   # 编译后跑 node:test
```

## 1. 数据契约

数量 / 重量及所有合计一律为**十进制字符串**，固定 3 位小数（`numeric(18,3)` 输出，如 `"12.500"`）。
客户端只做展示，禁止 `parseFloat` 后求和。

| 类型 | 字段 |
|---|---|
| `User` | `id, displayName, role('editor'\|'viewer')` |
| `Material` | `id, name`（名称唯一，已去首尾空格） |
| `Movement` | `id, direction, occurredOn(YYYY-MM-DD), materialId, materialName, quantity, weightKg, createdBy, updatedBy, createdAt, updatedAt` |
| `StockRow` | `materialId, materialName, inQty, inWeight, outQty, outWeight, balanceQty, balanceWeight` |
| `StatsToday` | `date, in{recordCount,quantity,weightKg}, out{...}` |
| `Paginated<T>` | `items, total, page, pageSize` |
| `LoginResult` | `token, user` |
| `HealthStatus` | `status('ok'\|'degraded'), database('up'\|'down')` |

`Movement.materialName` 是写入时的名称快照，由服务端按 `materialId` 回填；客户端不可传。
结存按物料单键汇总（决策 D1：无编码 / 规格）。

## 2. API 契约

统一由 `API_BASE_URL` 配置（可带网关前缀）。除登录与健康检查外均要求：

```http
Authorization: Bearer <JWT>
Content-Type: application/json
```

成功 `{ "data": ... }`，失败 `{ "error": { "code": "...", "message": "...", "details": {} } }`。

| 方法 | 路径 | 权限 | 入参 | data |
|---|---|---|---|---|
| POST | `/auth/login` | 公开 | `username, password` | `LoginResult` |
| GET | `/movements` | 登录 | `keyword, direction, from, to, page, pageSize` | `Paginated<Movement>` |
| POST | `/movements` | editor | `MovementInput` | `Movement` |
| PATCH | `/movements/:id` | editor | 部分 `MovementInput`（至少一个字段） | `Movement` |
| DELETE | `/movements/:id` | editor | — | 204 无响应体 |
| GET | `/stock` | 登录 | `keyword, page, pageSize` | `Paginated<StockRow>` |
| GET | `/stats/today` | 登录 | —（按 Asia/Shanghai 当天） | `StatsToday` |
| GET | `/health` | 公开 | — | `HealthStatus` |
| GET | `/materials` | 登录 | `keyword`（模糊匹配名称） | `{ items: Material[] }` |
| GET | `/materials/quick` | 登录 | `direction=in\|out` | `{ direction, items: Material[] }`（当前方向 Top10） |
| POST | `/materials` | editor | `{ name }`（唯一） | `Material` |

写字段只有 `direction, occurredOn, materialId, quantity, weightKg`；
`materialName`、创建人 / 修改人 / 删除人 / 时间由服务端维护，客户端传入一律忽略或拒绝。
`PATCH` 不允许把物料改成主数据里不存在的名称（`VALIDATION_ERROR`，`field=materialId`）。

分页默认 `page=1, pageSize=20`，上限 100；`ApiClient` 已在发请求前归一化。

## 3. 错误码

服务端：`VALIDATION_ERROR(400)`、`UNAUTHORIZED(401)`、`FORBIDDEN(403)`、`NOT_FOUND(404)`、
`INSUFFICIENT_STOCK(409)`、`INTERNAL_ERROR(500)`。
客户端额外归一：`NETWORK_ERROR`（断网 / fetch 失败）、`TIMEOUT`（超时，结果未知）。
统一抛 `ApiError{ code, message, status, details }`，页面按 `code` 决定文案与动作。

## 4. 校验口径

| 规则 | 实现 |
|---|---|
| 十进制 | `DECIMAL_PATTERN = /^\d{1,15}(\.\d{1,3})?$/`；`quantity/weightKg > 0` 用字符串判断，不走浮点 |
| 方向 | `isDirection`：仅 `in` / `out` |
| 日期 | `isOccurredOn`：`YYYY-MM-DD` 且为真实日期（拒绝 2026-02-30） |
| 物料名称 | `normalizeMaterialName` 去首尾空格；`validateMaterialName` 非空且 ≤100 |
| 分页 | `normalizePageParams`：`page≥1`、`pageSize` 裁剪到 1~100、默认 20 |
| 写请求 | `validateMovementInput`（整条）/ `validateMovementPatch`（部分更新） |

## 5. 客户端行为

- 超时默认 15s，最低 10s（`timeoutMs` 传更小值会被抬到 10s），所有请求同一口径。
- `exportMovementsExcel(date)` 用 `GET /movements?from=to=date` 每页 100 行读全当天流水，
  在本机生成与原云端导出同构的 XLSX（10 个工作表、明细 9 列、查询/汇总公式、高精度分段），
  仍返回 `{ fileName, base64, rowCount }`，调用方无需改动。
- 导出不继承列表的搜索/方向筛选；逐页核对 `total` 不变、行 ID 不重复、`occurredOn` 等于导出日，
  且只允许在取满 `total` 后出现短页，不一致直接抛 `INTERNAL_ERROR`，不返回残缺文件。
  接口没有快照隔离，并发修改已读行内容等场景无法检测（详见 `api-client.ts` 注释）。
- 任何请求都**不自动重试**；写请求超时 / 断网后由页面提示用户刷新核对。
- `setToken(null)` 清空登录态；缺 token 调受保护接口直接抛 `UNAUTHORIZED`，不发请求。
- `fetchImpl` 可注入，桌面 / 手机 / 测试共用同一实现。