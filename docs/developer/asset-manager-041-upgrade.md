# WorldlineBox 资产管理器 0.4.1 同步与验收

本次以 [上次同步的 0.4.0](asset-manager-040-upgrade.md) 为起点，按 Serpent 的 `v0.4.0..v0.4.1` 差异逐项适配，目标提交为 `ec963e7d5c`。验收时 WorldlineBox 产品版本为 `0.1.19`，沿用原有应用名称、协议、资源库目录和内置模型。

## 集成范围

| 功能 | 在 WorldlineBox 中的行为 | 验证入口 |
| --- | --- | --- |
| 实况照片 | JPEG 内嵌视频沿用预览协议。常规图在缩略图生成时识别，小图在首次记录尺寸时识别。格式筛选、卡片标记及播放控件共用识别结果。 | `tests/worker/live-photo-artifacts.test.ts`、`tests/e2e/multi-window-workspace.test.ts` |
| 独立查看标签 | 「设置 → 浏览 → 资源在新标签页打开」默认关闭。开启后继承浏览上下文，工具页面则以资产所在文件夹作为返回位置。 | `tests/unit/use-workspace-tabs.test.tsx`、`tests/unit/workspace-tabs.test.ts` |
| 图像查看器 | 大图使用 WebGL2 分块和多级纹理，无法启用时沿用图像视图。Nikon 高效率 NEF 可使用内嵌预览。保留原有 RAW 解码配置。 | `tests/e2e/large-image-viewer-zoom-pan.test.ts`、`tests/worker/video-exr.test.ts` |
| 同步 | 异步读取文件并计算快照，定期检查当前库和同步租约。替换上传失败时保留原记录及文件，后续同步可重试。 | `tests/worker/sync-engine.test.ts`、`tests/worker/sync-runner.test.ts`、`tests/worker/sync-two-device.test.ts` |
| 退出和恢复 | 关闭、切库和退出前中止 AI 批次并限时等待。资源库恢复覆盖全文检索、损坏的二级索引、异常日志及可读元数据抢救。语义索引继续单独保存在 `.worldlinebox/semantic/index.sqlite`。 | `tests/worker/ai-interrupted-shutdown-recovery.test.ts`、`tests/e2e/semantic-sqlite-lifecycle.test.ts` |
| 插件目录 | 优先读 v2，HTTP 404 时兼容同路径 v1。上游最低版本依据资产管理器版本判定，自定义目录的 `minWorldlineBox` 依据产品版本判定。安装时继续校验包、宿主版本和权限。 | `tests/unit/plugin-community-catalog.test.ts`、`tests/unit/plugin-package-ipc.test.ts` |

## 使用与兼容边界

- [查看器使用说明](../user-guide/basics.md)和[媒体格式说明](media-format-support.md)记录了实况播放、文件大小上限及双文件配对限制。升级时不会对已有资源库执行全量扫描。已有的旧缩略图可能需要重新生成才能出现实况标记。
- 本次未新增资产库表结构迁移。恢复流程仅用于异常库，不能替代日常备份。测试使用临时资源库和模拟 WebDAV 服务。
- Windows 桌面验收使用隔离配置。大图用例按像素检查 10800 × 8400 图像的适应窗口、缩放平移及旋转结果。内置模型用例用 5 个图文样本验证语义搜索和相似图片检索，并比较后台进程恢复与应用重启前后的向量及时间戳。
- 本轮未验证 macOS、Linux、第三方 WebDAV 服务及独立安装包。插件目录中的版本通过初筛，仍需插件提供兼容的 WorldlineBox 安装包。
