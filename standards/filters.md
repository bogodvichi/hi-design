# 分类筛选

开发前先读 [Tabs 选型与使用范围](tabs.md)，确定当前属于主导航、内容类型切换、列表筛选还是视图切换。本文件只维护列表筛选控件的规格。

适用于缩小同一列表结果范围的分类、类型、来源和范围选择，例如 `@` 面板、Skill/MCP 来源、设计文件类型与记忆类型。页面内部「页面 / 草图」等内容分类和局部切换同样保持浅灰；已有实现按 `tabs.md` 沿用，不因其切换了内容区而改成深色主导航。

公共控件为 `@open-design/components` 的 `FilterChip`、`FilterChipCount`。所有筛选使用同一种浅灰胶囊选中态，不再为不同业务定义深色、描边、矩形或下划线选中样式。

## 尺寸与状态

| 参数 | 普通列表 | 紧凑面板 `size="compact"` |
| --- | --- | --- |
| 高度 | `32px` | `26px` |
| 字号 / 字重 / 行高 | `13px / 500 / 18px` | `12px / 500 / 18px` |
| 横向内边距 | `12px` | `9px` |
| 图标、文字和计数之间 | `6px` | `5px` |
| 圆角 | 完整胶囊 `--radius-pill` | 相同 |

- 默认透明背景、透明边框、次级文字；选中使用 `--bg-subtle` 背景与 `--text-strong` 文字。
- 悬浮和按下不添加描边、阴影或位移；选中后的悬浮保留选中背景。
- 键盘聚焦显示独立轮廓；原生 `disabled` 保留禁用行为。
- 计数统一使用 `FilterChipCount`，字号 `12px`，不增加独立徽标背景；`0` 是有效计数。
- 相邻筛选之间间距为 `4px`。组容器只负责排列、滚动、分隔线与业务位置，不再承载整组分段背景。
- 浮层内部保持单行滚动；普通页面可换行。长分类不压缩标签；是否折叠到“更多”由所属页面维护，测量副本须使用同一公共控件。

## Skill / MCP 来源面板的上下留白

适用于输入区 `+` 菜单中的 Skill / MCP 来源分类面板（上方有搜索框、标签栏下方有横线），首页与对话页共用同一布局。

- 标签按钮上边缘到搜索框下边缘：`8px`，沿用搜索框下外边距 `4px` 加标签栏上内边距 `4px`。
- 标签按钮下边缘到下方横线上边缘：`8px`，由标签栏下内边距提供。
- 横线厚度：`1px`；横线下方间距不计入上述 `8px`。
- 这些留白属于面板容器，不加入 `FilterChip` 本身，也不推广到所有页面主导航或其他内容标签栏。

实现入口：[`plus-menu.css`](../apps/web/src/styles/home/plus-menu.css) 的 `.plus-menu__search` / `.plus-menu__skill-tabs`。

首页与任务对话的同类面板样式必须同步修改，遵循[对话输入区面板同步规则](composer-panels.md)。

## 选中与交互

调用方保留筛选状态、搜索、计数计算、请求、埋点、焦点保护及事件处理。使用标签语义的既有筛选传 `role="tab"` / `aria-selected`；普通筛选按钮传 `aria-pressed`。`selected` 可用于“更多”等入口表示其中包含当前分类，不替代调用方的可访问语义。

```tsx
import { FilterChip, FilterChipCount } from '@open-design/components';

<FilterChip aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
  全部 <FilterChipCount>{count}</FilterChipCount>
</FilterChip>
```

## 范围边界

以下控件保持自己的规范，不接入分类筛选样式：

- 页面主导航：深色款的场景与层级严格按 [`tabs.md`](tabs.md) 选择，不使用 `FilterChip` 替换主导航行为。
- 视图切换：预览/代码、网格/看板、分享方式和“随处使用”的接入说明页签。
- 表单选项：自动化周期、媒体生成模式、协议和其他改变表单内容的选择。
- 提交资源的操作按钮、推荐内容卡片与下拉菜单项。

使用场景的覆盖核对必须确认实际入口及显示条件。保留源码、隐藏入口与当前可见页面应分别记录，不能把组件接入数量当成当前平台的可见场景数量。

实现：[`filter-chip.tsx`](../packages/components/src/filter-chip.tsx)、[`filter-chip.module.css`](../packages/components/src/filter-chip.module.css)。
