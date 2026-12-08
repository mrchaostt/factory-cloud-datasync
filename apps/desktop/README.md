# 桌面端 apps/desktop（Electron + React + TypeScript）

Windows 录入端：登录 / 首页 / 流水 / 结存 / 职工 / 同步 / 设置 / 角色与账号。
角色分 `boss`（老板）、`admin`（管理员）、`logger`（录入员），写能力按细粒度权限判定：
`movements:write` 决定能否新增 / 编辑 / 删除流水，`workers:manage` 决定能否进入职工页，
「角色与账号」仅老板与管理员可见（老板可管理管理员，管理员只能管理录入员）。
契约、校验与请求全部来自 `packages/shared`（`ApiClient`、DTO、`hasPermission` / `canManageAccount` 等），本包不复制契约。

工具链自决：桌面端固定 TypeScript **5.9.3**（仓库根仍为 7.0.2，两者并存，桌面端 `tsc` 取本地版本）；
`@types/node` 固定 **24.x**，对齐 Electron 45.5.0 实际运行时 Node 24.22.3。

## 目录

```text
apps/desktop/
├── electron/                 # 主进程 / preload（CommonJS）
│   ├── main.ts               # 窗口、IPC、单实例、导航与权限收紧
│   ├── preload.ts            # contextBridge（sandbox 兼容：只 require electron）
│   ├── token-store.ts        # safeStorage 异步加密落盘；不可用只留内存
│   ├── config-store.ts       # API_BASE_URL：环境变量 → config.json → 默认值
│   └── bridge.ts             # 主进程/preload/渲染进程共享的桥接类型与通道名
├── src/
│   ├── App.tsx               # 路由/会话/刷新/弹窗编排
│   ├── pages/                # 四页：登录、首页、流水、结存
│   ├── components/           # Banner/Modal/Toast/表格/分页/选择器/表单等
│   ├── lib/                  # ApiClient 上下文、十进制定点、错误归一、桥接降级
│   └── styles/               # tokens.css + 原型同口径样式
│   └── test/                     # vitest + jsdom（60 项）
```

分层：页面只组装与取数编排；组件只渲染与抛事件；数据层统一走 `ApiClient`。

## 开发与运行

```bash
# 仓库根目录
npm install

# 桌面端
cd apps/desktop
npm run build      # shared → renderer(vite) → electron(tsc)
npm start          # 启动已构建的 Electron 应用（默认连 http://127.0.0.1:3000）
npm run dev        # 仅 Vite 浏览器预览（无 preload，登录态只留内存）
```

`API_BASE_URL` 运行期配置优先级：环境变量 > `<userData>/config.json` > `http://127.0.0.1:3000`。
登录页「连接设置（API 地址）」可改并写入配置文件；若由环境变量指定，应用内修改会被拒绝并提示。

用户数据目录（`app.setName('FactoryMaterial')`）：Windows `%APPDATA%\FactoryMaterial`，macOS
`~/Library/Application Support/FactoryMaterial`。

## 安全口径

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；preload 仅通过 `contextBridge` 暴露 6 个方法（会话 3、配置 2、导出另存 1）。
- 生产 CSP：`default-src 'self'; script-src 'self'; connect-src http: https:`；禁止 window.open 与外部导航。
- 登录态用 `safeStorage` **异步 API**（`isAsyncEncryptionAvailable / encryptStringAsync / decryptStringAsync`）加密后写 `session.bin`；
  加密不可用时 `saveSession` 返回 `persisted:false`，token 仅留内存并在界面提示「关闭应用后需要重新登录」，绝不写明文。
- 导出 Excel 读取所选日期的现有流水后在本机生成 `.xlsx`，只把 `{ fileName, base64 }` 交给主进程；主进程校验 ZIP 头后弹另存对话框，并以排他方式写入用户选定路径。渲染进程没有 `fs`，也不能指定路径。
- 写请求不做自动重试；超时提示「结果未知，请先刷新流水核对」。

## 交互与状态（对齐原型 11 项）

- 首页：今日入库/出库记录数、总数量、总重量 + 新增入口；空数据显示 0 与「今日暂无…」。
- 流水：搜索/方向/日期筛选 + 分页；翻页只请求当页，筛选条不重建；重置会清空输入框 DOM。
- 结存：按物料名称分组，累计入库/出库/当前结存（数量与重量），同样按页取数。
- 录入弹窗：
  - 物料选择器：点击/输入/↑↓ 才展开，获焦不展开；空关键字展示当前方向 Top10（与 chips 同源）；
    输入后防抖 250ms 调 `GET /materials?keyword=`，无精确匹配给「新建物料」入口；↑↓/回车/Esc。
  - chips：当前方向 Top10 常驻，点击即选中；切换方向立即换清单；提交中禁用。
  - 出库：选中物料显示当前结存；编辑出库时标注「不含本条」，基准为结存 + 本条出库量。
  - 409：显示物料、可用结存、本次数量/重量、逐项不足与差额；已填内容保留。
  - 401：表单内「重新登录」，登录后回到原表单并回填（含方向/日期/物料/数量/重量）。
  - 超时：「结果未知，请先刷新流水核对」+「核对流水」；不自动重试。
  - 断网：明确提示未保存，保留内容。
  - 保存并继续：保留方向与日期，清空物料/数量/重量，焦点回物料框，不自动展开候选。
  - 编辑：展示创建人与最后修改人；删除二次确认含「界面无法恢复」与删除后结存。
