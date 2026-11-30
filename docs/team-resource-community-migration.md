# 团队 Skill / MCP 迁入社区

迁移功能与隔离验证已完成。2026-11-18 已部署到 dev 并实际迁移当前可处理的 4 项资源，另 7 项保留待处理；正式服务未部署或重启。

## 归属与可见性

- 团队页保留项目、成员。旧团队 Skill / MCP 地址转到社区对应页。
- 迁移对象是团队中的原始 Skill / MCP；独立社区发布副本、社区导入、已删除资源不重复迁移。
- 创建者由资源的 `owner_member_id` 与同团队的成员记录匹配，不能使用执行迁移的管理员代替。
- 目标为创建者的个人账号成员身份。资源进入 `department:<二级部门标识>` 范围，同部门成员可读，创建者可管理。
- 二级部门取服务端 OA 会话验证结果。浏览器传入的组织或用户名不能改变归属；没有全量组织查询接口时，需创建者登录新版社区同步组织信息。缺失信息的资源保留原处，列入待处理清单。
- 团队所有者、管理员可迁移本团队资源；普通成员仅可迁移自己的资源；访客不可迁移。
- 个人身份冲突、非可写账号、上传未完成、Skill 版本或文件缺失均阻断对应项。

## 执行语义

社区 Skill / MCP 页显示迁移摘要，点击“查看迁移清单”核对创建者、部门和待处理原因，再点击“迁移可处理项”。只查看不会迁移资源。服务未部署或建表未完成时显示不可用提示，不会以公开资源冒充部门结果。

API：`GET /api/community/resource-migrations` 获取清单；`POST` 同地址提交 `{ planId }`。

CLI 使用相同接口：

```sh
od community migrate plan --json > migration-plan.json
# 核对 migration-plan.json 后执行：
od community migrate apply --prompt-file migration-plan.json --json
# 也可使用 apply --plan-id <planId>；--prompt-file - 支持标准输入。
od skill hub list --source hdw --range department --workspace <id> --workspace-member <id> --json
od mcp cloud list --range department --workspace <id> --workspace-member <id> --json
```

- 执行前重新检查权限、归属、部门、版本完整性与资源更新时间；清单变化返回 409，要求刷新后核对。
- 资源、目标成员、Blob 引用、既有定向分享的归属和审计记录在同一事务提交。任何一步失败整体回滚。
- 保留资源 ID、历史版本、发布指针和文件内容，不复制资源、不删除原 Blob 引用；重复提交已成功的清单返回既有结果。
- 审计记录提供旧团队地址别名，读取仍须经过部门、所有者或定向分享权限校验。MCP 既有连接可沿旧身份断开，更新后使用新身份并保留本地凭据。
- 已有独立公开发布副本仍保留原有可见范围、ID 与版本；其源地址通过迁移别名继续解析。
- 新建 Skill / MCP 发布可选择公开或本部门，范围由服务端已验证的组织信息授权。同一源资源最多保留一个活跃社区发布；更新保持发布范围，取消发布保留源资源和已有安装。

## 部署顺序

1. 对选定环境按既有数据库变更流程应用 `hidesign-web/scripts/022_community_resource_migration.sql`。该文件只创建组织快照与迁移审计表，不迁移资源。
2. 部署 HDW 的鉴权、社区目录及迁移接口，再部署 daemon / web。迁移需要这三层一起生效。
3. 创建者登录社区同步组织信息；管理员核对清单，处理缺失身份、组织或内容。
4. 只有明确决定执行该环境迁移后，才提交已核对的 planId。部署代码不会自动执行迁移。

数据库已提交的迁移不提供“一键撤回”入口；事务回滚仅覆盖尚未提交的失败操作。

## 验证

使用 Node 24。常规验证：

