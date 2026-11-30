# 工厂物料入出库管理 · 两端可点击原型

Windows 桌面端与 Android 手机端静态 HTML 原型（已同步第二期全部最新 UI 与交互），用于离线验收页面结构、字段与交互状态。
纯静态 HTML + CSS + 原生 JS：无构建、无外部依赖、无真实接口，内置演示数据。

- 第二期新增能力：
  - **入库工人与多规格录入 / 出库去向**：入库必填工人（支持同名按编号区分、直接新建工人）并支持多规格动态增行（1 行走 `createMovement`，多行走 `createMovementsBatch`）；出库隐藏工人并必填「出库去向（1~100 字）」；流水表列头更新为「工人 / 去向」，支持按工人筛选及关键字同时匹配物料/工人/去向。
  - **工人管理与纯入库产量统计**：桌面端左侧新增「工人」页，手机端底部新增「工人」Tab；支持搜索（姓名/编号/电话）、显示已离厂、新增/编辑（含电话号码）/软删离厂/恢复在厂，查看单个工人的纯入库产量统计（不含出库）按成品规格汇总与入库明细。
  - **老板账号管理与自助改密**：手机端仅限老板账号（`admin`）登录（`logger` 登录拦截）；桌面端老板登录额外展示「账号」页，手机端新增「管理」Tab；老板账号全局唯一（不可新增、不可停用、不可删除、不可切换角色），仅可新增/启停/重置密码/软删录入员（`logger`）；两端均支持自助修改当前账号密码（密码最短 6 位，改后强制重登）。
  - **导出到 Excel 预览（按业务日期 / 纯演示）**：桌面端「流水」与手机端流水页均可进入导出预览（直达 `open=export`）。对话框先选业务日期，默认上海业务当天（Asia/Shanghai），只导出当天全部有效入出库，不受列表关键字/方向/工人/日期筛选与分页影响；生成同结构的新 `.xlsx`（预览演示，不覆盖原表），任何列都不写入工人姓名。预览展示文件名 `出入库明细-日期.xlsx`、工作表 `明细表`、字段映射、空结果与「模拟导出（演示）」结果；不联网、不读取/写入或下载真实 Excel。
- 权限矩阵：
  - `logger`（录入员，如 `logger` / `logger02`）：桌面端可登录（首页/流水/结存/工人/自助改密，无「账号」页）；手机端禁止登录。
  - `admin`（老板，如 `admin`）：桌面端可登录（额外可见「账号」管理页）；手机端可登录（5 Tab：首页/流水只读/结存/工人管理与产量/老板管理页）。

---

## 1. 打开方式

直接双击 `index.html`，或在仓库根目录起一个静态服务后打开（推荐，避免个别浏览器对 `file://` 的限制）：

```bash
cd design/prototype
python3 -m http.server 8899
# 浏览器打开 http://127.0.0.1:8899/index.html
```

`index.html` 是走查入口，包含两端入口卡片与「11 个必现状态」的直达链接。
也可以直接打开 `desktop.html` / `mobile.html`。

演示账号（登录页已预填，密码全部为 `123456`，密码最短 6 位）：

| 端 | 用户名 | 角色 | 说明 |
|---|---|---|---|
| Windows | `logger` / `logger02` | logger 录入员 | 王建国 / 赵明，可写 |
| Android | `admin` | admin 老板 | 李海燕，可看全部并管理账号 |

演示数据：物料主数据 = 87 个名称，取自工厂在用 `简易出入库表(1).xlsx` 的「商品名称」表实际数据行（去首尾空格、去重）；
17 条流水按物料名称记录，日期相对「今天」生成，因此「今日统计」始终有值。
`钢丝2.0` 只剩 5.000 件 / 0.750 千克，用于演示 409；`镀锌钢丝4.0` 故意不在主数据里，用于演示「新建物料」确认。

> 分页每页条数：桌面 6 条、手机 5 条（真实默认 20 条）。原型为了在一屏内看到翻页/加载更多而调小，不是业务规则。
> 常用物料按**方向**各取 Top10（演示期静态写死，来自 Excel「明细表」11577 条按方向计次），表单里常驻 chips，下拉默认候选与 chips 同源同序：
> 出库 `钢丝1.95 钢丝1.6 钢丝2.2 钢丝3.8（82B) 钢丝4.0 钢丝4.8 钢丝1.75 钢丝2.05 钢丝3.0 钢丝2.1`；
> 入库 `钢丝2.2 钢丝1.95 钢丝1.6 钢丝4.8 钢丝3.8（82B) 钢丝1.4 钢丝2.1 钢丝1.75 钢丝3.2 钢丝4.0`。
> 一旦开始打字，候选即切为按匹配度排序，chips/默认候选不参与搜索结果。

---

## 2. 目录结构

```text
design/prototype/
├── index.html               # 走查入口：两端入口 + 11 状态直达链接
├── desktop.html             # Windows 桌面端外壳（窗口框 + 挂载点）
├── mobile.html              # Android 手机端外壳（手机框 + 挂载点）
├── css/
│   ├── tokens.css           # 设计令牌：颜色/字体/圆角/阴影
│   ├── base.css             # 重置、排版、通用控件（按钮/输入/分段/徽标）
│   ├── components.css       # 组件样式，与 js/components 一一对应
│   ├── desktop.css          # 桌面窗口框、侧边栏、顶栏、首页、登录
│   ├── mobile.css           # 手机框、状态栏、头部、滚动区、标签栏
│   └── entry.css            # 走查入口页
├── js/
│   ├── core/
│   │   ├── dom.js           # h()/icon()/日期时间格式化
│   │   ├── decimal.js       # 十进制字符串定点运算（BigInt，3 位小数）
│   │   ├── demo-data.js     # 演示数据（Excel 物料名称种子 + 17 条流水）
│   │   └── store.js         # 内存数据层：模拟 API（延迟/鉴权/错误码/库存校验/候选）
│   ├── components/          # 17 个组件，每个文件一个组件
│   │   ├── banner.js            ├── stat-card.js        ├── stock-table.js
│   │   ├── modal.js             ├── empty-state.js      ├── material-selector.js
│   │   ├── toast.js             ├── pagination.js       ├── balance-hint.js
│   │   ├── search-bar.js        ├── movement-table.js   ├── movement-form.js
│   │   ├── movement-list.js     ├── refresh-stamp.js    ├── pull-refresh.js
│   │   ├── worker-selector.js   ├── export-preview.js
│   │   └── demo-panel.js    # 演示开关（原型工具，不进入产品）
│   ├── desktop-app.js       # 桌面端页面组装：登录/首页/流水/结存
│   └── mobile-app.js        # 手机端页面组装：登录/首页/流水/结存
└── README.md
```