- 提交中：方向、日期、物料框、数量、重量、chips、三个按钮全部禁用，主按钮变「保存中…」。

数量/重量全程按十进制字符串处理与展示，不使用 `parseFloat`；编辑结存与 409 差额用 BigInt 定点（3 位小数）计算，
业务合计仍以服务端 numeric 结果为准。

## 与 #7-2 真实接口的对齐

`cloudfunctions/material-api` 的路径、分页、DTO 字段与 shared 一致；桌面端已按真实返回适配两处：

1. **409 明细**：真实接口的 `quantityBalance` / `weightBalance` 是事务内「操作后结存」（可为负，见其测试 `'-1.000'`），
   桌面端按 `可用 = 操作后 + 本次出库量` 反推可用结存与差额；同时仍兼容原型口径（带 `changeQuantity` / `insufficient`）。
2. **候选排序**：接口按名称排序，桌面端对搜索结果按「精确 → 前缀 → 包含」再排一次，保证精确名称优先、键盘回车直中。

`createdBy` / `updatedBy` 仍只有用户 id（未知他人的显示名）——见上节，待接口联表或后续补展示名。

## 与 shared 契约的一处待确认（不阻塞本卡）

`packages/shared` 的 `Movement` 只有 `createdBy` / `updatedBy`（id），没有展示名。
前端当前做法：若是当前登录人则显示姓名，否则原样显示 id。真实接口（#7-2）建议在列表里联表返回
`createdByName` / `updatedByName`，届时只改展示层，不动 shared。

## 测试与构建

```bash
npm test           # 60 passed（组件/页面/表单/内联新建/十进制/409/401/safeStorage 降级）
npm run typecheck  # renderer + electron 两套 tsconfig
npm run build      # 产物：dist/renderer、dist/electron
npm run dist       # electron-builder NSIS，产物 release/FactoryMaterial-Desktop-0.1.0-setup.exe
```

### Apple Silicon 构建 NSIS 的注意点

electron-builder 26 自带的 `nsis-3.0.4.1/mac/makensis` 是 **x86_64**；未安装 Rosetta 的 Apple Silicon 会报
`spawn Unknown system error -86`。本卡实跑使用 Homebrew 的 **arm64 makensis 3.13**（只解包到 `/tmp`，未安装到系统）：

```bash
brew fetch nsis
mkdir -p /tmp/nsis-arm && tar -xzf "$(brew --cache nsis)" -C /tmp/nsis-arm

B=/tmp/nsis-bundle
mkdir -p "$B/mac"
printf '#!/bin/sh\nexport NSISDIR="/tmp/nsis-arm/makensis/3.13/share/nsis"\nexec "/tmp/nsis-arm/makensis/3.13/bin/makensis" "$@"\n' > "$B/mac/makensis"
chmod +x "$B/mac/makensis"
cp ~/Library/Caches/electron-builder/nsis-3.0.4.1/*/elevate.exe "$B/"

ELECTRON_BUILDER_NSIS_DIR="$B" \
ELECTRON_BUILDER_NSIS_RESOURCES_DIR="$HOME/Library/Caches/electron-builder/nsis-resources-3.4.1/nsis-resources-3.4.1-2jx2y" \
npx electron-builder --win nsis --x64
```

Windows 或装了 Rosetta 的机器直接 `npm run dist` 即可；安装包未签名（厂内内部用）。

## 2026-11-27 实跑记录

- `npx vitest run` → **12 files / 60 tests passed**。
- `npm run typecheck` → renderer 与 electron 均无错误。
- `npm run build` → vite 构建成功（276 kB JS / 24.6 kB CSS），`tsc` 生成 `dist/electron/*.js`。
- 真实 Electron + 本地假 API：登录态经 safeStorage 加密读回 → 首页 `/stats/today` 请求成功；四页与新增/编辑/删除弹窗截图核对（1440×860）通过；
  出库选中物料显示结存、编辑出库显示「不含本条」与创建人/最后修改人、删除确认含「删除后结存」。
- 真实 `safeStorage`（Electron 45.5.0 / macOS）：`isEncryptionAvailable=true`，落盘 99 字节，盘上不含明文 token，读回一致，clear 后为空。
- `electron-builder --win nsis --x64` → `release/FactoryMaterial-Desktop-0.1.0-setup.exe`（约 116 MB，未签名）。
- 关闭 `safeStorage`（单元测试注入不可用实现）→ `save=false`、不创建文件、`load=null`，界面提示仅内存保存。