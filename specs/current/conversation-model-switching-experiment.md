# 会话模型切换探索版

分支：`codex/conversation-model-switching`。本轮验证短会话跨 CLI/API 的通用文本交接，不做长会话自动摘要或底层 session 格式迁移。

## 使用与数据

- 首页选择器修改新会话默认值；任务内选择器通过会话 PATCH 接口保存独立的连接/Agent、模型、推理和服务档位选择。
- 一级列出可用 CLI 与已配置 API 连接，二级选择模型；连接和模型均使用可搜索选择控件，连接选项带对应图标。模型目录失败时可在模型搜索框输入自定义模型，无额外的模型 ID 字段。按钮仅显示图标、分割线、状态圆点和模型名称，浮窗保持右对齐。
- 设置的 API 页面使用独立卡片。Lanz 地址预置，凭证优先通过当前 OA 登录获取；其他连接可以添加、编辑、保存收起或移除。同协议的不同连接不会覆盖彼此。
- Lanz 卡片固定在顶部，与其他提供商之间使用浅分割线。名称后显示状态圆点和可用性文字；配置和浅描边红字移除按钮位于右侧。动态表单采用发布/评审表单的字段尺寸、间距和操作栏，宽屏双列，窄屏单列。
- “你的 CLI”卡片保持无外描边和固定底色，悬浮、点击与展开时不改变卡片背景；内部配置复用提供商表单的字段样式与响应式双列布局，原有选择、测试和自动保存行为保留。
- 对话区、CLI 设置和 API 提供商模型面板使用同一套选中标记、悬浮效果、阴影和字号；搜索框顶部留白与左右一致。CLI 推理强度改为共享选择器，并保留自动保存。浏览器核对了首页对话和两类设置入口；任务内入口复用同一组件，但本轮未另建任务做视觉验收。
- 配置完整性与可用性分开处理：必填地址、模型、凭证未补全时，前后端均拒绝保存。保存完整配置不代表远程服务可用；daemon 使用已有的极小请求测试连接，可用性结果缓存 60 秒，配置或凭证变化即失效。卡片和模型按钮共享这份状态，绿色可用、红色不可用，检测中/待检测为中性；不会仅凭密钥存在显示绿色。
- 每个连接独立保存最大输出 tokens 和协议支持的图片、视频、语音默认值，运行时按会话引用加载，避免不同提供商的配置互相污染。
- 设置里的 CLI/API 页签仅切换配置区，浏览卡片不会改写当前模型选择。
- 新卡片保存的 API 凭证由本地 daemon 的连接存储保存。连接列表只返回凭证是否配置，会话只保存连接引用，不返回密钥；迁移时保留的旧配置仍可能包含原凭证。数据路径遵循根 `AGENTS.md` 的 Daemon data paths 约定。
- 历史无选择字段的会话，在首次打开时固定当前默认选择；不从历史显示名称猜测原模型。历史记录不足以准确还原旧会话使用的 API 连接。
- 完整的旧 API 配置会复制进连接列表；旧字段保留。尚未迁入的连接不得静默替换成 Lanz。

## 历史交接

带 executionSelection 的普通运行由 daemon 从 SQLite 读取历史，在当前用户消息前截取，使用统一角色文本重建上下文。包含历史附件/成果物引用，不重放原生工具调用或私有 thinking 事件，也不会重复本轮用户消息。

原生续接仍受模型、运行目录、连接身份与消息游标保护。跨 Agent 运行后切回 CLI 会冷启动重建。OD Next 锁定的策略续跑维持原约束，不能任意切换底层会话。

当前交接预算为 600,000 字符，超过时显式失败；这不是精确 token 预算。目标模型仍可能有更小的窗口。图片/附件只保证引用可追溯，不保证不同运行时具有相同读取能力。没有自动摘要、附件能力转换或历史查询工具。

## CLI

所有操作与 Web 共用 HTTP 接口：

