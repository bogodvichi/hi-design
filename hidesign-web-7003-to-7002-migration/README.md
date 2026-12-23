# hidesign-web：7003（旧）→ 7002（新）迁移方案

目标：把 **7003（Hi Design Team 0.21.7 配套后端，`E:\platform\hidesign-web-offical`）** 升级到与 **7002（当前最新，`D:\platform\hidesign-web`）** 一致的后端能力，同时**尽量不影响 0.21.7 客户端的既有功能**。

## 1. 结论速览

| 项 | 结论 |
| --- | --- |
| 数据库迁移 | 纯增量：4 张新表 + 1 个新列 + 4 列放宽为可空 + 1 个唯一部分索引 + 7 个 `updated_at` 触发器。脚本可直接执行、幂等、单事务、失败自动回滚 |
| 数据迁移 | **不需要**。不复制 7002 的任何数据；7003 的名称注册表已完整（35 skill + 5 mcp = 40 行，`ready=true`；未注册 skill / mcp = 0），无需回填 |
| 路由层 | 纯新增、**零删除**。0.21.7 使用的所有接口路径都保留 |
| 行为变更 | 7 个既有接口有语义变化（团队创建、分享生成/查看、项目转移、Skill 命名、评论拉取、社区头像），必须回归 |
| 硬阻塞 | 5 个，缺任何一个都会启动失败或核心功能不可用（见第 4 节） |
| 7002 现状 | 已在 2026-12-22 完成 `packages` / `assets` 内置改造并重启验证，**7002 不再引用任何仓库外目录**（见 `15_packages内置改造方案.md`）。`share_link.js` 的**分享产物清理补丁**与**旧模板分流补丁**都已落到文件（MD5 `cb0bfe90…` / 35,172 字节），但 **7002 未重启**（PID 29752），运行态行为零变化（见 `16_`、`17_`） |
| 内置资源 | 7003 **不需要重写任何路径**：从 7002 根目录原样镜像 `packages`（22 文件）+ `assets`（3 文件）即可，两侧 `app` 目录层级完全相同 |
| 建议顺序 | 先执行 SQL（对旧代码无害）→ 依赖与 `packages` → 代码 → 配置 → 重启验证 |
| **执行状态（2026-12-23）** | **7003 迁移已执行完成并通过冒烟**。备份 → SQL → 依赖 → `packages`/`assets` → 25 文件代码同步 → 配置 → 重启 → 验证全部完成；历史分享链接已用 `HDW_SHARE_KEEP_LEGACY_HTML=1` 做代码级分流，实测逐字输出旧模板。**7002 未重启、行为零变化；分享产物一次性清理未执行**（仍需单独批准） |

## 2. 事实基线

