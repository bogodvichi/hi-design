# 预览浮层按钮

## 分类与适用范围

**预览浮层按钮**是覆盖在预览画面上的退出、关闭、评论等操作按钮，作为独立控件类别维护。以下现有入口统一使用本规范：

- HTML 页面和演示文稿的标签页演示退出、评论按钮。
- 项目「成果物预览」全屏后的退出按钮；该入口目前没有独立评论按钮，后续增加同类浮层操作时必须接入本规范。
- 新标签页预览画面上的工具按钮，目前为评论按钮。
- 动态成果物标签页演示的退出按钮。

普通查看工具栏、主操作按钮、评论面板内部的发送/筛选/关闭按钮，继续遵循各自已有规范；只有覆盖在预览画面上的浮层操作归入本类别。

## 统一外观与状态

| 状态 | 背景 | 图标及继承按钮颜色的内容 |
| --- | --- | --- |
| 默认 | `#353535`，不透明度 40% | `#ffffff`，不透明度 80% |
| 鼠标悬停在按钮自身 | `#353535`，不透明度 70% | `#ffffff`，不透明度 100% |
| 按下或评论模式选中（与悬停一致） | `#353535`，不透明度 70% | `#ffffff`，不透明度 100% |

- 背景和前景分别设置透明度，整个按钮保持 `opacity: 1`，避免透明度相乘。
- 按钮无常规描边和投影，保留可见的键盘焦点提示。仅有键盘焦点时不切换为悬停颜色。
- 悬停只作用于鼠标所在的按钮，鼠标进入演示区域或工具栏空白处不影响按钮颜色。
- 按下立即呈现与悬停一致的背景和图标样式，不执行普通按钮的向下位移；评论选中时，无论鼠标是否悬停都保持背景 70%、图标 100% 的不透明度。
- 背景和前景的默认/悬停过渡使用共享实现的 200ms 渐变；按下及选中立即生效。
- 各入口可以维护尺寸、圆角、位置、间距和图标尺寸，不得另写背景、前景透明度、描边、投影及状态颜色。当前标签页演示沿用已确认的 40px 按钮基础尺寸、20px 图标、关闭在上/评论在下、右对齐及上/右 30px 间距。

## 接入要求

共享实现由 [`PreviewOverlayStyles` 和 `PREVIEW_OVERLAY_BUTTON_CSS`](../packages/components/src/preview-overlay-styles.tsx) 唯一维护，通过 `@open-design/components` 导出。新增或修改上述入口时必须复用，禁止复制一套局部颜色规则。

React 宿主在 [`AppEntry`](../apps/web/src/AppEntry.tsx) 挂载一次 `PreviewOverlayStyles`，每个按钮必须显式使用 `data-preview-overlay-button` 标记其控件类别：

```tsx
<button type="button" data-preview-overlay-button="" aria-label={exitLabel} onClick={onExit}>
  {exitIcon}
</button>
```

评论等切换按钮通过 `aria-pressed` 表达选中状态。原生独立 HTML 预览在文档样式中嵌入同一个 `PREVIEW_OVERLAY_BUTTON_CSS`，按钮使用相同标记；见[新标签页预览接入](../apps/web/src/runtime/new-tab-comments-wrapper.ts)。

全局普通按钮的两个样式入口 [`primitives.css`](../apps/web/src/styles/primitives.css) 和 [`components/styles.css`](../packages/components/src/styles.css) 使用 `:not(:where([data-preview-overlay-button]))` 显式排除此类别，涵盖默认、悬停、按下、焦点、选中和禁用规则。排除条件不增加普通按钮选择器的优先级。

## 验证

使用[浏览器样式集成测试](../e2e/ui/preview-overlay-button-appearance.test.ts)验证默认、真实鼠标悬停/按下、选中和键盘焦点，并覆盖全局样式先加载、后加载两种情况。测试同时确认普通按钮规则不再匹配预览浮层按钮，以及普通按钮自身行为保持一致。