```sh
node --test hidesign-web/test/app/controller/api/community-resource-migration.test.ts hidesign-web/test/app/controller/api/workspace-access.test.ts
pnpm --filter @open-design/daemon exec vitest run -c vitest.config.ts tests/community-resource-migration.test.ts tests/skills/cloud-catalog.test.ts tests/collab/community-resource-copy.test.ts tests/routes/cloud-mcp-install.test.ts
pnpm --filter @open-design/web exec vitest run -c vitest.config.ts tests/components/CommunityResourceMigration.test.tsx tests/components/TeamSpaceView.tabs.test.tsx tests/components/SquareView.community-filters.test.tsx --maxWorkers=2
```

隔离 PostgreSQL 测试无需配置数据库地址，使用临时 PGlite 与临时文件，只加载测试 schema 和模拟账号。PGlite 是可选测试工具，不加入产品依赖：

```sh
migration_test_dir=$(mktemp -d)
npm install --prefix "$migration_test_dir" --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.3.14
HDW_TEST_PGLITE_MODULE="$migration_test_dir/node_modules/@electric-sql/pglite" node --test hidesign-web/test/app/controller/api/community-resource-migration-postgres.test.ts
```

隔离测试覆盖真实 SQL 建表、过期清单拒绝、中途失败回滚、重复提交、创建者归属、版本/文件保留、分享归属更新、部门目录和“我的发布”。单连接 PGlite 不验证生产 PostgreSQL 多连接并发与 advisory lock；现有环境部署、真实账号端到端操作与打包客户端验收仍需在选定环境完成。

本轮扩大检查保留的基线问题：`039d9d93` 的独立 worktree 同样复现 `CloudMcpList.connection-state.test.tsx` 两条团队连接测试失败，以及 `identity-audit-regressions.test.ts` 三条资源回归测试失败；本次未修改其业务行为或降低断言。

## 2026-11-18 dev 执行结果

- 已迁移翁文秀的 3 个 Skill、1 个 MCP，归属本人账号与技术平台部。
- 已验证部门目录、原资源地址、文件哈希、版本与引用保留、重复提交。
- 剩余 7 项保持原状：当前账号权限内的 6 项等待创建者组织信息同步；另 1 项需创建者或该团队管理员执行。
- 历史登录的组织 userInfo 保存在各客户端；旧云端成员记录未保存部门。已有有效登录状态的用户打开新版 dev 社区即可自动同步组织，无需强制退出重登。
- 实际执行发现成员表没有 workspace_name 列，首次事务完整回滚；移除该字段，并在真实表结构对应的隔离测试中复现和修复后重试成功。

## 2026-11-24 开发补充

新建部门发布已贯通个人源发布、本地导入、更新、取消及安装路径。CLI 的 `od skill publish`、`od mcp publish` 支持 `--scope public|department:<id>`；`unpublish`、`update-publication` 与界面复用相同接口。部门标识不能扩大当前账号的服务端部门权限；“我的发布”保留本人历史部门发布供管理，部门筛选仍只展示当前部门。

MCP 配置、社区连接和 CLI `od mcp cloud connect` 只负责保存配置并接入当前账号，不主动探测、启动 OAuth、打开授权页或要求用户测试；接入后可在会话中选择。JSON 中的环境变量和请求头随安装请求仅保存在本机，不上传到社区模板。云端保存成功但本机接入失败时明确提示部分成功，并只重试接入，不重复创建资源。

实际 MCP 调用沿用现有凭据和令牌续期。只有调用实际报告需要认证或额外权限时，AI 才在当前会话说明目标操作、所需权限和可选授权方式，通过 `<question-form>` 等待用户决定；用户同意后可使用 `od mcp authorize <server-id> --json` 获取授权地址并在会话中继续。配置页不承担授权审批。普通 403、网络失败不等同于 OAuth 授权要求。

`od mcp probe <server-id> --json` 保留为显式诊断命令，配置和连接流程不调用它，诊断结果不会改变 MCP 的启用状态。已保存的 OAuth 凭据可自动续期，晚到的续期结果不能复活已断开的授权。

上述为本次源码行为。真实第三方服务、真实 AI 对话授权和已运行客户端仍需单独验收，不以模拟响应或提示词断言代替。
