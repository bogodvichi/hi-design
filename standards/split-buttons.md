# 分体主按钮规范

适用于黑色主操作及其关联操作菜单组成的分体按钮，例如预览弹窗中的「复用」及更多复用方式。颜色、字体、图标及交互状态继承[主操作按钮规范](components.md#主操作按钮)，本文件维护分体结构与选型规则。

## SPLIT-01 · 适用场景

- 同一对象有一个明确的默认主操作，同时提供其他关联操作时，使用分体主按钮。主按钮直接执行默认操作，下拉按钮仅展开或收起关联操作菜单。
- 没有其他可选操作时，使用普通主按钮。
- 两个无关操作不应拼成分体按钮；导航、筛选、开关不采用本规范。
- 菜单内容、业务动作、加载状态及权限判断由调用方管理。菜单面板遵循[按钮触发的非弹窗面板规范](components.md#按钮触发的非弹窗面板)。

## SPLIT-02 · 结构

一个 `.primary-split` 容器内必须包含两个相邻的主按钮：左侧为带文字的默认操作，右侧为仅含向下箭头的菜单触发器。主操作必须是容器的第一个子元素；菜单面板可以置于两个按钮之后或通过门户渲染。

两个区域必须视觉连接为一个胶囊，不能各自形成独立胶囊，不能在中间留出间距。

![胶囊型分体主按钮](assets/split-buttons/pill.png)

图中「复用」是示例业务文案，展示的是插件详情入口的 36px 高度。文案和当前入口高度不作为所有页面的固定模板。

## SPLIT-03 · 几何与尺寸

| 项目 | 统一要求 |
| --- | --- |
| 外侧圆角 | 必须使用 `--radius-pill`，形成完整胶囊；不再按入口设置小圆角 |
| 拼接处圆角 | 主按钮右上、右下及下拉按钮左上、左下均为 `0` |
| 下拉区宽度 | 固定为 `32px`，包含边框，不随图标或文字内容收缩 |
| 内部分隔线 | `1px`，颜色为 `rgba(255, 255, 255, 0.32)` |
| 两段间距 | `0`；边界重合 `1px`，避免双重边框 |
| 主按钮宽度 | 随文案自适应，左右内边距沿用公共主按钮的 `16px` |
| 下拉按钮内边距 | `0`，箭头水平、垂直居中 |
| 箭头尺寸 | 沿用公共主按钮的 `16px` |
| 高度 | 两段必须相同，随所在场景管理；公共默认 `36px`，预览工具栏现有 `34px`、插件详情现有 `36px` |

高度的场景差异不改变外侧胶囊、内侧直角、分隔线和下拉区宽度。业务样式不得用局部圆角或内边距重新覆盖上述组合结构。

## SPLIT-04 · 状态与语义

- 默认、悬停、按下、键盘聚焦和禁用状态必须沿用公共主按钮规则，不单独定义另一套颜色、字体、阴影或动效。
- 默认、悬停和按下时均保留内部分隔线；禁用时沿用公共透明边框。
- 两段各自响应原生按钮交互。下拉触发器必须具备可读的 `aria-label`、`aria-haspopup="menu"`，以及与菜单开关同步的 `aria-expanded`。
- 当前两个落地入口在执行中统一禁用两段，避免重复执行或继续切换操作；加载文案与状态由业务管理。

## SPLIT-05 · 开发接入

优先组合使用 `@open-design/components` 的 `Button`，通过容器类接入分体规则。当前没有独立的 `SplitButton` 导出，不新增或假设 `variant="split"`。

以下示例对应「直接复用，同时提供其他复用方式」的任务。`busy`、`menuOpen`、`onReuse` 和 `onToggleMenu` 是调用方提供的业务状态与回调；实际菜单内容、定位与开关逻辑参照下方两个落地入口。

```tsx
import { Button } from '@open-design/components';

<div className="primary-split">
  <Button variant="primary" disabled={busy} onClick={onReuse}>
    {busy ? '处理中…' : '复用'}
  </Button>
  <Button
    variant="primary"
    size="icon"
    disabled={busy}
    aria-label="更多复用方式"
    aria-haspopup="menu"
    aria-expanded={menuOpen}
    onClick={onToggleMenu}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  </Button>
</div>
```

保留原生按钮结构时，两段都添加 `.primary`，下拉按钮额外添加 `.primary-icon`。使用 `Button size="icon"` 时由公共组件提供对应图标按钮类，无需再写一套样式。

公共规则由 [primary-button.css](../packages/components/src/primary-button.css) 维护。以下入口仅保留业务行为、场景高度和菜单定位：

| 入口 | 实现 | 当前高度 |
| --- | --- | --- |
| 预览弹窗及其复用操作 | [PreviewModal.tsx](../apps/web/src/components/PreviewModal.tsx) | `34px` |
| 文字／场景类插件详情弹窗 | [PluginScenarioDetail.tsx](../apps/web/src/components/plugin-details/PluginScenarioDetail.tsx) | `36px` |

## SPLIT-06 · 验收

新增或修改分体主按钮时，必须检查两个区域的连接形态、外侧胶囊、内侧直角、32px 下拉区和分隔线，并核对主操作与菜单开关是否各自执行正确动作。

样式验收至少覆盖浅色／深色主题、公共样式先加载／后加载，以及默认、悬停、按下、聚焦、禁用状态。不能只验证普通单按钮，或只验证某一种样式加载顺序。

现有浏览器回归见 [primary-button-appearance.test.ts](../e2e/ui/primary-button-appearance.test.ts)。从仓库根目录执行：

```sh
pnpm --filter @open-design/e2e exec playwright test -c playwright.config.ts ui/primary-button-appearance.test.ts --workers=1
```

设计确认、源码基线与验证边界见[来源及核验记录](sources/split-buttons-2026-11-23.md)。
