# WorldlineBox 内置 VCP 记忆

伙伴聊天由应用启动独立的 Node 工作进程加载 VCP 记忆组件。应用随包提供工作进程、Rust 索引、聊天数据服务与向量模型。向量请求使用 WorldlineBox 的内置多模态模型。每个记忆空间分别存放日记、向量索引和历史话题。

日记索引、RiverMemo 和 MemoryThread 来自 [VCPToolBox `2e751272`](https://github.com/lioensky/VCPToolBox/tree/2e7512726545b685ad300f1122c30e7efb908e4d)，聊天上下文与历史记忆来自 [VCPChat `41464eb6`](https://github.com/lioensky/VCPChat/tree/41464eb6f93c362f196367b6f45b69873e896d40)。为保留既有图查询能力，独立知识库仍使用 [TDBKnowledge `fd1eec0d`](https://github.com/lioensky/VCPToolBox/blob/fd1eec0dfe25507c22a42232b4b64cac8c0c7768/TDBKnowledge.js)。各文件的来源、许可证和 SHA-256 收录在 `upstream/`。

伙伴可以根据对话自动追溯事件变化。检索在当前伙伴和当前受众的记忆空间内进行，引用由宿主核对日记版本与来源。[本次升级与验收](../../docs/developer/vcp-memory-upgrade-2026-12-28.md)

开发环境与安装包使用同一个暂存流程。从项目根目录运行 `node scripts/stage-bot-memory.mjs` 准备资源，再用 `node scripts/verify-bot-memory.mjs` 检查资源与本机 ABI。 [集成说明](INTEGRATION.md)
