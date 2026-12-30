# WorldlineBox 资产管理器 0.4.2 同步与验收

本轮接续 [0.4.1 同步记录](asset-manager-041-upgrade.md)，按 Serpent 的 `v0.4.1..v0.4.2` 差异逐项适配。上游目标提交为 `91bc0ff2c8`。WorldlineBox 保留产品版本 `0.1.20`、应用标识、协议、库目录和内置语义模型。插件目录中的 `minSerpent` 按资产管理器兼容版本 `0.4.2` 判断，`minWorldlineBox` 仍按产品版本判断。

## 功能与集成

| 范围 | 在 WorldlineBox 中的行为 | 主要回归用例 |
| --- | --- | --- |
| 浏览 | 文件后缀排序贯穿库查询、搜索和工作区。GIF 默认自动播放，关闭后卡片和检查器显示首帧，悬停或打开查看器可播放。 | `tests/worker/asset-extension-sort.test.ts`、`tests/e2e/multi-window-workspace.test.ts` |
| 缩略图 | 库设置支持按需检查和确认后全部重建。常规图片长边上限 512 像素，细长图片以短边 256 像素为目标，长边最多 2048 像素，均不放大原图。保留直读小图、自定义封面和实况视频。 | `tests/worker/thumbnail-regeneration.test.ts`、`asset-custom-cover.test.ts`、`live-photo-artifacts.test.ts` |
| 文件和目录 | 批量移动、改名向工作区窗口报告进度。复用目标目录查询，执行前复查重名冲突。移动、复制、回收和恢复等操作在写入与回滚时检查写入租约。链接目录沿用本项目的路径和操作权限规则。 | `tests/worker/file-batch-progress.test.ts`、`synchronous-file-leases.test.ts`、`tests/e2e/managed-move.test.ts` |
| 同步、AI 和切库 | WebDAV 分组显示原文件、元数据、维护和收尾进度。异步计算文件摘要后重新核对资产状态，允许交互请求和取消请求及时处理。关闭旧库时只清理匹配的恢复目标。 | `tests/worker/sync-write-lease-scheduling.test.ts`、`sync-engine.test.ts`、`tests/e2e/library-recent.test.ts` |
| 3D 与自动化 | 查看器和离屏缩略图支持 Meshopt 压缩的 GLB/glTF。MCP 通过资源库工作进程解析缩略图的本地绝对路径。 | `tests/unit/3d-viewer-meshopt.test.ts`、`automation-thumbnail-path.test.ts` |

## 兼容与验收

- 沿用本项目的库服务、网络配置、AI 队列和独立语义索引。没有新增库表迁移，也不会在升级时强制重建已有缩略图。旧库可按[浏览与重建说明](../user-guide/basics.md#检查与重建缩略图)选择「检查并生成」。
- Windows 隔离配置下，桌面用例覆盖排序、GIF 播放与重建确认、跨窗口批量移动进度、移动撤销、四千个真实目录的浏览、切库重启恢复和语义检索。双窗口测试验证副窗口收到全部进度阶段并刷新源目录。
- 使用 `embeddinggemma-2-compact` 和 5 个图文样本测试语义搜索及相似图片检索。后台进程恢复、应用重启后，SQLite 中向量内容和时间戳均保持不变。
- 类型检查和本次修改文件的 ESLint 通过。扩大回归通过 2,944 项，跳过 10 项。专项复测通过 312 项，与扩大回归有重叠。另行开启链接导航基准，使用 15 万条模拟资产记录，目录与对账性能测试共通过 10 项。
- 测试使用临时库和模拟 WebDAV 服务。未验证第三方 WebDAV 服务、macOS、Linux 或独立安装包。
