# factory-cloud-datasync

工厂物料入出库管理系统：Electron 桌面端 + Expo 手机端 + CloudBase HTTP 云函数的共享 monorepo 工程。

## 结构

| 目录 | 说明 |
| --- | --- |
| `apps/desktop` | Electron 桌面端（出入库操作台） |
| `apps/mobile` | Expo / React Native 手机端 |
| `cloudfunctions/material-api` | CloudBase HTTP 云函数（物料 API） |
| `packages/shared` | 双端共享领域模型与逻辑 |
| `scripts` | 种子数据、账号管理、集成测试 |
| `docs` | 部署与实施文档 |

## 开发

```bash
npm install        # 安装依赖（Node >= 22）
npm run build      # 构建 shared 包
npm test           # 构建 + 单测 + 集成测试
```

## 部署

见 [docs/7-6-deployment.md](docs/7-6-deployment.md)。

## 安全说明

- 仓库不包含任何凭据；`cloudbaserc.json` 中的 `JWT_SECRET` 通过环境变量注入（`{{env.JWT_SECRET}}`）。
- 本地业务数据表格与构建产物已在 `.gitignore` 中排除。
