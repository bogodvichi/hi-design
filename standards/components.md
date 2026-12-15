# 开发控件与接入

本次沉淀的公共控件统一从 `@open-design/components` 导入。实现仅依赖 React 和浏览器能力；业务资产、文案、权限、数据请求和发布逻辑保留在 app。

| 控件 | 用途 | 源码 |
| --- | --- | --- |
| `Dialog layout="scrollable"` | 固定头部、工具区、操作区，主体独立滚动 | [dialog.tsx](../packages/components/src/dialog.tsx) |
| `ConfigurationCard` | 配置卡片：以 CLI 配置为基准的浅灰底、无描边容器 | [configuration-card.tsx](../packages/components/src/configuration-card.tsx) |
| `DialogToolbar` | 类型切换等固定控件，底部保留 `4px` 安全间距 | [dialog.tsx](../packages/components/src/dialog.tsx) |
| `DialogBody` | 内容滚动区，支持 `ref` 读取或重置滚动位置 | [dialog.tsx](../packages/components/src/dialog.tsx) |
| `TreeView` | 受控单选树、层级展开与方向键导航，支持业务操作和行内编辑插槽 | [tree-view.tsx](../packages/components/src/tree-view.tsx) |
| `FieldGroup` | 常规左对齐标签、原生字段分组与禁用语义 | [field-group.tsx](../packages/components/src/field-group.tsx) |
| `VisualChoiceGroup` | 带统一外框状态的受控图形选项组 | [visual-choice-group.tsx](../packages/components/src/visual-choice-group.tsx) |
| `NativeScrollbars` / `installNativeScrollbars` | 原生滚动条样式的挂载与清理 | [overlay-scrollbars.tsx](../packages/components/src/overlay-scrollbars.tsx) |
| `PreviewOverlayStyles` / `PREVIEW_OVERLAY_BUTTON_CSS` | [预览浮层按钮](preview-overlay-buttons.md)的独立分类与统一外观；按钮使用 `data-preview-overlay-button` 标记 | [preview-overlay-styles.tsx](../packages/components/src/preview-overlay-styles.tsx) |
| `FilterChip` / `FilterChipCount` | 列表分类筛选与计数，保留调用方状态和事件 | [filter-chip.tsx](../packages/components/src/filter-chip.tsx) |

## 配置卡片

设置页的配置区块使用 `ConfigurationCard`，视觉基准来自 CLI 配置卡片：`--bg-panel` 浅灰底、14px 圆角、无描边和投影，默认内边距 16px。卡片只承担分组容器职责，不附带悬浮、选中或点击样式；区块的标题、输入控件、相关操作和操作反馈放在同一张卡片中。

```tsx
import { Button, ConfigurationCard } from '@open-design/components';

<ConfigurationCard as="section" aria-labelledby="notification-title">
  <h4 id="notification-title">桌面通知</h4>
  {/* 通知开关、测试按钮和测试结果 */}
  <Button>发送测试通知</Button>
</ConfigurationCard>
```

业务组件通过 CSS Module 维护内部布局；CLI 列表保留自身分区内边距。独立设置区块可使用 `as="section"`，需要外部定位时直接传入 `ref`。

设置页的开关型配置卡片通过 `SettingsConfiguration.module.css` 统一内部样式：标题字重 600、标题与说明间距 4px，开关选中态使用 `--brand`，与记忆配置保持一致。

## 主操作按钮

新增或修改黑色主操作按钮时，默认使用 `@open-design/components` 的 `<Button variant="primary">`，包括新建任务、分享、提交、保存、使用插件等入口。除本节明确列出的场景例外外，局部外观差异仅限高度与圆角；字体、文字与图标颜色、图标尺寸、内边距、间距及默认、悬停、按下、聚焦、禁用状态全部遵循公共样式。

`<Button variant="primary">` 和原生 `.primary` 控件共用 `packages/components/src/primary-button.css`。需要保留现有原生控件结构时，也接入同一公共样式；CSS Modules 按钮通过 `composes: primary from global` 接入。业务页面通过复用公共规则实现外观，不另写一套黑色主按钮样式。