```sh
od models list --json
od models list lanz --json
od models test lanz --json
od models save custom --file connection.json --json
od models remove custom --json
od models select --task TASK_ID --conversation CONVERSATION_ID --agent codex --model MODEL_ID --json
od models select --task TASK_ID --conversation CONVERSATION_ID --connection lanz --model MODEL_ID --json
```

项目授权可用 `--workspace`、`--workspace-member`；daemon 地址可用 `--daemon-url`。后续 `od run start` 不指定 agent 时使用会话保存的选择，提示词继续支持既有 `--prompt-file`。

## 回退

本轮仅增加会话 JSON 列和独立连接文件，不删除旧表、旧字段、会话或成果物。源码回退应使用本探索提交的 `git revert`，不需要逆向删除数据库列。新保存的连接文件保留，重新应用探索版后仍可读取。

浏览器首次迁移/选择前，将已有 `open-design:config` 原文备份为 `open-design:config:before-model-switch`（与原配置一样，可能含旧版 API 凭证，不应导出或粘贴到日志）。需要连默认选择一起恢复时，在对应产品窗口的开发者工具执行以下代码，再刷新；这不会删除新连接或历史会话：

```js
const previous = localStorage.getItem('open-design:config:before-model-switch');
if (previous !== null) localStorage.setItem('open-design:config', previous);
location.reload();
```

## 验证范围

新增用例覆盖：同协议多连接独立持久化与凭证脱敏、变更目标地址不复用旧密钥、会话选择跨重启保留、跨模型纠正信息传递、当前轮去重与并发边界、超长历史显式失败、两级选择器未配置默认模型时的暂存行为，以及连接 HTTP CRUD。界面修订补充了动态协议表单、保留已存密钥、不完整配置拒绝保存、连接可用性共享与检测去重、凭证变更使缓存失效、旧检测结果不覆盖新结果、Lanz 置顶和每连接生成默认值的回归。

已通过 `pnpm guard`、根 `pnpm typecheck`、改动后的 Web/daemon 定向类型检查与 daemon 构建；新增连接/历史/会话测试、卡片/选择器/迁移测试、既有初始化与 SSE 回归通过。模拟 CLI 的 HTTP 集成验证了跨提供商纠正信息进入实际 stdin，以及未切换时仍使用 Codex 原生续接。已移除退役单提供商表单的 UI 断言，保留其纯配置逻辑测试，并由独立卡片和选择器用例覆盖新入口。

真实页面已核对选择器、卡片和动态表单；真实 Codex/Lanz 完整会话与图片跨模型交接尚未验收。旧 Codex 续接集成测试的 MCP 指令断言在本轮基线同样失败；设置综合回归为 136 通过、5 失败（语言属性 2、设计系统 2、更新提示 1），这 5 项使用基线设置组件同样失败。Windows 并发构建期间还出现运行超时，不能据此宣称所有集成回归通过。

## 能力恢复与模型目录

统一选择器恢复支持 CLI 自定义模型和会话推理强度；切换模型时清除不再适用的推理与服务档位。Memory 提供统一的“跟随聊天”及“固定连接/模型”入口，固定 API 选择只存连接引用，调用时解析最新凭证；固定 CLI 仅支持已实现单次提取的 Claude、Codex、OpenCode。旧 Memory 显式配置仍保留。

API 连接支持按顺序保存模型 ID、显示名称、上下文窗口和输出上限。获取目录合并新增模型并保留用户覆盖；恢复默认目录清除自定义目录，不改会话引用。目录删除条目不删除历史会话。上下文与输出上限传入 BYOK 运行配置，但跨运行时历史交接目前仍有字符预算限制，尚未实现按 token 精确裁剪。

CLI 使用 `od models save <id> --file <json>` 管理含 `models` 的目录；`models: null` 恢复自动目录。`od models memory --file <json>` 调用 Memory 配置 PATCH（如 `{"extraction":null}` 恢复跟随）；不带文件读取当前 Memory 配置。`od models select` 支持 `--reasoning`。本轮未增加 API 推理参数映射与图片能力开关。