分层约定（为后续组件化接入留空间）：

```text
页面（desktop-app / mobile-app）  只做组装、路由与状态编排
        ↓ 显式入参
组件（js/components/*）           只渲染 + 抛事件，不访问 store、不发请求
        ↓ 回调
数据层（js/core/store.js）        统一取数与错误码；真实实现替换为 packages/shared 的 api client
```

---

## 3. 8 个页面走查入口

| 端 | 页面 | 直达链接 | 页面要点 |
|---|---|---|---|
| Windows | 登录 | `desktop.html?page=login` | 用户名 + 密码，预建账号，无注册/找回 |
| Windows | 首页 | `desktop.html?page=home` | 今日入库/出库的记录数、总数量、总重量 + 新增入库/新增出库 |
| Windows | 流水 | `desktop.html?page=movements` | 搜索筛选、分页、编辑、删除确认 |
| Windows | 结存 | `desktop.html?page=stock` | 按物料名称显示累计入库/出库/当前结存（数量与重量），带分页（与流水同一控件与 page/pageSize 契约） |
| Android | 登录 | `mobile.html?page=login` | 查看员登录 |
| Android | 首页 | `mobile.html?page=home` | 同桌面端统计，无写入口 |
| Android | 流水 | `mobile.html?page=movements` | 搜索筛选、加载更多、下拉刷新 |
| Android | 结存 | `mobile.html?page=stock` | 搜索、加载更多、下拉刷新，数量与重量均显示 |

URL 参数：
`page=login|home|movements|stock` 指定首屏（登录后跳转）；`open=create-in|create-out|edit:<id>|delete:<id>|export` 直接打开表单、删确认或导出预览；`demo=empty|offline|401|timeout|newcode|insufficient` 预置演示状态。

---

## 4. 11 个必现状态的走查入口

| # | 状态 | 桌面端入口 | 手机端入口 | 判定标准 |
|---|---|---|---|---|
| 1 | 空数据（列表/统计/结存） | `desktop.html?page=movements&demo=empty`、`?page=stock&demo=empty`、`?page=home&demo=empty` | `mobile.html?page=movements&demo=empty`、`?page=stock&demo=empty` | 列表空态、统计全 0、结存空态 |
| 2 | 出库录入显示当前结存 | `desktop.html?page=movements&open=create-out` | —（无写入口） | 物料框里选 `钢丝2.0` 后出现「当前结存 5.000 件 / 0.750 千克」 |
| 3 | 409 提示 | `desktop.html?page=movements&open=create-out&demo=insufficient` | — | 提示「『钢丝2.0』数量不足」，含可用结存、数量/重量哪一项不足，已填内容不丢 |
| 4 | 删除二次确认 | `desktop.html?page=movements&open=delete:mv-017` | — | 文案含「界面无法恢复」，并显示删除后结存 |
| 5 | 断网 / 401 且表单保留 | `desktop.html?page=movements&open=create-in&demo=offline`、`...&demo=401` | `mobile.html?page=movements&demo=offline`、`?page=stock&demo=401` | 保存/刷新失败有明确提示；401 点「重新登录」后回到原表单（桌面内容回填）或原页面（手机正常加载，不再 401） |
| 6 | 超时（结果未知） | `desktop.html?page=movements&open=create-in&demo=timeout` | — | 提示「结果未知，请先刷新流水核对」，动作按钮为「核对流水」 |
| 7 | 新物料确认 | `desktop.html?page=movements&open=create-in&demo=newcode` | — | 预填 `镀锌钢丝4.0`，保存时弹出「新建物料『镀锌钢丝4.0』？」，可选「返回修改」/「确认新建」；编辑流水改成未知名称时同样弹这个确认 |
| 8 | 物料选择器＋常用 chips | `desktop.html?page=movements&open=create-in` | — | 表单常驻当前方向的 10 个常用 chips，点击即选中（回填并高亮）；点物料框展开的下拉默认候选＝同方向 Top10；输入 `钢丝` 后切换为匹配度排序（chips/默认候选让位）；上下键移动、回车选中 |
| 9 | 保存并继续 | `desktop.html?page=movements&open=create-in` | — | 保存后保留方向与日期、清空物料/数量/重量、焦点回物料框；chips 随方向保持，不自动摊开下拉 |
| 10 | 创建人 / 最后修改人 | `desktop.html?page=movements`、`...&open=edit:mv-017` | `mobile.html?page=movements` | 流水行显示创建人；编辑弹窗显示最后修改人 |
| 11 | 手机端常驻最后刷新时间 | — | `mobile.html?page=home` | 头部常驻「最后刷新 HH:mm:ss」，刷新中显示「刷新中…」 |

任意页面右下（窄屏在页面下方）还有「演示开关」，可即时切换空数据 / 断网 / 401 / 超时并重置演示数据。
`page=` 深链在两端均生效：登录后直接落在指定页面（手机端同时选中对应底部标签）。`demo=` 只作用于首次登录前，
登录成功后地址栏会自动去掉该参数，因此重新登录后可正常重试（不会再次触发 401/断网）。

---

## 5. 组件清单（名称 / 职责 / 入参）

