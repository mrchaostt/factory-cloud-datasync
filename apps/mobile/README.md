# @factory-cloud-datasnyc/mobile · Android 老板端

工厂物料入出库管理的 Android 手机端（Expo + React Native + TypeScript），第二期起
仅开放老板账号（`viewer`）登录。数据契约、字段校验与 API 客户端复用 `packages/shared`。

## 1. 页面与写权限边界

| 页面 | 内容 | 取数 |
|---|---|---|
| 登录 | 用户名 / 密码；仅 viewer，无注册、无找回 | `POST /auth/login`（请求体带 `client: 'mobile'`） |
| 首页 | 今日入库 / 出库的记录数、总数量、总重量 | `GET /stats/today` |
| 流水 | 搜索（物料或工人姓名 + 全部/入库/出库）、加载更多、下拉刷新 | `GET /movements` |
| 结存 | 搜索、加载更多、下拉刷新；按物料名称分组，数量与重量齐全 | `GET /stock` |
| 工人 | 在厂/离厂浏览、改名、离厂软删/恢复、新增；工人产量按规格汇总与明细 | `GET/POST/PATCH/DELETE /workers`、`GET /workers/:id/production` |
| 管理 | 当前账号、修改自己密码；账号列表、新增账号、角色/启停、重置任意账号密码 | `/auth/change-password`、`GET/POST/PATCH /users`、`POST /users/:id/reset-password` |

权限与只读边界：

- 所有请求带 `X-Client-Type: mobile`；服务端按该请求头/登录体拦截 editor，登录页与缓存会话恢复再做一次 viewer 校验。
- 流水与物料仍只读：源码中没有 `createMovement / createMovementsBatch / updateMovement /
  deleteMovement / createMaterial` 调用，也不裸调 `fetch`。
- 首页、流水、结存没有新增/编辑/删除入口；工人与账号管理入口只出现在「工人」「管理」页。
- 结存分组与所有合计由服务端完成，客户端不 `parseFloat`、不本地求和。
- 不注册 `onLongPress`，不做轮询（源码无 `setInterval` / `setTimeout` 轮询）。

刷新语义：

- 进入页面、App 回到前台、下拉刷新都会重新请求；不轮询、不订阅实时推送（源码无
  `setInterval` / `setTimeout` 轮询）。
- 每页头部常驻「最后刷新 HH:mm:ss」；请求中显示「刷新中…」，失败显示「刷新失败」。
- 分页 `pageSize=20`（与真实 API 默认值一致）；「加载更多」追加下一页，`onEndReached`
  也会触发同一入口（带并发保护）。

### Excel 导出（本机生成）

- 流水页按业务日期（默认上海当天）读取当天全部入库/出库，由 shared 的
  `exportMovementsExcel(date)` 在本机生成 `.xlsx`，不依赖服务端生成文件或分片下载。
- 生成结果仍为 `{ fileName, base64, rowCount }`：`expo-file-system` 以 base64 写入 App
  私有缓存，再由 `expo-sharing` 交给 Android 系统分享/保存面板；不覆盖原表。
- Android Hermes 侧只透传 base64 字符串，不用 `Buffer` / `atob` 二次解码；shared 改造后
  需重跑 `npm run export:android` 并在真机导出一次，确认引用的生成库不含 Node/Web 专用 API。

## 2. 目录

```text
apps/mobile/
├── App.tsx                    # 启动、会话恢复与 viewer 校验、五页切换、401/退出回登录
├── index.ts                   # registerRootComponent
├── app.json / eas.json        # Expo 应用配置 / EAS 打包 profile（preview = APK）
├── metro.config.js            # npm workspaces（监听仓库根、解析根 node_modules）
├── src/
│   ├── api/client.ts          # shared ApiClient 单例，token 统一注入
│   ├── auth/tokenStore.ts     # expo-secure-store，失败降级内存
│   ├── config.ts              # API_BASE_URL 解析
│   ├── components/            # Banner/StatCard/RefreshStamp/SearchBar/列表卡/标签栏/弹窗
│   ├── hooks/                 # 分页取数、今日统计、回前台刷新
│   ├── lib/                   # 纯函数：格式化、分页 reducer、错误文案、会话解析、viewer 权限
│   ├── screens/               # Login / Home / Movements / Stock / Workers / Manage
│   └── theme.ts               # tokens.css 的设计令牌映射
├── test/                      # node:test 单元测试 + 只读源码审计
└── __tests__/                 # Jest + @testing-library/react-native 组件/页面渲染测试
```

## 3. 配置 API_BASE_URL

优先级（从高到低）：

1. 环境变量 `EXPO_PUBLIC_API_BASE_URL`（构建时内联）
2. `app.json` → `expo.extra.apiBaseUrl`
3. 默认 `http://10.0.2.2:3000`（Android 模拟器访问宿主机；真机需改成电脑局域网地址）