- 默认背景与边框为 `--text-strong`，文字及图标为 `--bg`；悬停背景与边框为 `#353535`，按下为 `--text`，并下移 1px。
- 字号 14px、字重 500、行高 1；文字按钮左右内边距 16px、上下 0，图标与文字间距 8px，图标 16px。纯图标按钮使用 `size="icon"`，原生纯图标入口使用 `.primary-icon`，内边距为 0。
- 不增加局部阴影、滤镜、透明度、上浮、缩放或装饰动画。颜色与阴影过渡 50ms，位移过渡 100ms，缓动使用公共 Token。
- 禁用时背景为 `--bg-subtle`、文字及图标为 `--text-faint`、边框透明，不触发悬停与按下效果。键盘焦点使用产品统一中性描边。
- 业务可保留高度、最小/最大高度和圆角；宽度、外边距与 flex/grid 占位继续由页面布局管理。默认高度为 36px、圆角为胶囊。

公共主按钮的默认高度和圆角只保留元素选择器优先级，类名放入 `:where(...)`，确保懒加载公共样式时仍由业务的局部尺寸规则决定几何形状；不通过加载先后覆盖圆形等特殊尺寸。

公共规则中的 `!important` 仅用于保护上述主操作外观，确保已有高优先级业务选择器不会继续分叉颜色、文字或交互状态。高度与圆角没有保护声明，可由局部样式设置。普通、次要、危险色专用按钮及选中态导航不因颜色相似而自动接入；已使用 `primary` 的控件遵守同一外观合同。