所有组件通过 `window.Proto.components.<导出名>` 暴露，返回值均为 `HTMLElement`（除标注外）。
下表「组件」列为文件名（kebab-case），**实际导出名为 camelCase**：`stat-card → statCard`、`empty-state → emptyState`、
`search-bar → searchBar`、`movement-table → movementTable`、`movement-list → movementList`、`stock-table → stockTable`、
`material-selector → materialSelector`、`balance-hint → balanceHint`、`movement-form → movementForm`、
`refresh-stamp → refreshStamp`、`pull-refresh → pullRefresh`、`export-preview → exportPreview`、`demo-panel → demoPanel`；
`banner`、`modal`、`toast`、`pagination` 同名。示例：`Proto.components.statCard({...})`。
入参即契约，组件内部不读取全局 store、不发请求。

| 组件 | 文件 | 职责 | 入参 | 返回 |
|---|---|---|---|---|
| `banner` | `js/components/banner.js` | 提示条：网络/401/409/超时等需决策的错误 | `{ tone: 'info'\|'danger'\|'warn'\|'success', title, message?, details?: Array<{label,value}>, actions?: Array<{label, tone?, onClick(ev)}>, dismissible?, onClose? }` | `HTMLElement` |
| `modal` | `js/components/modal.js` | 模态弹窗：确认、新建物料、承载表单；支持多层，Esc 只关最上层 | `open(layerEl, { title, message?, details?, note?, body?: HTMLElement\|(host)=>void, actions?: Array<{label, tone?, onClick(close)}>, tone?, width?, dismissible?, formMode?, headIcon?, onClose? })` | `{ close(), el }` |
| `toast` | `js/components/toast.js` | 轻提示：保存成功、已刷新，自动消失 | `toast(layerEl, { message, tone?: 'success'\|'danger'\|'warn'\|'info', duration? })` | `void` |
| `stat-card` | `js/components/stat-card.js` | 今日入库/出库统计卡；`variant` 区分桌面与手机排版 | `{ direction: 'in'\|'out', variant?: 'desktop'\|'mobile', recordCount, quantity, weightKg, badge?, foot?, emptyHint? }` | `HTMLElement` |
| `empty-state` | `js/components/empty-state.js` | 空态（列表/统计/结存共用），可带一个动作 | `{ title, description?, icon?, actionLabel?, onAction? }` | `HTMLElement` |
| `pagination` | `js/components/pagination.js` | 桌面端分页器，只回传目标页 | `{ page, pageSize, total, onChange(page) }` | `HTMLElement` |
| `search-bar` | `js/components/search-bar.js` | 搜索筛选条；桌面含方向与日期，手机含方向分段 | `{ variant?: 'desktop'\|'mobile', keyword?, direction?, from?, to?, placeholder?, fields?: ('keyword'\|'direction'\|'from'\|'to')[], actions?: HTMLElement[], onSubmit(values), onReset? }` | `HTMLElement` |
| `movement-table` | `js/components/movement-table.js` | 桌面流水表格：日期/方向/物料名称/数量/重量/创建人/操作 | `{ items: Movement[], onEdit?(id), onDelete?(id), showActions? }` | `HTMLElement` |
| `movement-list` | `js/components/movement-list.js` | 手机流水卡片列表 + 加载更多，只读 | `{ items, total?, hasMore?, loadingMore?, onLoadMore? }` | `HTMLElement` |
| `stock-table` | `js/components/stock-table.js` | 结存视图：桌面表格 / 手机卡片，累计入库、累计出库、当前结存 | `{ variant: 'desktop'\|'mobile', items: StockRow[], onLoadMore?, hasMore?, loadingMore?, total? }` | `HTMLElement` |
| `material-selector` | `js/components/material-selector.js` | 物料搜索选择器：按名称搜索、键盘上下/回车、选中确认（点击/输入/↑↓ 才展开，获焦不自动展开）；空关键字时平铺当前方向常用 Top10（不分组、不分类别，`pinned` 可传函数以随方向变化）；无精确匹配时给出「新建物料『X』」入口 | `{ value?, placeholder?, pinned?: string[] \| (() => string[]), getMatches?(keyword): string[], onPick?(name), onCreate?(keyword), onInput?(keyword), hintText?, emptyText? }` | `{ el, inputEl, focus(), open(keyword?), close(), getValue(), setValue(name) }` |
| `balance-hint` | `js/components/balance-hint.js` | 当前结存块（出库必显）：数量、重量、是否超过可出库量；编辑态可标注「不含本条」 | `{ name, quantity, weightKg, exists, excludingSelf?, compare?: { quantity, weightKg } }` | `HTMLElement` |
| `movement-form` | `js/components/movement-form.js` | 入库/出库表单：物料选择器 + 当前方向 10 个常用 chips（点击即选中）+ 数量 + 重量（单条录入）、方向联动文案、本地校验、提交中禁用（含 chips 与物料框）、错误提示保留内容、保存并继续、新物料确认（新增与编辑同一确认流）、编辑显示修改人；编辑出库时结存基准扣除本条 | `{ mode: 'create'\|'edit', direction, draft?, record?, today?, quickMaterials(direction): string[], searchMaterials(keyword): string[], isKnownMaterial(name): boolean, ensureMaterial(name): Promise<string\|null>, resolveBalance(name), onSubmit(payload), onError?(err, payload), onSaved({intent,payload}), onCancel() }` | `{ el, focusMaterial(), getValue(), isDirty() }` |
| `export-preview` | `js/components/export-preview.js` | 按业务日期导出 Excel 的预览内容：日期选择、当天全部有效入出库条数与样例、新工作簿结构与字段映射、不会改动项与纯本地「模拟导出」结果；日期切换只回调 `onDateChange`，不访问 store、不发请求、不读写文件 | `{ date, total: number\|null, loading?, error?, target: { fileName, sheet, sheetIndex, sheetCount, headerRow, firstDataRow }, fields, guarantees?, samples?, onDateChange?(date) }` | `{ el, update(state), simulate() }` |
| `refresh-stamp` | `js/components/refresh-stamp.js` | 数据时间/刷新状态，可带刷新按钮 | `{ at: Date\|null, refreshing?, error?, label?, compact?, onRefresh? }` | `HTMLElement` |
| `pull-refresh` | `js/components/pull-refresh.js` | 手机端下拉刷新手势与状态（下拉刷新/松开刷新/刷新中） | `{ scrollEl, onRefresh(): Promise\|void, threshold? }` | `{ busy(bool), destroy() }` |
| `demo-panel` | `js/components/demo-panel.js` | 原型演示开关（非产品功能） | `{ switches: Array<{key,label,checked}>, onToggle(key,checked), onReset?, hint? }` | `HTMLElement` |

