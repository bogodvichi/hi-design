# 应用底色

- Web、macOS 和 Windows 使用与任务页一致的浅灰纯色 `#F7F7F7` 作为应用默认底色，统一引用 `--content-frame-ground`。
- 应用窗口、顶部标签栏、页面外围和加载占位使用同一底色。页面透明区域显示这层纯色。全局底色禁用渐变和壁纸透出，窗口失焦或开启减少透明度时也使用同一底色。
- 内容面板、弹窗和成果物预览按各自的样式绘制，局部装饰限定在所属组件或内容区域。

颜色在 [tokens.css](../apps/web/src/styles/tokens.css) 定义，网页底色在 [base.css](../apps/web/src/styles/base.css) 应用，标签栏与透明层在 [workspace-background.css](../apps/web/src/styles/workspace-background.css) 应用。样式回归检查见 [workspace-background.test.ts](../apps/web/tests/styles/workspace-background.test.ts)。
