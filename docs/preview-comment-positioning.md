# 预览评论点定位

[打标评论定位技术方案](preview-comment-anchor-design.md)定义了持久化语义标识、框架投影、展示入口、弹层切换、参考区域和历史提示。

`packages/preview-comments/src/selection.ts` 提供任务、成果总览和分享预览的精确查询、展示会话、可见性检查和落点刷新。保存、同步及分享通过 `packages/contracts/src/api/comments.ts` 的持久化合同。评论正文由宿主界面独立显示。预览桥的观察器只刷新投影、几何、可见性和历史提示，不录制或派发业务操作。

新评论的定位证据存于评论记录的 `position.artifactAnchor`。预览在实际目标元素上投射 `data-comment-anchor`，并在最后一条引用该锚点的新评论删除后移除运行时标记。
