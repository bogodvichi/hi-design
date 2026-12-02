# 项目资料库

资料库隶属于项目（workspace），与全局素材库、会话成果文件树分开管理。Web 与 `od project-library` 调用相同业务接口；会话继续使用现有 `/api/projects/:id` 兼容协议。

## 本期规则

- 单次上传不限制文件数量，文件内容合计最多 100 MiB（100 × 1024 × 1024 字节），不设置项目容量配额。整批超限时不写入任何资料。
- 支持文件、外部 HTTP/HTTPS 链接、Markdown 文档和多级文件夹；同一父目录下名称不区分大小写且不可重复。
- 从项目内的设计任务添加文件时，资料库保存源文件引用。预览、下载和带入会话读取源文件最新的项目同步版本。源文件内容更新后，列表沿用成果预览的绿色标签，显示 `已更新：2026/12/01 15:34:30`（北京时间）。仅重命名或移动源文件时，引用继续指向该文件。
- 列表及重命名输入框隐藏文件扩展名，实际存储、预览、下载和带入会话仍保留原后缀。重命名自动保留原文件格式；文件夹、外部链接和无扩展名文件使用完整名称。
- 批量操作允许部分成功，逐项返回结果；成功项保留，失败项可修改后重试。客户端创建 ID 可重试，不能覆盖其他资料。
- 普通成员可以移动其他成员创建的资料；重命名、删除限创建者、项目 owner/admin。删除文件夹时校验所有后代的删除权限，永久删除整个树，不提供回收站或恢复接口。
- guest 仅预览，不能写入、下载或引用；服务端独立校验身份、成员关系、项目状态与每项权限，不依赖客户端传入的角色。
- 项目创建事务自动创建根目录的置顶 `修改记录.md`，包含“时间、人员、具体事项”表格和“创建项目”初始记录。置顶文档不可移动、重命名或删除。
- 项目会话每轮回复成功结束后提供“生成修改记录”快捷操作，打开填写弹窗。单次最多 2000 字符，输入框显示计数，服务端独立校验。可手动填写，或点击“AI 自动生成”读取当前会话记录及其中最近的文本成果物，生成可编辑草稿；点击保存后才写入资料库。正在生成时禁止重复生成与保存，失败保留原文，关闭弹窗取消请求。guest、个人会话和只读访问不提供该操作。
- 保存时由服务端填写当前操作人和北京时间，按 `2026-11-23 20:05:30` 格式原子追加到置顶的 `修改记录.md`，保留历史；旧 UTC 记录在预览、下载和引用时也转换为北京时间。正在运行、失败或取消的回复不提供入口，空白记录不可保存。保存失败时保留输入供重试，成功后提示已同步到资料库。

## 存储与检索

复用 HDW `resources` 表，以 `kind=workspace_library` 区分资料元数据，保存父级、名称、创建者、更新时间、文件类型、字节数和检索文本。文件原始字节复用现有 blob store、`blobs` 与 `workspace_blob_refs`，不新增数据库表或迁移。通用资源接口不能读取或创建此专属类型。

名称、正文和链接参与关键词检索。Markdown、纯文本、CSV、JSON、HTML 直接索引；PDF 提取文本层；DOCX、PPTX、XLSX 提取文档 XML 文本。图片、压缩包、旧版二进制 Office、扫描 PDF 的图片文字不做 OCR。解析失败不回滚上传，返回 `indexStatus=failed`；不支持的格式为 `unsupported`。解析不持有项目数据库锁；同目录重名和树变更在事务锁内校验。

## HTTP 协议

共享 DTO 定义于 `packages/contracts/src/api/workspace-library.ts`。HDW 路径由现有 `/api/hdw` 代理透传，统一经过现有登录会话鉴权。

