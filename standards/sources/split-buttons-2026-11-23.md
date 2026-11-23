# 分体主按钮规则来源与核验记录 · 2026-11-23

对应规范：[分体主按钮规范](../split-buttons.md)。本记录区分用户确认、源码实现和渲染证据，规范正文为规则的唯一维护位置。

## 范围与版本

- 适用产品：HiDesign Web 与复用同一 Web 界面的桌面端。范围限黑色主操作及关联菜单组成的两段分体按钮。
- 负责人决策：用户确认保留统一黑色、字体与交互，恢复 32px 下拉区、分隔线及内侧直角，随后明确要求所有分体按钮统一为胶囊型，并要求将其作为规范。最终规则取统一胶囊决定，不再保留此前的 4px 外角方案。
- 本轮 Git HEAD：`e2ac390df2ccecfb6798f296cbcaa4ab038be56b`；工作区包含同一会话的未提交修改。以下 SHA-256 固定实际核对的文件，不表示 HEAD 已包含本地修复。
- 本轮仅整理规范、示例、来源与索引，未新增运行时代码或修改既有按钮样式。未涉及 HUI、theme-v2 或 Pixso 组件库，不新增 Token、组件导出或 variant。

## 素材与覆盖

| 依据 | 读取状态 | 对应正式规则 |
| --- | --- | --- |
| 本会话的用户截图、已确认方案及「那进行统一」「把分体按钮作为规范」 | 已读取；截图已在前序排查中查看 | SPLIT-02、SPLIT-03：连接形态、32px 下拉区、分隔线、胶囊外角 |
| 既有主操作按钮规范、面板规范 | 已读取相关正文 | SPLIT-01、SPLIT-04：主操作语义、公共状态及菜单职责 |
| 公共 CSS、`Button` 实现与导出、两个消费入口 | 已核对相关选择器、API、模板、菜单与禁用逻辑 | SPLIT-02 至 SPLIT-05：真实接入方式、场景高度与状态 |
| 已有浏览器回归及结果 | 已核对源码与结果统计；复用相同源码哈希的本会话验证 | SPLIT-06：主题、加载顺序、几何与状态验收 |
| 胶囊样式图 | 已查看；从已通过回归生成的插件详情浅色截图原样复制 | 正文结构示意；36px 高度仅为场景示例 |
| Pixso | 不适用 | 本轮用户授权范围为本地产品规范，不包含设计库同步或节点绑定核验 |

## 源码基线

| 文件 | SHA-256 |
| --- | --- |
| `packages/components/src/primary-button.css` | `c50a28e614573226b73cb75840c8b85313ac93353e4b9e082f42b311bc0317f6` |
| `packages/components/src/button.tsx` | `61e70877e7fe1f995c7ccd0b422ede2e1656faab74b945022f3b5fd958fb9d16` |
| `packages/components/src/index.ts` | `55f0ed99d5acbd19d94c36ba9fb24e5b1c26552e0a3cc746a81dddc5a8b30b82` |
| `apps/web/src/components/PreviewModal.tsx` | `b20f1704676a814864978d7d52719186ccb315bd506e5d42a861c4a6ebb6d760` |
| `apps/web/src/components/plugin-details/PluginScenarioDetail.tsx` | `6429428798bd71c640529baf888d1cebf478171e049760f85286e4023449ccae` |
| `e2e/ui/primary-button-appearance.test.ts` | `f33ff63058e35efd2826dc2ea7d2a911e6c4650dec40bab3d1bce704da4d0aba` |

## 核验状态

| 规则范围 | source_status | pixso_status | render_status | 实际边界 |
| --- | --- | --- | --- | --- |
| SPLIT-01：默认主操作与关联菜单 | verified | not_applicable | pending | 已核对菜单构造和两个入口的回调关系；CSS 回归未执行完整业务动作链 |
| SPLIT-02、SPLIT-03：结构、尺寸、圆角与接入 | verified | not_applicable | verified | 实际入口类名与真实公共／业务 CSS 的浏览器隔离验证，覆盖两个入口及主题、加载顺序 |
| SPLIT-04：公共外观及交互状态 | verified | not_applicable | verified | 覆盖悬停、按下、聚焦与禁用；未升级为完整页面或所有菜单操作的验收 |
| SPLIT-05：组件 API 与示例 | verified | not_applicable | pending | 已核对实际 `Button` 导出及 props；文档示例未作为独立业务页面运行 |
| SPLIT-06：验证入口 | verified | not_applicable | verified | 原有浏览器测试已在本会话运行通过；本轮文档整理复用该结果 |

## 验证与交付

- 复用 2026-11-23 11:48（Asia/Shanghai）的浏览器回归：11 项通过，0 失败、0 跳过、0 flaky；其中 8 项覆盖两个分体入口 × 浅色／深色 × 公共样式先／后加载，另 3 项验证普通主按钮及发送按钮。
- 同一运行时代码已通过本会话的 `pnpm guard`、全仓 `pnpm typecheck` 与 `git diff --check`。本轮未改动运行时代码，不为文档变更重复运行全仓类型检查。
- 本轮静态核验通过：4 份文档、52 个本地链接及锚点、6 项源码 SHA-256、6 组规则入口；图示副本与回归截图字节一致，`git diff --check` 通过。示例的 `Button` 导出、`variant="primary"`、`size="icon"` 与原生按钮属性均已对照真实 API 核对。
- 知识覆盖：已转写已确认的适用条件、组合结构、几何、状态与接入要求。生成执行：未开展新的 AI 生成对比，不宣称生成质量已提高。
- 页面级验证：未在本轮重新导航两个完整业务页面，也未核验所有菜单操作。浏览器隔离通过不能替代完整页面视觉或业务验收。
- 交付范围为本地规范与示意图，具体提交状态由 Git 记录追溯；不包含远程推送或外部知识平台同步。