```bash
# 本地 / mock 服务
EXPO_PUBLIC_API_BASE_URL=http://192.168.1.20:3000 npm run android

# 线上 CloudBase 网关（可带前缀）
EXPO_PUBLIC_API_BASE_URL=https://xxx.service.tcloudbase.com/material-api npx expo start
```

只接受 `http://` / `https://`；非法值会被跳过并回落到默认地址。Android 正式包默认禁止
明文 HTTP，正式构建请使用 HTTPS 地址。

## 4. 登录态

- 登录成功把 `{ token, user }` 写入 `expo-secure-store`；非 viewer 登录结果不落盘并提示仅限老板账号。
- 启动读取缓存会话时若角色不是 viewer，立即清除缓存并回到登录页提示。
- `SecureStore.isAvailableAsync()` 不可用或读写失败时，仅保存在内存，并在登录页提示
  「登录状态仅保存在内存，关闭 App 后需要重新登录」；首页底部同样提示。
- 任何受保护请求返回 `UNAUTHORIZED` 时显示「登录已过期」+「重新登录」，重新登录后回到
  原页面；读请求不做自动重试。
- 修改自己密码或重置自己密码成功后清空本地会话，强制重新登录。

## 5. 开发与验证

```bash
# 1. 仓库根：安装依赖 + 构建 shared（mobile 依赖其 dist 契约）
npm install
npm run build -w @factory-cloud-datasnyc/shared

# 2. 类型检查
npm run typecheck -w @factory-cloud-datasnyc/mobile

# 3. 单元测试（33 项，node:test + tsx）
npm run test:unit -w @factory-cloud-datasnyc/mobile

# 4. 组件/页面渲染测试（32 项 / 5 suites，Jest + @testing-library/react-native）
npm run test:components -w @factory-cloud-datasnyc/mobile

# 5. Android JS bundle 导出（#7-5 云构建前的必经校验）
npm run export:android -w @factory-cloud-datasnyc/mobile

# 6. 真机 / 模拟器
npm run android -w @factory-cloud-datasnyc/mobile
```

### EAS APK（preview profile）

`eas.json` 已配置 `preview` 为 `distribution: internal` + `android.buildType: apk`，
`production` 为 AAB。首次使用需绑定账号与项目（会写入 `extra.eas.projectId`）：

```bash
cd apps/mobile
npx eas-cli login
npx eas-cli init            # 或直接 eas build，按提示绑定项目
npx eas-cli build --profile preview --platform android
```

完整 APK 云构建与真实 API 联调留 #7-5；本卡以 `expo export --platform android` 通过为准。

## 6. 实测记录

环境：macOS，Node v25.9.0（Expo 58 `engines` 为 `^22.13 || ^24.3 || ^26 || >=27`，
本机 Node 25 会触发 EBADENGINE 警告；CI/EAS 使用 Node 22/24），npm 11.12.1。

### 一期基线（#7-x）

```text
npx tsc -p tsconfig.json --noEmit                              → 通过（无输出）
npm run test:unit                                              → 32 passed, 0 failed
npm run test:components                                        → 2 suites / 11 tests passed
npx expo export --platform android --output-dir dist           → Android Bundled 658 modules
                                                                  index-*.hbc 1.6MB + Feather.ttf
npx expo config --type public                                  → sdkVersion 58.0.0，配置有效
```

### 第二期 #8-4

```text
npm run typecheck --workspace @factory-cloud-datasnyc/mobile    → 通过（无输出）
npm run test --workspace @factory-cloud-datasnyc/mobile         → unit 33 passed
                                                                  components 5 suites / 32 tests passed
                                                                  0 failed
```

第二期测试覆盖：editor 登录拦截（角色返回与后端 403 两条路径）、启动时清理非 viewer 缓存会话、
流水卡工人姓名与历史 null、五 Tab 导航、工人列表筛选/新增/离厂确认/恢复、工人产量规格汇总与
方向筛选、管理页账号列表/改密强制重登/重置他人密码/重置自己密码/角色与启停/400 文案。

## 7. 自决留痕与偏差说明

- **TypeScript 版本**：仓库根为 TS 7，Expo 58 期望 `~6.0.3`；按任务卡「若 TS 7 冲突则本卡
  锁 TS 5.x」在本 workspace 固定 `~5.9.3`。`tsc`、`expo export`、全部测试均通过；
  `expo install --check` 仍会提示 TS 版本非 Expo 推荐值。
- **根锁文件**：新增 `apps/*` workspace 必须同步根 `package-lock.json`（否则 `npm ci` 失败），
  故本卡连带更新根锁文件；未改动根 `package.json` 与其他模块。
- **登录页不预填演示账号/密码**（原型为走查方便预填 `viewer01 / demo1234`），真实应用不预填；
  页头徽标用「只读」替代原型的「演示数据」。其余结构、配色、卡片字段与原型一致。
- **结存分组**：直接渲染服务端按物料名称聚合后的 `StockRow`；客户端不做聚合，避免违反
  「合计留在服务端、禁止客户端求和」。
- **图标**：使用 `@expo/vector-icons/Feather` 近似原型线条图标；仅装饰，不承载操作。