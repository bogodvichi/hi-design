# 欢迎来到 HiDesign

HiDesign 是一个面向设计与研发协作的本地优先工作台：Web 界面、后台守护进程（daemon）与桌面壳协同工作，让设计稿、任务与智能体能力在同一个工作区里流转。

## 快速开始

- 环境与启动：见 [QUICKSTART.md](QUICKSTART.md) 和 [CONTRIBUTING.md](CONTRIBUTING.md)
- 产品说明与术语：见 [README.md](README.md) 和 [DEVELOPMENT.md](DEVELOPMENT.md)
- 本地开发生命周期统一使用 `pnpm tools-dev`，不要新增或恢复 `pnpm dev` 一类的旧入口。

## 工作区一览

| 目录 | 作用 |
| --- | --- |
| `apps/web` | Next.js App Router Web 运行时 |
| `apps/daemon` | 本地守护进程、`/api/*`、智能体与 `od` CLI |
| `apps/desktop` | Electron 桌面壳 |
| `packages/contracts` | Web 与 daemon 共享的纯 TypeScript DTO 契约 |
| `packages/sidecar-proto`、`packages/sidecar` | 业务协议与通用 sidecar 运行时 |
| `standards` | UI 规范与组件配方 |
| `e2e` | 用户级冒烟测试与 Playwright UI 自动化 |

完整的目录职责与边界约定见 [AGENTS.md](AGENTS.md)。

## 提交前请留意

- 先读根 [AGENTS.md](AGENTS.md)，修改 `apps/`、`packages/`、`tools/` 等目录前再读该目录下的 `AGENTS.md`。
- 涉及产品、API、Schema、迁移或 UI 的改动，先读 [DEVELOPMENT.md](DEVELOPMENT.md)。
- 提交信息不要包含 `Co-authored-by` 或其他 co-author 元数据。
- 新增能力需要同时覆盖 Web UI 与 `od` CLI，并复用同一套 `/api/*` 与 `packages/contracts` 契约。

欢迎贡献代码，也欢迎把踩过的坑写进文档。