核心工具：

| 模块 | 职责 | 关键 API |
|---|---|---|
| `js/core/dom.js` | 元素构造与时间格式化 | `h(tag, props, children)`、`icon(name,size)`、`clock/clockShort/dateISO/dateCN/dateFullCN` |
| `js/core/decimal.js` | 十进制字符串定点运算（BigInt，3 位小数），全程无浮点 | `parse/format/normalize/isValid/isPositive/add/sub/units` |
| `js/core/demo-data.js` | 演示物料名称（Excel 种子）+ 17 条流水（相对今天生成） | `build()` |
| `js/core/store.js` | 模拟 API：延迟、鉴权、错误码、库存校验、按页取数、物料候选 | `login/logout/listMovements/createMovement/updateMovement/deleteMovement/listStock/statsToday/balanceFor/movementById/searchMaterials/quickMaterials/createMaterial/materialExists/setDemo/reset` |

页面 → 组件拓扑：

| 页面 | 使用组件 |
|---|---|
| 桌面登录 | `banner`（登录失败） |
| 桌面首页 | `stat-card`、`banner`、`refresh-stamp` |
| 桌面流水 | `search-bar`、`movement-table`、`pagination`、`empty-state`、`modal`（表单/删除/新建物料/导出预览）、`movement-form`、`material-selector`、`balance-hint`、`export-preview`、`toast`、`banner` |
| 桌面结存 | `search-bar`、`stock-table`、`pagination`、`empty-state` |
| 手机登录 | `banner` |
| 手机首页 | `stat-card`(mobile)、`refresh-stamp`、`banner` |
| 手机流水 | `search-bar`(mobile)、`movement-list`、`empty-state`、`refresh-stamp`、`pull-refresh`、`banner` |
| 手机结存 | `search-bar`(mobile)、`stock-table`(mobile)、`empty-state`、`refresh-stamp`、`pull-refresh`、`banner` |

---

## 6. 后续 React 组件接入预留点

原型组件与目标 React 组件一一对应，替换时保持「页面组装 + 受控组件」的结构即可，无需改页面路由与交互逻辑。

### 6.1 映射表与 props 契约建议

| 原型组件 | React 组件 | props 契约建议 | 备注 |
|---|---|---|---|
| `banner` | `<Banner />` | `{ tone, title, message?, details?, actions?: {label,tone?,onClick}[], dismissible?, onClose? }` | 纯展示，无状态 |
| `modal` | `<Modal />` + `useModal()` | `{ open, title, message?, details?, note?, footer?, size?, dismissible?, onClose }` | 原型里的多层栈改为 `open` 布尔 + Portal 层级 |
| `toast` | `<ToastHost />` + `useToast()` | `{ message, tone?, duration? }` | 顶部单例容器，避免每页各挂一个 |
| `stat-card` | `<StatCard />` | `{ direction, recordCount, quantity, weightKg, badge?, foot?, variant? }` | `quantity/weightKg` 保持 string |
| `empty-state` | `<EmptyState />` | `{ title, description?, icon?, action?: {label,onClick} }` | — |
| `pagination` | `<Pagination />` | `{ page, pageSize, total, onChange(page) }` | 受控；页码窗口算法可沿用 |
| `search-bar` | `<SearchBar />` | `{ value: {keyword,direction,from,to}, fields?, onChange(next), onSubmit(), onReset() }` | 受控 + 受控校验，提交前不请求 |
| `movement-table` | `<MovementTable />` | `{ items: MovementDTO[], onEdit?(id), onDelete?(id), showActions? }` | 行内操作只抛事件 |
| `movement-list` | `<MovementList />` + RN `FlatList` | `{ items, total, hasMore, loadingMore, onLoadMore }` | 手机端建议 `FlatList` + `onEndReached` |
| `stock-table` | `<StockTable />` | `{ items: StockRowDTO[], variant }` | 桌面表格 / 手机卡片两种渲染 |
| `material-selector` | `<MaterialSelector />` | `{ value, onChange(name), onPick?(name), pinned, search(keyword), candidates, loading, onCreate?(name) }` | 原型为受控输入 + 同步候选；React 改为受控 + 异步候选（防抖后调 `GET /materials?keyword=`），`pinned` 按当前方向由服务端聚合提供；chips 在表单层渲染（与 `pinned` 同源） |
| `balance-hint` | `<BalanceHint />` | `{ name, quantity, weightKg, exists, compare? }` | 只展示；真实结存由 `GET /stock?name=` 提供 |
| `movement-form` | `<MovementForm />` | `{ mode, direction, defaultValues?, record?, onSubmit(payload), onSaved(intent), onCancel, error? }` | 推荐 react-hook-form + `packages/shared` 的 zod schema；`draft` → `defaultValues` |
| `refresh-stamp` | `<RefreshStamp />` | `{ at, refreshing, error?, label?, compact?, onRefresh? }` | 与查询状态同源 |
| `pull-refresh` | RN `RefreshControl` | `{ refreshing, onRefresh }` | 手机端直接映射原生下拉刷新，不保留手势实现 |
| `demo-panel` | 不迁移 | — | 仅原型走查工具 |

### 6.2 三条接入原则