| 项 | 7003（旧，目标库 `hidesign-offical`） | 7002（新，参考库 `hidesign`） |
| --- | --- | --- |
| 部署目录 | `E:\platform\hidesign-web-offical` | `D:\platform\hidesign-web` |
| 监听端口 | 7003 | 7002 |
| Node | `C:\nvm4w\nodejs\node.exe`（v24.22.3） | 自带 `.runtime\node24`（v24.18.0） |
| 启动方式 | `start-hidesign-web.cmd`，前台，`egg-scripts start --title=egg-server-hidesign-web-offical --workers=4` | 同名脚本，`--daemon` |
| 服务标题 | `egg-server-hidesign-web-offical` | `egg-server-hidesign-web` |
| 仓库外依赖 | 无。根目录**目前还没有** `packages` / `assets`（2026-12-22 实测），迁移时从 7002 根目录镜像 | **已清零**：`packages`（22 文件）与 `assets`（3 文件）已内置到 `D:\platform\hidesign-web\` 根目录 |

数据库名以服务器实际为准：`select datname from pg_database` 返回 `hidesign`、`hidesign-offical`、`himind`、`postgres`。
**服务器上不存在 `hidesign-web` / `hidesign-web-offical` 这两个库**，本方案与脚本一律使用实际库名：7003 = `hidesign-offical`，7002 = `hidesign`。数据库连接信息（host / port / user / database）保持 7003 原值不动。

## 3. 交付文件

| 文件 | 用途 |
| --- | --- |
| `01_migration.sql` | **可直接执行**的数据库迁移脚本（幂等、单事务、含前置校验与后置校验） |
| `02_rollback.sql` | 数据库回滚脚本（新表有数据时拒绝删除，避免误删） |
| `03_verify.sql` | 只读校验脚本，迁移前后各跑一次 |
| `10_差异清单.md` | 数据库 / 代码 / 配置 / 依赖 / 静态资源的完整差异 |
| `11_接口变更清单.md` | 新增接口与既有接口的行为变更 |
| `12_配置与部署调整.md` | 必须做的部署动作（文件清单、依赖、密钥、启动脚本） |
| `13_风险矩阵与控制.md` | 风险、影响、控制措施、灰度与回滚判据 |
| `14_执行步骤与验证清单.md` | 分阶段执行步骤与冒烟验证清单 |
| `15_packages内置改造方案.md` | 7002 已执行的 `packages` / `assets` 内置改造（做法、校验结果、漂移控制），7003 照此执行 |
| `16_分享产物清理与风险控制.md` | 7002 分享产物清理补丁（内容 / 行为规则 / 实测对账）、存量孤儿的一次性受控清理流程、0.21.7 分享链路兼容性复核、7003 继承要求 |
| `17_历史分享旧模板兼容方案.md` | 历史分享链接继续走旧模板的**代码级**方案（`share_link.js` L729 分流 + `_shouldLiveRender` L355 + `HDW_SHARE_KEEP_LEGACY_HTML` 开关）、执行记录与实测验证 |
| `ops/` | 服务器上直接可跑的脚本：`mirror-7003.ps1`（25 文件 + `packages` / `assets` 三段校验）、`config-7003.ps1`（端口 / 启动脚本 / 密钥）、`patch-share-link-legacy-html.ps1`（旧模板分流补丁）、`check-refs.ps1`（引用解析校验，预期 `ok 34 miss 0 ext 0`）、`diff-app.ps1`（两侧 `app` 差异）、`schema-dump.sql`（只读 schema 指纹） |

## 4. 五个硬阻塞（必须先解决）

1. **`packages` 必须内置到 7003 自己的根目录**。新代码在 `app/utils/*.ts`、`app/controller/api/comment.js`、`app/controller/api/share_link.js`、`app/utils/workspace-access.js` 里以相对路径引用 `packages/contracts`、`packages/preview-comments`、`packages/components`（含 `.ts` 与 `.css`，共 12 个文件 32 处）。7002 已完成同样改造，引用全部指向自身根目录内的 `packages/`。7003 根目录目前**没有** `packages`，必须把 **`D:\platform\hidesign-web\packages`（22 个文件）** 镜像到 **`E:\platform\hidesign-web-offical\packages\`**，否则 **`app/router.js` 加载即崩，服务起不来**。
   - **不需要重写任何路径**。7002 的这批代码已是内置改造后的版本；7003 的 `app` 目录层级与 7002 完全相同（`app` 根 1 层、`app/utils` 2 层、`app/controller/api` 3 层），原样复制后相对前缀自动落在 7003 自己的根目录。
   - 镜像源**只能用服务器上的 `D:\platform\hidesign-web\packages`**。不要用 `D:\platform\packages`（7002 已不再引用它），也不要用本地仓库的 `hidesign-web/packages`（19 文件闭包，且 `contracts/src/api/workspace-library.ts` 与服务器版本实质不同）。
2. **依赖缺失**。7003 的 `node_modules` 顶层没有 `cheerio`、`postcss`、`pdfjs-dist`；`@babel/parser` 是 7.28.6（7002 固定 7.29.3）。`workspace-overview-share.ts`、`workspace-overview-review-archive.ts` 顶层静态 `import cheerio / postcss / @babel/parser`，而它们被 `router.js → workspace-overview.ts` 在启动时加载；`comment.js` 顶层经 `share-review-oa.js` `require('cheerio')`。→ **缺 `cheerio` / `postcss` 会直接启动失败**；`pdfjs-dist` 是懒加载，缺失只会在工作区库文本解析时报错。
3. **`app/data/preview_template.html` 两边内容不同**（7002 MD5 `f5c1f828d1ced5796d00ddc3ba1094eb` / 125,334 字节，7003 迁移前 MD5 `3af74b28d4fa9411193e04a9ddf11de1`）。新代码依赖新模板里的标记做 live review / 分享页渲染，必须同步 7002 版本。
4. **`app/controller/api/comment.js` 硬编码 `LOCAL_REVIEW_ORIGIN = 'http://127.0.0.1:7002'`**。7003 必须改成 `http://127.0.0.1:7003`，否则桌面端 review handoff 与本机密码登录分支全部失效（表现为 503）。
5. **3 个静态资源必须内置为 `assets`**。`app/utils/preview-template.ts` 与 `app/utils/workspace-overview-review-manuscript.ts` 引用 `assets/upgrade/hero-home-1440.webp`、`assets/axure-prototype/interaction-player.html`、`assets/axure-prototype/data/document.js`（2 处）。7003 根目录目前**没有** `assets`，必须把 **`D:\platform\hidesign-web\assets`（3 个文件）** 镜像到 **`E:\platform\hidesign-web-offical\assets\`**；缺失会导致分享评审页与总览稿件评审页资源 404 / 渲染失败。同样**不需要重写路径**。

## 5. 执行顺序

1. **备份**：`hidesign-offical` 全库 `pg_dump` + `E:\platform\hidesign-web-offical` 目录（含 `app/data`、`app/public/webresources`、blob 目录）。
2. **数据库**：执行 `01_migration.sql`（纯增量、对 0.21.7 无害，可先于代码执行），再跑 `03_verify.sql`。
3. **依赖与内置资源**：把 `D:\platform\hidesign-web\packages`（22 文件）镜像到 `E:\platform\hidesign-web-offical\packages`、`D:\platform\hidesign-web\assets`（3 文件）镜像到 `E:\platform\hidesign-web-offical\assets`（**原样复制，无需重写路径**），并安装 4 个依赖（命令与校验见 `12_配置与部署调整.md`）。
4. **代码**：按 `12_配置与部署调整.md` 的文件清单同步 **25 个文件**（新增 15 个、覆盖 10 个；`app/utils/share-assets.ts` 不能漏，否则启动即 `Cannot find module`）。
5. **配置**：`comment.js` 端口、`start-hidesign-web.cmd` 环境变量、新生成 `config/.hdw-share-review-key`。
6. **重启 7003** 并按 `14_执行步骤与验证清单.md` 冒烟。

回滚顺序与上面相反：**先回滚代码并重启**（这是唯一真正的风险窗口），数据库可以保留新结构（旧代码会忽略），需要完全还原时再执行 `02_rollback.sql`。

## 6. SQL 执行方式

在服务器上（psql 位于 `D:\Program Files\PostgreSQL\11\bin\`）：

```bat
"D:\Program Files\PostgreSQL\11\bin\psql.exe" -h 10.15.68.104 -p 5432 -U yapovichi -d hidesign-offical -W -v ON_ERROR_STOP=1 -f 01_migration.sql
```

- 用 `-W` 交互输入密码，或在当前会话里设置 `PGPASSWORD`；**不要把密码写进脚本或文档**。
- 不要加 psql 的 `-1`：脚本自己管理事务（`BEGIN … COMMIT`）。
- 脚本内置前置校验：连到 `hidesign`（7002 库）或非预期库时直接 `RAISE EXCEPTION` 拒绝执行。
- 迁移后立刻执行只读校验：

```bat
"D:\Program Files\PostgreSQL\11\bin\psql.exe" -h 10.15.68.104 -p 5432 -U yapovichi -d hidesign-offical -W -v ON_ERROR_STOP=1 -f 03_verify.sql
```

预期：所有检查项 `status = OK`；4 张新表行数为 0（迁移只做结构，不搬数据）。

## 7. 验证要点

- 数据库：`03_verify.sql` 全部 `OK`；`share_links` 现有 24 行 `project_id` 全部非空，唯一部分索引可建。
- 服务：进程能起来（`app/router.js` 加载 `.ts` 成功，无 `Cannot find module '.../packages/...'`）。
- 内置资源：在 `E:\platform\hidesign-web-offical` 里跑引用解析校验脚本（见 `15_packages内置改造方案.md` 第 4.1 节），预期 `RESULT ok 34 miss 0 ext 0`。
- 0.21.7 客户端回归：登录、建团队、项目列表、评论同步、分享生成/查看、Skill 创建与更新、项目转移。
- 新能力冒烟：工作区库（library）、工作区总览（overview）、分享 review、IRDMS 关联、Git 引用。

## 8. 回滚

| 场景 | 动作 |
| --- | --- |
| 启动失败 / 核心功能不可用 | 用备份目录还原 `app/`、`config/`、`package.json`、`node_modules`，重启 7003。数据库**保留**新结构即可 |
| 需要完全还原数据库结构 | 代码回滚后执行 `02_rollback.sql`（新表有数据时会拒绝删除，需先导出或清理） |
| 只回滚数据库、不回滚代码 | **不可行**。新代码强依赖新表与新索引，会立刻报错 |

## 9. 明确不做的事

- 不改任何表的 owner / ACL（7003 现有表 owner 全是 `yapovichi`，仅 `resource_name_registry*` 是 `postgres`）。
- 不执行 7002 的 `029_hidesign_app_privileges.sql`。
- 不改 `project_comments.seq` 的默认值：7003 继续用 `project_comments_app_seq`（last_value=47，23 行），新代码只依赖 `seq = DEFAULT`，从不按名字引用序列。
- 不重命名 `idx_community_publisher_profiles_avatar_stable`（7002 只是名字不同，列相同）。
- 不执行 `resource-name-registry-backfill.js`：7003 注册表已覆盖全部 skill / mcp。
- 不动 7003 独有的 `ecosystem.config.js`、`config/bak`、`scripts/read-prod-config.js`、`scripts/write-startup-config.js`，也不动 pm2 相关 scripts。
- 不擅自重启 7002、不擅自执行分享产物的一次性清理（7002 约 727.9 MB / 48 个孤儿目录）：两者都需用户批准，流程见 `16_分享产物清理与风险控制.md`。