场景例外：[设计文件查看工具栏](viewer-toolbars.md#操作按钮)的分享按钮左右内边距各为 12px，由 `FileViewerToolbar.module.css` 的分享按钮类覆盖；其余外观与交互状态仍使用公共规则。此例外不改变其他主按钮的默认内边距。

黑色主操作与关联菜单组合时，必须遵循[分体主按钮规范](split-buttons.md)。该规范统一组合结构、胶囊外角、32px 下拉区及内部分隔线，是圆角、宽度、内边距与内侧边框的明确例外；其余外观与交互状态继续遵循本节规则。不得按业务入口另设小圆角分体样式。

## 文字按钮

本节适用于 `@open-design/components` 的 `Button variant="link-text"`。两种文字按钮在可用状态下均使用 `#1A74FF`，字号和字重继承所在文本区域。

| 类型 | 写法 | 适用场景 | 默认 | 鼠标悬停 |
| --- | --- | --- | --- | --- |
| 文本 | `<Button variant="link-text">` | 独立操作或可点击的字段值。示例包括成果预览的任务名、原始文件名，以及 Toast 的「查看」「更多／收起」「打开文件」。 | 无下划线 | 无下划线 |
| 带下划线文本 | `<Button variant="link-text" underline>` | 嵌在正文或说明句子里的可点击文字。例如会话反馈说明中的「海客」。 | 无下划线 | 显示下划线，鼠标移开后消失 |

使用 `Tab` 把焦点移到文字按钮时，两种样式都显示同一套中性描边。焦点移开后，描边消失。键盘焦点本身不会触发下划线。

实现见 [Button](../packages/components/src/button.tsx) 和 [文字按钮 CSS](../packages/components/src/button.module.css)。

## 删除操作入口

工具栏（含批量操作栏）、列表行和菜单中的「删除」沿用同组普通操作的中性文字、图标颜色和交互状态。需要确认时，在确认文案中写明删除对象和影响，样式遵循[对话框规范](dialogs.md)。

## 可滚动对话框

```tsx
import { useRef, useState } from 'react';
import {
  Button, Dialog, DialogBody, DialogFooter, DialogHeader,
  DialogTitle, DialogToolbar, FieldGroup, Input,
} from '@open-design/components';

export function ExampleDialog({ onClose }: { onClose: () => void }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  return (
    <Dialog layout="scrollable" ariaLabelledBy="example-title"
      closeOnEscape onClose={onClose}>
      <DialogHeader>
        <DialogTitle id="example-title">编辑内容</DialogTitle>
      </DialogHeader>
      <DialogToolbar>
        <Button onClick={() => { bodyRef.current?.scrollTo({ top: 0 }); }}>
          返回内容顶部
        </Button>
      </DialogToolbar>
      <DialogBody ref={bodyRef}>
        <FieldGroup label="名称">
          <Input aria-label="名称" value={name}
            onChange={event => setName(event.target.value)} />
        </FieldGroup>
      </DialogBody>
      <DialogFooter><Button onClick={onClose}>完成</Button></DialogFooter>
    </Dialog>
  );
}
```

`DialogProps.layout` 默认为 `scrollable`；`default` / `sectioned` 标识保留兼容，通用分区尺寸统一遵循当前规范。`DialogToolbar` 接收常规 `div` 属性，`DialogBody` 支持 `HTMLDivElement` ref。复杂预览可用 `appearance="workspace"` 保留内容区布局。

通过 `className` 设置业务面板尺寸和内容样式。需要自定义完整外观时，传入 `includeChromeClassName={false}`、`className` 和 `backdropClassName`；`scrollable` 的结构布局仍然生效。四个区域保持为 Dialog 的直接子元素。

既有动画面板或原生表单可以保留宿主元素，并接入相同的 CSS 属性契约。组件包的 Dialog 入口自动带入 [`dialog-chrome.css`](../packages/components/src/dialog-chrome.css)：

```tsx
<section data-dialog-surface="standard" role="dialog" aria-modal="true"
  aria-labelledby="edit-title">
  <header data-dialog-part="header">
    <h2 id="edit-title" data-dialog-part="title">编辑内容</h2>
    <button data-dialog-part="close" aria-label="关闭" onClick={onClose}>×</button>
  </header>
  <form data-dialog-part="form" onSubmit={onSubmit}>
    <div data-dialog-part="body">
      <label data-dialog-field><span>名称</span><input name="name" /></label>
    </div>
    <footer data-dialog-part="footer"><button type="submit">保存</button></footer>
  </form>
</section>
```

`data-dialog-surface` 支持普通面板 `standard`、复杂工作区 `workspace` 和原生全屏容器 `fullscreen`。分区值为 `header`、`toolbar`、`body`、`footer`、`form`；细部值为 `title`、`description`、`close`、`label`、`actions`。`data-dialog-field` 仅标记普通纵向字段，不能用于复选框行、资源列表项或工具按钮。`data-dialog-control` 可标记字段内部较深的文本控件。`data-dialog-backdrop` 统一遮罩容器的 `24px` 安全内边距，保留业务层叠顺序；遮罩不绑定关闭事件，独立门户和动画弹窗也必须遵循。

`DialogToolbar role="tablist"` 自动采用分段类型切换样式；原生同类类型栏标记 `data-dialog-tabs`，直接选项使用 `role="tab"` / `aria-selected`。资源卡片中的筛选、编辑器工具和侧边栏导航保留各自控件样式。

`FieldGroup` 必填 `label`，其余接收原生 `fieldset` 属性（包括 `disabled`、`className` 和 `style`）。普通单一输入也可以继续使用原生 `label`。

## 图形选项组

```tsx
import { useState } from 'react';
import { VisualChoiceGroup, type VisualChoiceOption } from '@open-design/components';

type Shape = 'circle' | 'square';
const options: VisualChoiceOption<Shape>[] = [
  { value: 'circle', label: '圆形', visual: <span aria-hidden>●</span> },
  { value: 'square', label: '方形', visual: <span aria-hidden>■</span> },
];

export function ShapeField() {
  const [value, setValue] = useState<Shape>('circle');
  return <VisualChoiceGroup label="图形" value={value}
    onChange={setValue} options={options} />;
}
```

`VisualChoiceGroupProps<Value>`：

| 属性 | 约定 |
| --- | --- |
| `label` | 字段标题，ReactNode |
| `options` | `{ value, label, visual, disabled? }` 数组；value 为稳定且唯一的字符串 |
| `value` / `onChange` | 受控当前值及变更回调 |
| `disabled` | 禁用整个原生字段组，默认 false |
| `size` / `radius` | 原图尺寸与圆角，默认 `34` / `8` px；传入视觉资产应与之匹配 |
| `className` | 字段组的业务样式扩展 |

外框、间距与状态遵循[对话框规范](dialogs.md#图形选项)，共享控件不承担 Logo key、语言判断或资产渲染。现有 `DefaultLogoPicker` 是业务适配器示例。

## 原生滚动条

```tsx
import { NativeScrollbars } from '@open-design/components';

export function Application() {
  return <><NativeScrollbars /><main>{/* 业务界面 */}</main></>;
}
```

组件在 effect 中为 document.body 安装低优先级 CSS，SSR 阶段不访问 DOM。
不扫描后代、不安装观察器、不读取布局、不创建轨道浮层，也不改变原始容器的滚动状态。

需要手动控制生命周期时：

```ts
import { installNativeScrollbars } from '@open-design/components';

const dispose = installNativeScrollbars(document.body);
// 在该界面退出或根节点卸载时：
dispose();
```

React 与手动安装方式择一使用，同一文档保持一个实例。尺寸、布局取舍和降级约定见[全局滚动条规范](scrollbars.md)。

沙箱预览使用 `buildNativeScrollbarsScript()` 生成自包含样式安装脚本；非 React 服务端继续从 `@open-design/components/overlay-scrollbars-runtime` 导入。该兼容入口不依赖 React，也不改写设计源文件。预览自身的隐藏策略和自定义样式优先。

旧的 `OverlayScrollbars`、`installOverlayScrollbars`、`buildOverlayScrollbarsScript` 暂保留为兼容别名，实际安装同一原生方案。

## 模块页头

项目的任务、资料库、成果预览、成员和分组页面，以及社区、模板、个人所有、分享给我的使用共享的 [ModulePageHeader](../apps/web/src/components/ModulePageHeader.tsx)。

- 标题行最小高度为 36px。主标题、标题旁的图标和右侧操作按同一行居中。副标题放在下一行，间距为 8px。
- 标题单行省略，保留操作空间。窄屏上操作可以换行，完整标题通过标题提示查看。
- 首页框架统一提供顶部 24px 和默认左右 35px 的内容边距。子页的面包屑位于标题行上方。原生滚动条预留宽度计入右侧边距。

## Tabs 与分类控件选型

开发前先读 [Tabs 选型与使用范围](tabs.md)：先区分主导航、内容分类/局部切换、列表筛选和展示方式。深色主导航同时受场景白名单与导航层级约束；是否改变路由或更换内容区，不是单独的选型依据。场景清单与例外只在 `tabs.md` 维护。

当前深色导航沿用应用内既有实现，没有独立的公共 `Tabs` / `DarkTabs` / `NavigationTabs` API。列表筛选调用下面的 `FilterChip`，设计文件视图切换调用 `ViewModeSwitch`；实际导出以 [`index.ts`](../packages/components/src/index.ts) 为准。

## 按钮触发的非弹窗面板

除卡片内的操作菜单外，所有通过按钮触发的非弹窗面板，优先采用本节的统一样式。适用场景包括更多操作、新建 / 添加、筛选、排序、工具菜单和资源选择等。此规则适用于各页面与入口，不限于设计文件工作区；新增或调整同类面板时按本节接入，既有页面逐步统一。

卡片内的操作菜单继续遵循卡片自身规范；弹窗遵循[对话框规范](dialogs.md)。按面板实际交互形态判断，不仅凭组件名称或 ARIA role 判断是否属于弹窗。

查看器「更多操作」菜单与设计文件「＋」添加面板是已落地的参照，以 [`action-menu.module.css`](../packages/components/src/action-menu.module.css) 为样式基准：

- 背景使用实色 `--bg-panel`，不叠加半透明背景、背景模糊或独立入场动画；边框为 `1px solid var(--border)`，圆角为 `--radius`，阴影为 `--shadow-md`。
- 面板内边距为 `4px`；菜单项内边距为 `0 10px`、最小高度为 `34px`，沿用全局按钮高度。文字为 `13px / 400 / 20px`，图标为 `15px`，图文间距为 `10px`，图标统一使用 `--text-muted`。
- 悬浮、当前项和展开项使用 `--bg-subtle`；键盘焦点为 `2px solid var(--text-soft)` 内描边，偏移为 `-2px`；禁用透明度为 `.45`。
- 点击面板及其子面板之外的区域即关闭面板，按 `Escape` 也可关闭。面板内部的搜索、分类切换和滚动不关闭面板；触发按钮沿用自身的展开 / 收起逻辑。外部关闭监听不能被内容区的事件冒泡拦截；点击外部预览 iframe 等嵌入内容也应关闭。
- 面板宽度、定位、搜索、分类、分组和滚动范围由业务场景维护；设计文件分类继续使用紧凑款 `FilterChip`，不覆盖其公共样式。
- 页签栏「＋」添加面板的搜索框与对话「添加 → 选择 Skill」复用 [plus-menu.css](../apps/web/src/styles/home/plus-menu.css) 的 `.plus-menu__search`：高度 `30px`、横向内边距 `8px`、图文间距 `6px`、搜索图标 `14px`，背景为 `--bg`、边框为 `1px solid var(--border)`、圆角为 `--radius`；搜索框下方保留 `4px` 间距。该共享样式同时供首页与任务对话消费。
- 页签栏「＋」添加面板在任务无可展示文件时，不显示搜索框和「没有匹配的文件」提示，焦点落到首个新建操作；任务有文件但搜索 / 分类筛选无结果时，保留搜索框与无匹配提示。

优先复用公共控件或共享样式；不因页面、入口或业务类型不同，另起一套背景、边框、阴影和菜单项状态。已有专用内容控件保留自身规格，不将菜单项尺寸直接套用到输入框、分类标签或其他表单控件。首页与任务对话中的同类面板同时遵循[对话输入区面板同步规则](composer-panels.md)。

## 分类筛选

`FilterChip` 接收原生按钮属性，以及 `size="default" | "compact"`。通过 `aria-selected`、`aria-pressed` 或 `selected` 表达选中状态。计数作为 `FilterChipCount` 子元素传入；控件不筛选业务数据，也不接管键盘或指针事件。尺寸、选中样式和与导航/视图切换的边界见[分类筛选规范](filters.md)。

## 视图切换

`ViewModeSwitch` 从 `@open-design/components` 导入，接收 `label`、`value`、`onChange` 和 `options`。
每项为 `{ value, label, icon, disabled?, title? }`，图标由业务传入 ReactNode。
默认在宽度不大于 720px 的容器中隐藏文字标签；设置 `collapseLabels={false}` 可始终保留文字。
控件使用受控选择、单一 Tab 停靠点和跳过禁用项的左右方向键/Home/End 导航。
布局、尺寸及接入入口见[设计文件查看工具栏](viewer-toolbars.md)。

## 验证

```sh
pnpm --filter @open-design/components test
pnpm --filter @open-design/components build
pnpm --filter @open-design/web test tests/components/PublishDialog.skill-category.test.tsx tests/components/SquareView.mcp-publication.test.tsx
pnpm --filter @open-design/e2e exec playwright test -c playwright.config.ts community-skill-publish.test.ts --grep "publish categories" --workers=1
pnpm guard
pnpm typecheck
```

公共交互与清理逻辑由 `packages/components/tests/` 覆盖；业务提交与禁用行为由 web 组件测试覆盖；固定区域、真实滚动、热区、颜色和外框几何由上述浏览器用例验证。