| HDW 业务路径 | 行为 |
| --- | --- |
| `GET /api/workspaces/:workspaceId/library?q=` | 获取资料及权限、关键词匹配标记 |
| `POST /api/workspaces/:workspaceId/library/batch` | 创建、重命名、移动、删除；上传使用 multipart `operations` 与对应文件字段 |
| `POST /api/workspaces/:workspaceId/library/revisions` | 接收 `{content}`，服务端校验写权限并原子追加修改记录，返回 `{item}` |
| `GET /api/workspaces/:workspaceId/library/:itemId/content` | 原始内容预览；`download=1` 额外校验下载权限 |
| `GET /api/workspaces/:workspaceId/library/:itemId/preview` | Office 等资料的提取文本预览 |
| `GET /api/workspaces/:workspaceId/library/:itemId/reference` | 成员专属，返回原始字节及资料元数据供会话复制 |
| `POST /api/projects/:id/library-references`（daemon） | 校验目标会话项目写入权限和同 workspace 来源，复制文件并记录来源 |
| `POST /api/projects/:id/library-revision-draft`（daemon） | 接收 `{workspaceId,conversationId}`，校验来源权限并生成 `{content}` 草稿，不保存记录或发送会话消息 |

批量响应为 `{results:[{id,ok,error?}],items:[...]}`。项目或身份整体不可用、整批超限返回 HTTP 错误；单项重名、无权限、缺失、移动成环等返回该项错误，其他项继续执行。

CLI `od project-library capture <任务文件路径>... --project <taskId> --workspace <id> [--parent <folderId>] --json` 通过批量接口创建设计文件引用。源文件必须已同步到对应项目。

CLI `od project-library revision <content> --workspace <id> --json` 调用相同的修改记录接口；长文本支持 `--prompt-file <path|->`。记录中的换行、表格分隔符与 HTML 字符按正文转义，不允许用户提交时间或人员覆盖服务端身份。旧项目缺少置顶文档时，首次提交创建该文档，不伪造“创建项目”的历史记录。

AI 草稿通过当前登录账号的 Lanz 默认文本模型生成，不启动设计 Agent 或修改成果文件。上下文限当前会话最近 20 条用户/助手消息（合计最多 24000 字符），以及该会话记录的最多 3 个可读文本成果物（每个最多 8000 字符）；不可读文件跳过。模型调用前和结果返回前复核项目权限，60 秒超时，返回草稿最多 2000 字符。CLI 使用 `od project-library revision --generate --workspace <id> --project <taskId> --conversation <conversationId> --member <memberId> --json`，返回草稿供检查，再调用 `revision` 保存。

## 带入会话

用户只需选择一次已有设计任务，系统自动使用该任务会话列表的首个会话，无会话时自动创建；也支持新建会话并带入资料，不再提供第二级会话选择。daemon 重新读取来源原始字节、核对摘要，并在文件写入前复核目标权限。复制文件直接保存到目标会话文件根目录，保留原文件名，不带入资料库目录或哈希目录；同名时添加数字序号，避免覆盖已有文件。重复引用未修改的副本时复用原副本。`ProjectMetadata.libraryReferences` 保存来源项目、资料 ID、摘要和实际文件名/路径。来源后续移动或删除不影响已经复制的文件。

Web 按账号及具体会话暂存附件，跳转后在输入框上方显示文件附件，右侧自动打开本次带入的首个文件，等待用户发送；已有明确文件附件时不重复推断“设计文件”上下文；重复重试按文件路径去重。用户消息仅保存用户原文，模型所需的附件内容和工作区说明不写入可见正文。主动移除当前文件后，后续轮次继续排除该文件；只有手动重新激活文件标签或通过“＋”添加，才恢复引用。CLI `reference` 返回目标项目/会话 ID、来源记录及逐项结果，不自动发送消息。

## 验证边界

后端测试使用事务数据库替身和真实 multipart/文档解析器，不写共享开发数据库；覆盖项目隔离、guest 权限、创建者与管理员规则、部分成功、总大小边界、树结构及永久删除。daemon 测试覆盖目标权限复核、摘要核对、来源追踪与 CLI 上传。前端测试覆盖原始上传、失败项重试、会话与账号隔离以及既有资料库交互。