1. **数据形状不变**：`MovementDTO`、`StockRowDTO`、`stats` 沿用 `js/core/store.js` 的字段与十进制字符串，React 侧直接替换数据源，不改组件 props。
2. **错误归一化**：组件只接收 `{ code, message, details }`（`VALIDATION_ERROR / UNAUTHORIZED / FORBIDDEN / NOT_FOUND / INSUFFICIENT_STOCK / NETWORK_ERROR / TIMEOUT / INTERNAL_ERROR`），由 api client 统一转换；提示文案与动作在页面层决定（见 §8 映射）。
3. **计算留在服务端**：`quantity`、`weightKg` 及所有合计一律字符串展示；前端不得 `parseFloat` 求和。原型里的 `decimal.js` 只用于本地演示与 409 文案中的差额展示，接入后应删除或仅保留格式化。

### 6.3 常用物料 Top10（pinned）的接入口径

老板二次走查裁决（覆盖此前「6 个稳定高频」）：下拉默认候选与表单 chips 同步＝**当前方向** Top10。
原型演示期由 `js/core/demo-data.js` 的 `quick` 静态写死两份清单（按 Excel「明细表」11577 条按方向计次得出），
`store.quickMaterials(direction)` 原样返回、不随录入变化，因此顺序稳定不跳动；切换方向即换清单。

实现阶段改由服务端聚合提供（例如 `GET /materials/quick?direction=in|out&limit=10`，按近 90 天该方向流水条数降序，
并列按首次出现时间），客户端只接收 `pinned: string[]`（随方向变化），不本地计算；打字时仍切为匹配度排序。

### 6.4 设计令牌对接

`css/tokens.css` 的 CSS 变量即设计令牌，可直接落到 React 项目的全局样式或 Tailwind 主题：

| 令牌 | 值 | 用途 |
|---|---|---|
| `--ink` / `--ink-2` / `--ink-3` | `#151b21` / `#47525d` / `#78838e` | 主文字 / 次文字 / 辅助文字 |
| `--brand` / `--brand-tint` | `#1c4a6e` / `#e9f1f7` | 主操作、导航激活 |
| `--in` / `--in-tint` | `#0d6a4d` / `#e4f3ed` | 入库方向 |
| `--out` / `--out-tint` | `#a0520c` / `#fdf1e2` | 出库方向 |
| `--danger` / `--warn` | `#b02a20` / `#8a5a00` | 错误 / 警示 |
| `--radius` / `--radius-lg` | `6px` / `10px` | 控件 / 卡片圆角 |
| `--font` | 系统字体栈 | 中文优先 PingFang / 微软雅黑 |

---

## 7. 数据契约（与文档 §4 对齐，单键改为物料名称）

```ts
type Direction = 'in' | 'out';

interface MovementDTO {
  id: string;
  direction: Direction;
  occurredOn: string;        // YYYY-MM-DD
  materialName: string;      // 物料名称，去首尾空格；结存分组键
  quantity: string;          // "12.500" 件
  weightKg: string;          // "1440.000" 千克
  createdByName: string;     // 列表展示用（真实接口可为 createdBy + 关联展示名）
  updatedByName: string;
  createdAt: string;         // ISO
  updatedAt: string;
}

interface StockRowDTO {
  name: string;              // 分组键 = 物料名称
  inQuantity: string; inWeightKg: string;
  outQuantity: string; outWeightKg: string;
  quantityBalance: string; weightBalance: string;
}

interface StatsDTO {
  date: string;
  in:  { recordCount: number; quantity: string; weightKg: string };
  out: { recordCount: number; quantity: string; weightKg: string };
}

interface MaterialOptionDTO {   // 候选：当前方向常用 Top10 + 搜索命中（均为名称字符串）
  direction: Direction;        // 清单所属方向（入库 / 出库各一套 Top10）
  pinned: string[];            // 当前方向常用 Top10，顺序即展示顺序（与 chips 同源）
  matches: string[];           // 关键字非空时的候选，已按匹配度排序
}
```

列表接口（流水 / 结存）统一按页取数，与真实 API 一致：

```text
GET /movements?page&pageSize&keyword&direction&from&to
GET /stock?page&pageSize&keyword
  page      默认 1，从 1 开始
  pageSize  默认 20，上限 100
  返回      { items, total, page, pageSize }   —— 只含当页数据，total 为筛选后的总条数
```

原型里 `store.listMovements(query)` / `store.listStock(query)` 就是这个入口（延迟 + 同样的默认值/上限裁剪），
桌面端翻页只重绘列表体与分页器，筛选条不重建，等价于真实前端的「只请求当页 + 局部刷新」。

写请求字段：`direction, occurredOn, materialName, quantity, weightKg`
（创建人/修改人/时间由服务端维护，客户端不可传）。

物料主数据只经新建物料接口写入：`POST /materials { name }`（原型 `store.createMaterial`），名称唯一、仅 editor 可调。
`POST /movements`、`PATCH /movements/:id` 都**不接受**主数据里没有的名称——返回 `VALIDATION_ERROR`（field = `materialName`），
不会顺带写入主数据；新增与编辑改未知名称时，前端一律先弹「新建物料『X』」确认，确认后才调 `createMaterial` 再保存。

---

## 8. 错误码 → 界面反馈映射

| code | 触发场景 | 界面表现（原型已实现） |
|---|---|---|
| `VALIDATION_ERROR` | 字段缺失、格式错误、数值 ≤ 0、物料名称为空、物料不在主数据、新建重名 | 表单内黄色提示 + 定位到出错字段 |
| `UNAUTHORIZED` | 未登录、token 过期、账号停用 | 红色提示「登录已过期」+「重新登录」；重新登录后回到原表单并回填（桌面） |
| `FORBIDDEN` | viewer 调写接口或新建物料 | 手机端不产生写请求；桌面端 viewer 改未知名称时表单内提示「没有新建物料的权限」，不写主数据也不保存 |
| `NOT_FOUND` | 记录不存在或已删除 | 页面级提示「记录可能已被删除，请刷新流水」 |
| `INSUFFICIENT_STOCK` | 结存不足 | 表单内红色提示：「『物料名称』数量不足 / 重量不足 / 数量与重量都不足」+ 可用结存 + 数量与重量逐项差额；保留已填内容 |
| 网络失败 | 断网 | 「网络不可用，记录未保存」；不伪装成功、不生成待发记录 |
| `TIMEOUT` | 请求超时 | 「结果未知，请先刷新流水核对」+「核对流水」动作 |
| `INTERNAL_ERROR` | 其他服务端错误 | 通用失败提示，不暴露 SQL/堆栈 |

