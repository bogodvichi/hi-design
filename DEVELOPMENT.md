# DEVELOPMENT.md

本文件是术语与开发概念澄清的核心文档。产品、API、Schema、迁移或 UI 命名不确定时，先按本文对齐；如需改变术语或概念边界，先更新本文，再同步实现和文档。

## 核心术语

| 当前术语 | 旧术语 | 稳定标识 | 使用约定 |
| --- | --- | --- | --- |
| 项目 | 团队、项目空间、workspace | `workspaceId` | 开发者说“项目”时，指的是 workspace/team。不要使用“团队 ID”作为新术语，也不要引入 `projectId`。 |
| 任务 | 旧“项目”/project | `taskId` | 旧“项目”现在表示任务。新对外命名使用任务；存量记录保留原标识和关系。 |
| 会话 | 会话/conversation | `conversationId` | 会话概念保持不变，仍然挂在任务下面。 |
| 任务目录 | 原 `projects` 目录 | 保留底层路径常量 | 原 `projects` 目录在语义上是任务目录。底层数据目录和路径常量保持不变，不要仅为改名做目录迁移。 |

## 概念层级

旧概念链是：

```text
团队 -> 项目 -> 会话
```

新概念链是：

```text
项目 -> 任务 -> 会话
```

对应关系：

- 旧的团队提升为新概念中的项目，标识统一为 `workspaceId`。既有 `teamId` 只作为兼容别名或迁移映射，最终对外语义应收敛到 `workspaceId`。
- 旧的“项目”降级为新概念中的任务，新命名使用 `taskId`。旧 project 数据、旧 project 目录和旧 project 记录按任务语义接入；不要把旧 project ID 改叫或复用为 `workspaceId`。
- 会话概念不变，继续挂在任务下面。

## 命名规则

- 不要把 team、workspace、project 建成三个平行概念；新“项目”统一指向同一个顶层 workspace/team 上下文。
- 不要使用 `projectId`、`newProjectId` 或另一个项目 ID 字段。当接口表示“项目”时，字段使用 `workspaceId`。
- 不要为新逻辑生成 `newTeamId` 或额外的 workspace ID；标识沿用同一个 `workspaceId`。
- 迁移或兼容层必须保留存量 ID，并显式写出 `teamId` 到 `workspaceId`、旧 project ID 到 `taskId` 的映射，而不是重新推导。
- 调用既有目录常量时可以继续使用底层原路径或常量名，但对外语义和注释要按“任务目录”表达。
- UI 文案、请求示例、响应示例和迁移说明优先使用“项目”、“任务”和“会话”，避免继续引入新的同义词。

## 概念边界

- 项目上下文承载 `workspaceId`、成员、角色、成员状态、项目类型和关联配置；不要把资料库资源权限直接混入项目通用权限。
- `GET /api/workspace/context` 返回项目分类和 IRDMS 关联信息：
  - `workspaceKind: 'irdms' | 'normal'` 表示当前项目是否为 IRDMS 项目；判断时使用 `workspaceKind === 'irdms'`，不要新增 `isIrdmsProject` 布尔字段。
  - `irdmsProjectId: string | null` 是 IRDMS 项目的稳定引用；值为 `null` 或缺省表示未绑定。
  - `workspaceType: 'personal' | 'team'` 是 workspace 形态，和 `workspaceKind` 是独立维度；不要用 personal/team 推导 IRDMS 状态。
- 任务属于项目上下文，是对旧项目语义的接入层；任务与对话、文件、成果物的关系要在专门契约中定义，不在本文临时推导。
- 存量数据迁移只迁移语义和引用关系，不因为“团队改叫项目”或“旧项目改叫任务”而改变底层目录和稳定 ID。

## 常见澄清

- “创建团队”应理解为“创建项目”或“创建 workspace”。
- “团队列表”应理解为“项目列表”。
- “项目 ID”就是 `workspaceId`；不要说 `projectId`。
- “创建项目”指新的顶层项目，不是旧的 project；旧 project 应说成“任务”。
- “读取 projects 目录”指的是读取底层任务目录；不要据此再造一个新的 projects 概念。
- “是否 IRDMS 项目”指的是读取 `/api/workspace/context` 里的 `workspaceKind`，不是读取个人/团队形态。
