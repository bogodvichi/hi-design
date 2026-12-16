# UI standards

本目录维护产品界面中已经确认、可跨业务复用的规范。社区「新建发布」弹窗是首个落地范本。

| 文档 | 内容 | 实现入口 |
| --- | --- | --- |
| [应用底色](workspace-background.md) | Web、macOS、Windows 的默认底色、加载占位和透明页面区域 | `--content-frame-ground` |
| [对话框规范](dialogs.md) | 固定区域、内容滚动、字段、卡片、图形选项状态 | `Dialog`、`DialogToolbar`、`FieldGroup`、`VisualChoiceGroup` |
| [全局滚动条规范](scrollbars.md) | 原生布局、尺寸、颜色、兼容边界、生命周期 | `NativeScrollbars` |
| [Tabs 选型与使用范围](tabs.md) | 深色主导航的五个适用场景、浅灰内容切换及开发选型顺序 | 既有主导航实现、`FilterChip`、`ViewModeSwitch` |
| [模块页头](components.md#模块页头) | 标题与操作居中、副标题换行及内容边距 | `ModulePageHeader` |
| [分类筛选规范](filters.md) | 列表分类的浅灰胶囊选中态、普通/紧凑尺寸与范围边界 | `FilterChip`、`FilterChipCount` |
| [对话输入区面板同步规则](composer-panels.md) | 首页与任务对话的同类面板样式同步、共享入口及核对要求 | `ComposerPlusMenu`、`CaretFloatingLayer`、`.mention-*` |
| [设计文件查看工具栏](viewer-toolbars.md) | 左侧视图切换、32px 操作按钮、图标、只读和窄屏规则 | `ViewModeSwitch`、文件与草图工具栏 |
| [预览浮层按钮](preview-overlay-buttons.md) | 独立控件分类、统一透明度与状态、普通按钮规则隔离、各预览入口接入 | `PreviewOverlayStyles`、`PREVIEW_OVERLAY_BUTTON_CSS`、`data-preview-overlay-button` |
| [幽灵按钮图文型](components.md#幽灵按钮) | 次要操作的左图标右文字布局、透明底无外框及 4px 圆角 | `Button variant="ghost"`、`DeveloperToolsMenu` |
| [文字按钮](components.md#文字按钮) | 文本与带下划线文本的选型、字色、悬停和键盘焦点 | `Button variant="link-text"`、`underline` |
| [Toast](components.md#toast) | 场景选型、全局位置与时长、状态色、结构、操作和动效 | `Toast`、`ToastProvider`、`notifyToast` |
| [分体主按钮规范](split-buttons.md) | 主操作与关联菜单的选型、胶囊外角、32px 下拉区、分隔线、状态与验收 | `.primary-split`、`Button`、`primary-button.css` |
| [开发控件与接入](components.md) | 公共 API、按钮触发的非弹窗面板样式、示例、代码归属、验证方式 | `@open-design/components` |

## 维护方式

- 交互和视觉规则的当前版本维护在本目录；修改规则时，同步修改公共控件和相关验证。
- 公共控件维护在 [`packages/components/src/`](../packages/components/src/)，通过包入口导出。业务页面直接消费公共 API。
- 业务资产、中文/英文文案、发布类别、请求、权限和持久化由 app 维护。共享组件接收数据和回调。
- 新增规范时，在本索引登记适用范围、实现入口和验证位置；具体业务的宽高等参数在规范中标为范本参数。
- 既有页面可以逐步接入。新增或调整同类界面时，优先使用本目录对应控件。
- 除卡片内的操作菜单外，通过按钮触发的非弹窗面板优先使用[统一面板样式](components.md#按钮触发的非弹窗面板)，以查看器「更多操作」和设计文件「＋」添加面板为参照；弹窗仍按对话框规范维护。
- 涉及分类标签栏、内容类型切换或页面导航 Tabs 时，先读 [`tabs.md`](tabs.md) 判断场景与层级，再读对应控件规格；不凭“是否切换页面”选择深色款。
- 涉及首页或任务对话输入区面板样式时，先读 [`composer-panels.md`](composer-panels.md)，同步修改并核对两处同类面板。
- 新增或调整黑色分体主按钮时，先读 [`split-buttons.md`](split-buttons.md)，复用公共组合规则并核验样式加载顺序。

## 当前落地

- [`PublishDialog`](../apps/web/src/components/PublishDialog.tsx)：对话框布局、固定分类切换、字段分组。
- [`DefaultLogoPicker`](../apps/web/src/components/DefaultLogoPicker.tsx)：将 Skill/MCP 资产和本地化标签转换为公共图形选项。
- [`AppEntry`](../apps/web/src/AppEntry.tsx)：安装一次全局覆盖式滚动条。
- 全局对话框：确认/重命名、分享、Skill/MCP 导入、项目/品牌/团队创建、资源选择、反馈、评审、自动化、更新和额度提示等均接入统一分区样式；设置和预览保留内部工作区布局。
- [`dialog-chrome.css`](../packages/components/src/dialog-chrome.css)：共享 React 对话框与原生/动画弹窗使用的同一套尺寸和分区契约；浏览器回归见 [`dialog-chrome.test.ts`](../e2e/ui/dialog-chrome.test.ts)。
- [`primary-button.css`](../packages/components/src/primary-button.css)：预览弹窗与文字／场景类插件详情弹窗共用胶囊型分体主按钮；浏览器回归见 [`primary-button-appearance.test.ts`](../e2e/ui/primary-button-appearance.test.ts)。

验证分为公共控件测试、业务组件测试和实际浏览器检查；命令见[开发控件与接入](components.md#验证)。