---

## 9. 与文档 §3 / §7 的对照

| 文档要求 | 原型落地 |
|---|---|
| §3 桌面四页：登录/首页/流水/结存 | `desktop.html`，左侧导航切换 |
| §3 手机四页：登录/首页/流水/结存 | `mobile.html`，底部标签切换 |
| §3 首页＝今日记录数/总数量/总重量 + 新增入口 | 两张统计卡 + 右上「新增入库/新增出库」 |
| §3 流水＝新增、搜索筛选、分页、编辑、删除确认 | 页面操作行 + 筛选条 + 表格 + 分页 + 弹窗；翻页/筛选按页取数、只重绘列表 |
| §3 结存＝累计入库/出库/当前结存（数量与重量） | 结存表/卡按**物料名称**单键分组，数量与重量分列；桌面结存同样分页（page/pageSize 同契约） |
| §7 保存期间禁用按钮 | 提交时三个按钮禁用、主按钮变「保存中…」 |
| §7 成功后才提示成功并刷新 | 成功 toast + 列表/统计刷新 |
| §7 网络失败/401/403/409/500 明确提示 | 见 §8 映射 |
| §7 删除必须二次确认并说明影响结存 | 弹窗含「界面无法恢复」+ 删除后结存 |
| §7 库存不足保留已填内容 | 409 提示挂在表单顶部，字段值不变 |
| §7 Android 不展示新增/编辑/删除，长按菜单也无写操作 | 手机端无写按钮、无 FAB、`contextmenu` 被阻止 |
| §7 表单随方向显示入库/出库数量与重量，单位件/千克 | 分段切换即改标签与单位后缀 |
| §7 API 客户端统一处理 JSON/token/错误/超时 | `js/core/store.js` 一处模拟，页面不拼请求 |
| §4 十进制字符串 | 所有数量/重量与合计均为 `"x.000"`；运算用 BigInt 定点 |
| #7-1 单条录入（对齐工厂 Excel） | 物料选择器 + 数量 + 重量；结存按物料名称单键；新物料确认；保存并继续焦点回物料框 |

---

## 10. 明确未做

- 不做真实 API、Electron/Expo 工程、云函数、数据库迁移
- 不做离线缓存/补传、冲突合并、实时推送
- 不做真实导出/下载（仅保留预览与模拟结果）、设备管理、批次、单价金额、多仓库、审批
- 不做物料类别标签、批量导入、物料编码/规格字段（按 #7-1 已移除）
- 手机端不提供任何写入口（含长按菜单），登录后仅 GET

---

## 11. 导出到 Excel 预览（按业务日期 / 纯演示）

入口：`desktop.html?page=movements&open=export`（或在桌面端「流水」右上点「导出到 Excel」），手机端入口 `mobile.html?page=movements&open=export`。

- **业务日期**：对话框先选日期，默认上海业务当天（Asia/Shanghai）；桌面端可直接改日期或点「前一天 / 今天 / 后一天」，手机端同样提供前后一天与「今天」。
- **范围**：只导出所选日期的全部有效入库 / 出库，**不受**流水列表的关键字、方向、工人、起止日期筛选影响，也**不受分页或「加载更多」**影响；切换日期会重新统计当天条数。
- **目标（生成新文件）**：
  - 文件名：`出入库明细-YYYY-MM-DD.xlsx`（保存时可改目录；默认重名自动另取新名）
  - 工作表：`明细表`（第 5 个工作表，表头第 2 行）；数据自第 3 行起
  - 结构：与 `简易出入库表(1).xlsx` 同构的 10 个工作表；每天独立生成新工作簿，不追加到原表
  - 空结果：当天没有流水时仍生成仅含表头的有效 `.xlsx`
- **写入字段**：A 日期、C 商品名称、E 入库数量、F 出库数量、H 入库重量、I 出库重量；按方向只填一侧，另一侧留空。
- **不写入**：B / D / G（编号 / 单价 / 备注）、工人姓名与创建人、出库去向；工人信息只用于筛选和云端产量统计。
- **不会改动**：不修改、不覆盖 `简易出入库表(1).xlsx` 原模板或任何已有文件；桌面端保存位置由你在系统对话框选择，手机端走系统分享/保存面板。
- **模拟结果**：点「模拟导出（演示）」只在弹窗内显示「模拟完成（仅演示）」、文件名、条数与「明细表」起始行；不联网、不读取/写入或下载任何真实 Excel。

---

## 12. 实跑验证记录

环境：macOS + Chrome `--headless=new`，通过 DevTools Protocol 驱动真实点击，逐页逐状态断言，同时收集 `Runtime.exceptionThrown` / `console.error` / `Log.entryAdded`。
两个脚本都会先执行 `Emulation.setFocusEmulationEnabled { enabled: true }` + `Page.bringToFront`，让 headless 触发真实 focus/blur 事件——
否则「获焦自动展开」「重置后输入框未清空」这类问题会被假绿掩盖（审查第 1 次退回即因此漏检）。

```bash
cd design/prototype && python3 -m http.server 8899     # 静态服务
# 另一个终端用 CDP 驱动 Chrome（脚本为一次性验证脚本，未提交）
node /tmp/proto-test-7-1.mjs       # 主流程 107 项
node /tmp/proto-regress-7-1.mjs    # 深链、编辑态与主数据写入回归 42 项
# 导出预览：本次一次性 CDP 脚本（未提交），Chrome headless 打开 http://127.0.0.1:8898，31 项
```

结果：

```text
desktop: 登录 → 首页统计 3 条 / 513.000 件 / 1572.500 千克，出库 3 条 / 126.000 件 / 243.600 千克
desktop: 流水 17 条 / 6 条每页 / 3 页，行内有创建人，表头只有「物料名称」
desktop: 流水翻页只取当页：第 2 页 6 条与第 1 页不重叠；筛选条节点未重建（局部刷新）；筛选「钢丝2.0」重置到第 1 页 3 条
desktop: 关键字+方向+日期联查（钢丝2.0 出库 2 条）后点「重置」：关键字/方向/起止日期四个输入框 DOM 全部清空，列表回 17 条 3 页
desktop: 出库表单常驻 10 个出库 chips（钢丝1.95 起，顺序与清单一致），标注「出库常用」；点物料框默认候选＝同一清单
desktop: 打开表单（真实焦点）不自动展开下拉：菜单关闭、10 个 chips 与数量/重量同屏可见
desktop: 点 chip「钢丝1.6」→ 输入框回填、chip 高亮、出库结存 14.000 件 / 2212.000 千克
desktop: 输入「钢丝2.0」→ 候选只剩命中项、精确匹配第一、无「新建物料」；输入「钢丝1.」→ 上下键 + 回车选中第 2 项
desktop: 输入后 chips/默认候选让位（候选里没有围甲1.8），Esc 只关候选不关表单
desktop: 选中钢丝2.0 → 当前结存 5.000 件 / 0.750 千克
desktop: 409「『钢丝2.0』数量不足」，可用结存 5.000 / 0.750，超出 5.000 件，字段值保留
desktop: 改小数量后保存成功，列表 18 条；结存钢丝2.0 变 4.000 件 / 0.250 千克
desktop: 保存并继续 → 保留方向与日期、清空物料/数量/重量、焦点回物料框；chips 切为入库 Top10、不自动摊开下拉，入库下拉默认候选与 chips 同序
desktop: 提交中 chips 全部禁用（物料框同步禁用、按钮「保存中…」），此时点 chip 不改物料（仍为钢丝2.2），保存完成后 21 条
desktop: 编辑视图显示「最后修改人」；删除确认含「界面无法恢复」
desktop: 输入「镀锌钢丝4.0」→「新建物料『镀锌钢丝4.0』」→ 确认新建 → 入候选、结存 0 → 保存成功（20 条）
desktop: 断网提示 + 表单保留；401 → 重新登录 → 回原表单且回填；超时提示「结果未知，请先刷新流水核对」
desktop: 空数据（流水/结存/统计）全部为空态或 0
desktop: 结存分页：共 11 条 / 每页 6 条 / 第 1 页 6 行 → 第 2 页 5 行且不重叠 → 翻回第 1 页；按关键字筛选 1 行后「重置」输入框清空且回第 1 页
store:   默认 pageSize=20、上限 100；listMovements 页 1/2 各 6 条不重叠（total=17）；listStock 6 + 3 条不重叠（total=9）
mobile:  登录 → 首页两张统计卡，常驻「最后刷新 hh:mm:ss」
mobile:  流水 5 条/页、按物料名称显示、加载更多到 10 条、搜索「钢丝2.0」命中 3 条
mobile:  下拉手势出现「刷新中…」并更新时间
mobile:  结存卡按物料名称展示累计入库/出库/当前结存（数量+重量），钢丝2.0 为 5.000/0.750
mobile:  无编辑/删除/新增按钮，长按菜单被阻止
mobile:  断网 / 401 提示 + 重新登录回到原页面；空数据空态
result:  107 passed, 0 failed（主流程）

export: 桌面 ?page=movements&open=export 登录后打开预览：默认业务日期＝上海当天，文件 出入库明细-YYYY-MM-DD.xlsx，当天 6 条
export: 日期切换：前一天 0 条（提示生成仅含表头的空表），再前一天 4 条；文件名随日期变化，模拟结果显示对应条数与「明细表」第 3 行起写入
export: 列表筛选「钢丝2.0」（列表 3 条）后打开导出仍统计当天全量 6 条，弹窗明确「列表筛选不参与」「分页不参与」
export: 字段映射 A/C/E/F/H/I 写入，B/D/G、工人姓名/创建人、出库去向不写入；示例与文案不含工人姓名；不再出现「追加到 11,581 行」「当前筛选结果」等旧方案文案
export: 桌面 demo=empty 下导出预览仍可打开并显示 0 条与仅含表头；手机端 ?open=export 默认上海当天 6 条、前后一天切换正常，确认页显示日期/当天全量/新文件/不覆盖，确认提示未写入或下载
export: node --check（dom.js / export-preview.js / desktop-app.js / mobile-app.js）通过；git diff --check 通过
result:  31 passed, 0 failed（本次一次性 CDP 脚本，未提交）

regress: 手机 ?page=movements / ?page=stock 登录后落在对应页（active tab 与列表一致）
regress: 手机 ?page=stock&demo=401 → 401 → 重新登录 → 回到结存页且正常加载，不再是 401 循环
regress: 桌面 ?open=create-out&demo=insufficient 打开即预填 钢丝2.0 / 10.000 / 0.500，保存得 409「可用结存 5.000 件 / 0.750 千克」
regress: 桌面 ?open=create-in&demo=newcode 打开即预填 镀锌钢丝4.0，保存弹「新建物料『镀锌钢丝4.0』」，返回修改后内容仍在
regress: 桌面编辑 mv-009：结存基准「不含本条」= 60.000 件 / 9.000 千克，原数量不报警
regress: 桌面编辑 mv-009 改 61.000 → 409：「可用结存 60.000 件 / 9.000 千克」「超出 1.000 件」「重量充足：可用 9.000 千克」，无矛盾数字
regress: 桌面 ?open=delete:mv-017 深链直接打开删除确认（含「界面无法恢复」与物料名称）
regress: 编辑 mv-001 点候选里的「新建物料『镀锌钢丝6.0』」→ 同样弹确认；返回修改后表单仍在
regress: 编辑 mv-001 改成未知「镀锌钢丝5.0」→ 保存先弹「新建物料『镀锌钢丝5.0』」；返回修改后流水仍 17 条、再次输入仍给新建入口（无主数据写入）
regress: 编辑 mv-001 确认新建 → 保存成功、搜索该名称命中 1 条、候选里已有精确匹配（不再给新建入口）
regress: store 单测：createMaterial 重名 → VALIDATION_ERROR「物料「钢丝2.0」已存在。」；viewer → FORBIDDEN 且未写入
regress: store 单测：updateMovement / createMovement 用未知名称 → VALIDATION_ERROR「不在物料主数据里」，mv-001 名称不变、主数据未新增
regress: viewer 走 UI 编辑改未知名称 → 表单内「没有新建物料的权限」，表单保留、流水仍 17 条
regress: 入口 index.html 状态 / 二期 / 导出预览链接齐全（含一键导出预览）
regress: 桌面 ?demo=401（不带 open）重登后正常进首页，不重复置位
result:  42 passed, 0 failed；两端无 JS 运行时报错
```

反向验证（证明新断言不是假绿）：把同一组检查跑在退回前的提交 `0c5ca00`（`git archive 0c5ca00 design/prototype` 解到 /tmp/oldproto）上，
实测旧代码「重置后关键字输入框仍为 钢丝2.0」「打开表单即自动展开 10 条下拉」「提交中点 chip 把物料改成 钢丝4.0、chips 未禁用」三处全部复现；
修复后的同一脚本三项全部转绿（关键字空、菜单关闭、chips 禁用且物料不变）。

截图核对（1440×1000 桌面 / 760×1000 手机）：入口页、桌面登录/流水/结存（含第 2 页）、新增出库（10 个出库 chips 常驻 + 数量/重量可见、
保存按钮仍可见）、切到入库后的 chips 与下拉 Top10、输入搜索、409、手机登录/首页/流水/结存，布局与数字均符合预期。

### 结构化自检清单（无头浏览器不可用时按此逐项点）

| 页面 | 必查点 | 通过标准 |
|---|---|---|
| 入口 `index.html` | 两端卡片、状态与二期链接 | 必现状态、二期与导出预览链接均可点击且落到目标状态；`?page=movements\|stock` 登录后落在对应页 |
| 桌面登录 | 空密码/错密码 | 红色「用户名或密码不正确」 |
| 桌面首页 | 两卡数值与日期 | 记录数/数量/重量均 3 位小数，单位件/千克 |
| 桌面流水 | 筛选 + 翻页 + 空态 | 关键字只按物料名称过滤；共 N 条与页码一致；筛选无结果时给空态 |
| 桌面流水 | 编辑 | 弹窗底部显示创建人与最后修改人 |
| 桌面流水 | 删除 | 二次确认含「界面无法恢复」与删除后结存 |
| 桌面表单 | 常用 chips | 当前方向常驻 10 个 chips（两方向清单不同、顺序固定）；点击即选中并高亮；改方向 chips 立即换清单 |
| 桌面表单 | 物料选择器 | 点物料框展开的下拉默认候选＝当前方向 Top10（与 chips 同序）；输入后切匹配度排序、chips/默认候选不挡结果；↑↓ 移动、回车选中；Esc 只关候选 |
| 桌面表单 | 新建物料 | 无精确匹配时出现「新建物料『X』」，确认后入候选；重名/查看员不可新建；编辑改成未知名称也必须走同一确认，取消不写主数据 |
| 桌面表单 | 切换入库/出库 | 标签变「入库/出库数量·重量」，单位仍为件/千克 |
| 桌面表单 | 出库超量 | 409 提示含物料名称、可用结存、不足项与差额，输入不清空 |
| 桌面表单 | 编辑出库行 | 结存块标「不含本条」（钢丝2.0 为 60.000 件 / 9.000 千克）；原数量不报警；改超量时 409 的可用量与差额自洽 |
| 桌面表单 | 断网/401/超时 | 三种提示文案与动作各不相同；401 登录后回填 |
| 桌面表单 | 保存并继续 | 方向/日期保留，物料/数量/重量清空，焦点在物料框；chips 按方向保持，不自动摊开下拉 |
| 桌面结存 | 分组与合计 | 每个物料名称一行；结存=入库−出库（数量与重量） |
| 桌面结存 | 分页 | 与流水同一翻页控件；第 2 页只显示剩余行，页间不重复；搜索后回到第 1 页 |
| 桌面流水 | 按页取数 | 翻页/筛选时筛选条不重建（输入不丢），只换列表与页码；共 N 条口径与实际总条数一致 |
| 桌面流水/结存 | 重置 | 点「重置」后关键字/方向/起止日期输入框本身清空（DOM 值为空），列表回第 1 页全量 |
| 桌面流水 | 导出到 Excel 预览 | 默认上海当天，可改日期或用前一天/今天/后一天；只统计当天全部有效入出库，不受列表筛选与分页影响；文件名为 `出入库明细-日期.xlsx`，工人姓名不写入；空结果提示仅含表头；点「模拟导出（演示）」只出结果，不读写或下载真实 Excel |
| 手机流水 | 导出到 Excel 预览 | 入口可用；默认上海当天，可切前一天/后一天/今天；确认页显示业务日期、当天全量、新文件名与不覆盖原表；不写工人姓名 |
| 桌面表单 | 打开与提交 | 打开表单、保存并继续都不自动展开下拉（chips + 数量/重量 + 保存按钮同屏）；提交中 chips 与物料框禁用，点 chip 不改物料 |
| 手机全部页面 | 写入口 | 无新增/编辑/删除按钮、无长按菜单、无 FAB |
| 手机流水/结存 | 刷新 | 头部常驻最后刷新时间；下拉出现「刷新中…」；加载更多累加 |
| 手机全部页面 | 状态 | 断网/401/空数据均有明确提示与可恢复动作 |