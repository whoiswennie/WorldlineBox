# VCP 记忆移植审计 · 世界线盒子伙伴

2026-12-29，Windows x64，本地工作树与合成数据。审计对象是本机原生伙伴，结论不外推到外部连接伙伴、旧安装包或其他平台。

## 结论与发布建议

**原生检索核心已接通，端到端记忆没有完整等价移植。可以用于有来源的辅助回忆。建议先修复两项发布阻断问题，再扩大自动记忆的使用范围。**

- **切换 AI 连接后，旧连接仍可能收到新对话。** 两个本机模拟端、真实 DSH 与预热 VCP 进程的实测中，B 收到新问题，A 随后收到含该问题及新回复的 OneRing 摘要请求。
- **模型误调遗忘工具即可撤回本域日记。** 用户只问挂牌内容。让本机模拟模型按真实工具协议误调，日记从 1 篇变成 0 篇，回复取消。没有独立的用户确认。测的是最坏后果，未测线上发生率。
- **简单事实好用，版本和边界不够稳。** 已索引的 12 条生活事实，在 5 次冷会话和 25 次热会话中全部出现在真实模型请求的当前 RAG 区。另一套 42 道正例，在两次独立建库中，单问被动预取分别找全 38、40 道，强制追溯两次均找全 42 道。原问法没有一道自动进入追溯。问“最初和最终的两版集合时间、地点”时，首库只给已取消的旧安排，次库找到了两版，显式要求追溯在两库都带回了更正。
- **记忆检索同源，答案质量仍待验证。** 同一索引、同一模型、同一参数的原版与伙伴普通 RiverMemo 六轮对照共 1,056 对，脚本判定差异 0。两边都可能漏掉更正、命中同名异事、为无答案问题返回近邻。模拟回答端只能证明送达，无法证明模型会正确理解或引用。
- **移植有取舍，也有增益。** 原版多库、Jev 审查、分布式工具和完整追溯工作台未原样移入。伙伴增加受众授权、写入回执、可恢复任务、逐消息证据及梦境审批。自动重训后的校准失效、同域副本撤回和试查旧内容仍需处理。

### 快速定位

[入口](../../src/main/index.ts#L6191) · [伙伴调度](../../src/main/companion-bot/service.ts#L2252) · [记忆准备](../../src/main/companion-bot/memory-service.ts#L481) · [追溯规则](../../src/main/companion-bot/memory-thread.ts#L29) · [运行时](../../resources/vcp-memory/lib/runtime.cjs#L432) · [发布与诊断](../../resources/vcp-memory/lib/river-fix.cjs#L235) · [消息系谱](../../resources/vcp-memory/lib/message-memory.cjs#L146) · [基准语料](../../tests/fixtures/vcp-recall-benchmark.json)

### 怎么读这份审计

“快照”只指文件存在并通过校验。“接通”要求能从入口追到真实调用。“默认”以本机源码和随附配置为准，用户已有设置、密钥、进程驻留和模型选择都会改变结果。“实测”注明测到的最后一层。“差异”是功能相近但实现或策略不同。“未见”指在本次检出的真实入口未找到。“不适用”指外部服务器、其他产品或其他平台条件不在本次本地伙伴链路内。

## 一、版本、证据与审计时点

以下路径以同时包含 `WorldlineBox` 与 `vcp` 的父目录为根目录。下表短名作为全文路径前缀，数字是对应快照的行号。并发改动时可按函数名定位。

| 短名 | 相对根目录或仓库的路径 | 依据 |
|---|---|---|
| W | `WorldlineBox` | HEAD `2d74e7a652b44ddaabb2247b75e85a21aad9d109`，`package.json` 0.1.19。08:52 UTC+8 起始 `git status --porcelain -uall` 共 560 项，修改 373、删除 6、未跟踪 181。实测包含未跟踪文件，不能以发布号复原 |
| C | `vcp/VCPChat` | `41464eb6f93c362f196367b6f45b69873e896d40`，2026-12-28 12:13:04 +08，起查干净 |
| B | `vcp/VCPToolBox` | `2e7512726545b685ad300f1122c30e7efb908e4d`，2026-12-28 12:17:35 +08，起查干净 |
| 辅助 | `vcp/VCP Memory` | 无独立 Git 版本。`SOURCE.json` 指向 B `e03ef4b2`，`CHAT-SOURCE.json` 指向 C `ea8942cf`。仅作早期抽取方案参考，不拿旧版行为裁决新版 |
| M / U / R | W 下 `src/main/companion-bot/`、`src/renderer/companion-bot/`、`resources/vcp-memory/lib/` | 分别是主进程、伙伴 UI、受管记忆运行时。`resources/vcp-memory/package.json` 为 0.2.0 |

三名独立子代理分别查 C、B、W，均指定 GPT-6.3 Astra 与 Max。主会话另外对照文件和调用点，独立重跑关键反例，并把连接切换、工具误调与范围控制三项推进到真实 DSH 的本地 HTTP 边界。未访问用户库、在线客户端、生产密钥或远端模型。全部写入、重训、遗忘、切换与故障注入都在仓库外独立临时目录中进行。仅报告写入工作树。

**快照核验。** W `resources/vcp-memory/upstream/manifest.json` 有 469 项，`manifest-chat.json` 有 41 项，`manifest-chat-memory.json` 有 80 项，合计 590 个不同文件。逐项复算 SHA-256 与清单相符。用 `git cat-file --batch` 对指定提交的 blob 比对，分组分别是 44/3/3 项逐字节相同、425/38/77 项仅换行不同。C 工作树与 121 个选取文件逐字节一致，另有两个本地 `modules/{chat,renderer}/package.json`。B 的 `TDBKnowledge.js` 明确固定旧提交 `fd1eec0dfe25507c22a42232b4b64cac8c0c7768`，其余用当前提交。`Agent/MemoMaster.txt` 和 `Plugin/DailyNote/config.env` 的本地检出字节与副本有换行差别。**这些数字衡量选取内容的保真度，分母并非两个项目全部记忆能力。**

初始副本的 651 个受管源文件与当时 `.tools/bot-memory-release/vcp-memory` 一致。`scripts/verify-bot-memory.mjs` 通过，246 项生产依赖符合锁文件，57 项按平台或开发依赖跳过。原生 win32-x64 Vexus 模块 SHA-256 为 `6e149bdc794b9fd8eb5bf28b29a47406c845cee60fdfb76d2960a57825f45e59`。W `src/main/index.ts:6191–6207,6291` 开发读取暂存包，安装版读取 `process.resourcesPath/vcp-memory`，只改源码不会自动证明已装客户端更新。

**并发切片。** 初始 `service.ts`、`memory-service.ts`、`BotMemoryWorkspace.tsx` 的 SHA-256 前 12 位为 `3560a2236e68`、`0a9c5bc7a3e0`、`a0ea4b9fda60`。校准页 `BotMemoryRiverFix.tsx` 从 `09d7736befa5` 变到 09:15:37 的 `1ea6c109fa60`，`R/river-fix.cjs` 从 `1271006d2b0d` 变为 `7378377915d3`。09:09 临时副本重新暂存了新增命中 `noteId/checksum` 的实现，复测发布与重训。09:09 中间版本一次文件名测试期望 `new`、实际 `new.md`，09:15 的两组 64 项已全部通过，未将中间态列为现存缺陷。09:20:14 再取界面切片，两组 66 项通过。09:33:03 复查，校准页 `8d3bd6027169`、建议投影 `21d5b8ec03be`，向导、工作台和建议三组共 71 项通过。其间新增原文定位信息已纳入核验。09:38 再比对，两份临时副本和工作树的上述三个核心文件、校准页、建议投影及 `R/river-fix.cjs` 对应哈希一致。后续并发改动不在该结论内。

## 二、从一次聊天到下一次回忆

### 1. 原版的真实入口和默认条件

- C `rust_chat_data_service/src/core/context/body.rs:289–324`、`group.rs:789–806` 组装单聊、群聊及 `agentId/topicId/groupId`、`hash_only` 元数据。`modules/utils/appSettingsManager.js:305,398–405` 新装分布式服务开、工具自动注入关、可选上下文压缩关。C `Memomodules/memo.js:139–159` 的记忆中心要检查服务器 URL 和登录，`modules/utils/vcpServerRoutes.js:56–99` 部分路由还要工具密钥。把本机文件放在一起不会天然产生跨程序记忆。
- B `server.js:118,839–864,1249–1297` 组装知识库、追溯服务、聊天处理器。`modules/chatCompletionHandler.js:1407–1493,1563–1580` 按 `preprocessor_order.json` 运行，保留 OneRing 元数据。`Plugin.js:58,1399` 识别启用清单，排序表包含某名字也可能因 `.block` 未执行。RAG、时间线、OneRing 等还取决于提示词中的占位符、作用域、可用向量与模型。
- C 原话由 CDS 管理，日记由 B 的 DailyNote/知识库管理，OneRing 是可重建的会话材料。原版工具、日记卡与 RAG Observer 并不保证每条发言都有长期日记。见 C `rust_chat_data_service/src/core/reply/mod.rs:272–324`、`modules/renderer/renderTemplateCompiler.js:480–503`、`RAGmodules/rag-observer-config.js:41–95` 和 B `Plugin/RAGDiaryPlugin/RAGDiaryPlugin.js:3774–3823`。

### 2. 伙伴实际执行顺序

`U/BotWorkspace.tsx:1264–1346` → `src/preload/bridge/companion-bot.ts` → `src/main/index.ts:6191–6207,6229,6291,6359` → `M/service.ts`。本机聊天进入话题、授权和撤回检查。`companion.linked` 在 `M/service.ts:2563–2568` 提前进入 `respondLinked`，下列保证不适用于该分支。

| 环节 | 已接通和默认行为 | 关键代码与边界 |
|---|---|---|
| 分库与预热 | 受管家目录 `companion-bot-v2/vcp-memory-v5`，域键是 `SHA256([companionId,securityDomainId])`。同域换话题共享日记，两个伙伴即使同群也各有库。桌面预热开启，最多 3 个活跃域 | `M/memory-generation.ts:7–10`、`M/memory-service.ts:263–279,298–303,321–398`、`M/service.ts:1171–1178`。话题 ID 决定历史定位，不能替代受众边界 |
| 冻结本轮 | 先读撤回标记，冻结消息和话题，重试按 requestId 和 inputHash 复用。已发或延期的本轮不能因重试偷换证据 | `M/service.ts:2230–2289,2569–2579`、`M/memory-service.ts:481–511`。观察任务另走只读提示，避免原始屏幕材料直接成为用户消息 |
| 被动召回 | 用 C 的 JS 单聊编排器构造受管上下文，再跑思维区、RAG、时间线、OneRing/Memo、折叠。正常聊天固定 `[[Companion日记本::Group::Time::RiverMemo]]` 等声明 | `M/memory-service.ts:109–142,512–524`、`R/context.cjs:229–304,536`、`R/runtime.cjs:432–507`。原版还支持多库、条件/全文占位符、扩展重排等，默认模板未全开。`::Group` 是语义组，不能用来推断会话权限 |
| 模型交付 | 从预处理结果抽出系统段、历史补入和折叠段，按顺序序列化。DSH 管理主对话、原生压缩和工具调用。本地实抓到当前 user 角色的 system-reminder 中的记忆区 | `M/memory-service.ts:122–142,569–575`、`M/service.ts:2613–2618,2665`、`M/dsh-brain.ts:210`、`resources/dsh-bridge/index.js:1271–1282`。完整请求由 DSH 序列化和压缩。声称绝对相同的完整 prompt 缺乏依据 |
| 模型当场记日记 | 普通聊天首步可见 `memory_write`、`memory_search`、`memory_recall_details`。会议首步不开放写入，其余按 `companion_guide` 和本轮权限加载。写不写依赖模型 | `resources/dsh-bridge/index.js:69–102,1121–1155`、`M/tools.ts:69–118`、`M/capability-guide.ts:78–83`、`M/service.ts:4306–4353`。实测工具出现，不代表每次承诺都会保存 |
| 落盘与索引 | 宿主固定署名、日期、事件、消息和撤回版本，稳定 ID 调 DailyNote。日记文件写入后，分块、向量、标签、原生索引、关系图分步完成 | B `Plugin/DailyNote/dailynote.js:463,745–750,1577–1579`、`KnowledgeBaseManager.js:307,602,1442–1483`。`R/bot-host.cjs:59–123,167–239`、`M/memory-service.ts:613–625`。800 ms 早退可入队，已落盘可仍 pending。核对该 ID 的 `receipts[].state`，`indexed` 有时是全库计数。`M/service.ts:2305–2318,4336–4353,4668–4680` |
| 回复回写与原话 | 回复任务提交 OneRing，另有历史投影推进 CDS。原话和日记可以分别存在。离线补偿按序、重试和核对回执 | `M/service.ts:2226,2764,4628–4646`、`M/memory-service.ts:578–612`、`R/runtime.cjs:573–577`、`M/history-projection.ts:16–56` 每页 32 条、`R/chat-memory.cjs:62–112`。被动超时的迟到结果不追补已发请求 |
| 编辑、整理、遗忘 | 更新和合并要求原件校验和，合并后确认索引、归档与删除回执，崩溃时修复。遗忘写墓碑并清理派生状态 | `R/managed-notes.cjs:58–74,135–155,373–393,433–462`、`R/bot-host.cjs:396–447`、`M/service.ts:2174–2224`。遗忘的契约是停止使用，原始聊天日志仍可能保留。副本和无关系谱问题见第四节 |

### 3. 主动查找、追溯和试查的路径差异

| 用户动作 | 实际路径与能力 | 和上游的差异 |
|---|---|---|
| 查一条长期事实 | `memory_search` 普通模式经 `M/service.ts:4267–4278`、`M/memory-service.ts:683–686,954–958` 调 `retrieveDiary`，K≤8，允许 knn 回退。`memory_recall_details` 分页读本轮冻结引文 | 试查的“语义”走 LightMemo K=8。被动试查只有一问，去掉 OneRing 和折叠。`M/memory-service.ts:788–835`。相同文字的名次和内容可不同 |
| 核对原话 | `memory_history` 用 DeepMemo/CDS，`memory_read` 用 TopicMemo 标题、楼层、尾部或分页。`memory_list/note` 查日记，`memory_explore` 可查时间线、关联、几何，`memory_groups` 管理语义组 | `M/service.ts:4192–4222,4279–4305`、`R/managed-history.cjs:21–80`。C `VCPDistributedServer/Plugin/DeepMemo/DeepMemoService.js:5–16,149–176` 默认排当前话题、50 候选、8 窗、60,000 字符。W 同域聊天传 topicId，默认左右各 4 条，`includeCurrentTopic` 可覆盖。试查和跨域不传同一当前话题 |
| 找初版、更正与进展 | 普通用户消息命中规则才自动扩查。也可显式 `memory_search(mode=thread)`，最多 3 条 leads。沿用 B `modules/memoryThread.js` 的探查框架，结合本地向量、关系、别名和 BM25。按日记日期交付核验过的引文 | B `modules/memoryThreadBackend.js:13–17` 接 Jev 审查，W `R/memory-thread.cjs:115–216` 换成本地规则，单 Companion 库、并发 1、单探 48、128 个候选、4 个扩展中心，未自动建立上游追溯归档。没有测 Jev 的收益 |
| 长清单与日期 | `M/memory-thread.ts:14–68` 限短可见文本，排除代码、部分否定语和附件。简短追问取上一条可见用户主题。严格日期要求特定措辞与 ISO 日期。`M/memory-service.ts:541–567` 为部分盘点另取正文窗口 | 稀疏补查仅扫日期内最近 256 篇已索引日记、至多 32 个匹配，不等于限制全库向量检索。追溯至多 12 段/12,000 字符，模型追溯预览共 6,400 字符。盘点最多 3×20 条、页间 350 ms、正文另限 7,200 字符。`R/memory-thread.cjs:84–86,223–247`、`M/memory-evidence.ts:147–193` |
| 查另一个会话 | 仅含用户的私聊能扩展，限同一伙伴参与且仍授权的直聊、群或用户为观察者的双伙伴会话。域外只读，前后核对成员、修订、来源与撤回。读取后记来源桥 | `M/agent-memory-scope.ts:62–108,143–153`、`M/service.ts:3210–3228,3427–3434`。群聊不自动读私聊，可见的全局目录也不等于模型权限。跨域检查比简单共库严格 |

**同名工具的范围。** B `Plugin/RAGDiaryPlugin/RAGDiaryPlugin.js:599–601,1600–1609,1976,2765` 识别 `[[…日记本]]`、`<<…日记本>>`、`《《…日记本》》`、`{{…日记本}}` 和知识库声明，涉及按需、全文、门控、直接读取及 `::Last` 等不同机制。原版 LightMemo 的 `Investigate` 经 `Plugin/LightMemo/LightMemo.js:106–107`、`modules/lightMemoInvestigation.js:5–23`，先校验单库、多库或全库与排除项，再向追溯服务提交子问题。伙伴把普通语义试查和事件追溯拆开，未向伙伴模型原样开放该命令的完整参数。

伙伴的 `memory_explore(fulltext)` 实际调用 DailyNoteSearcher 的 Companion 目录 BM25，`memory_list(keywords)` 则走受管原文窗口。文档库还可执行只读 TQL、邻接与 Pelorus 查询。见 `M/tools.ts:100–101`、`M/memory-service.ts:677–691,959–963,1025–1034`、`R/runtime.cjs:285–301`。文档命中和几何关系只能作为核对线索。B `Plugin/WarpedFieldAtlas/WarpedFieldAtlas.js:203–219` 另有服务端图谱及回放路由，伙伴四轨诊断不涵盖该服务端界面。本次未单独评测文档库的正确率。

上游自身存在传参边界。B `WebSocketServer.js:1060–1078,1099` 的普通分布式工具包未见传递 `_vcpContext`，C `VCPDistributedServer/VCPDistributedServer.js:685,738–744` 缺它时只有 requestId。C `rust_chat_data_service/src/search.rs:621–631` 需要当前话题标识才能排除。子代理用假 WebSocket、真 DeepMemo 和假 CDS 验证了这一点。因此，不能用适配器的默认布尔值宣称原版所有链路都隔离当前话题。

### 4. RiverMemo V6、A/B 与训练代

**三个版本名同时成立。** B `docs/RIVERMEMO_TOPOLOGY_V3.md:10–28` 定义生产链 V5、评分架构 Topology V3、原生读出 Ω V6.1。`RiverMemoEngine.js:291,304,336,491` → `rust-vexus-lite/src/knowledge_runtime.rs:2611,3140` → `rust-vexus-lite/src/rivermemo_topology_v3.rs:26,2960–2969,3199,3496`。训练充分时，W 实测返回 `rivermemo.topological-transport-omega-v6.1`，联合查询标志为真，第四轨分数与相同查询普通读出一致。目录名 `vcp-memory-v5` 合理。只凭 `engine=rivermemo` 不能证明该条结果经过联合检索。

| 功能 | 原版 | 伙伴状态 |
|---|---|---|
| 四轨诊断 | C `Memomodules/memo.html:721–731`、`memo-lab.js:242–264`，可选库、Jev、Link，默认 K=10、候选 100。B `Plugin/LightMemo/nativeQuery.js:140–168,237–244` | `R/river-geometry.cjs:39–79` 真调用 `handleMemoryAB`，固定 Companion、K=10、候选 32，Link 开、Jev 关，取 TDB 向量、V3/4、双曲 ANN、双曲 RiverMemo 四轨。单边距离与试算只作诊断 |
| 语义校准 | B `Plugin/RiverFix/RiverFix.js` 的关系文件、候选和发布。和语义组别名属于不同操作 | `M/river-suggestions.ts:13,79–106` 根据真实几何重算，模型只可建议 0–2，人工声明可负向。`R/river-fix.cjs:251–305,332–380` 对同一候选 Probe + Search，版本、顺序、来源及短期票据通过后，用户确认 Apply。撤销、标签修复、训练分开。模型建议未发布时不改变线上排名 |
| 训练与发布 | C `Memomodules/memo-maintenance.js:52–85`、B `routes/admin/rag.js:350–375`、`TagMemoEngine.js:297–302` 的管理端主动全训会冻结共享草稿参与发布 | W `R/river-fix.cjs:214–248` 避免隐式发布，有活跃发布时限制 Train。`R/worker.cjs:291` 受管静默缺省 30 秒，B `TagMemoEngine.js:463–480` 原缺省 300 秒。达到变化阈值才自动重建，静默时间不是每篇固定生效时延 |
| 代际与回滚 | B `rust-vexus-lite/src/riverfix/release.rs:18–35,46–77` 的 generation 是发布头。训练任务与图签名由另一套状态维护 | Apply 和 Revoke 都能推进发布代，重训可能只换图。两端均未找到任意选择历史训练图回滚的产品入口。V4/V5 对照也不表示切换历史训练代。需同时显示发布代、当前图、实际加载补丁及任务状态 |

### 5. 成长、整理与梦境

| 链路 | 伙伴中的生效条件与证据 | 对照判定 |
|---|---|---|
| 经历手记与日回顾 | `M/experience-queue.ts:8–10,80–117` 普通消息和部分群聊、同伴、网关、定时结果按伙伴、房间、域、日期排队，排除续写等。静默 30 分钟，同日新轮次通常间隔 6 小时。`M/service.ts:317–334,4615–4617`、`M/experience-journal.ts:64–90,132–147,193–230,269–290` 校验维护开关、可用模型、回执、撤回和来源。`M/daily-review-store.ts:142–204`、`daily-review.ts:21–148` 隔日等未结任务清空、至少两份来源，排除已有桌面日回顾等 | 伙伴自己的补记能力，能补当场未写的经历，也可能延后、跳过或因资料不足失败。已跑定时结果、经历、梦境的本机模拟测试。观察和语音另受权限与任务限制，不能推断会持续采集 |
| 人格成长 | `M/persona-growth.ts:16–31,210–314,413–474` 写入带证据、父链、人格路径的 form/confirm/revise/release，撤回和撤销可追溯。`persona-reflection-queue.ts:5–9,35–64,84–101` 闲时回顾需启用，近 7 天、同一路径和私聊、至少两条、静默 10 分钟且到配置间隔。`persona-reflection.ts:150–212` 取可用旧记忆、独立复核、再读证据后提交 | C `modules/itemListManager.js:578–629,698–762` 的心境显示与 B `Plugin/OpenHerPersona/plugin-manifest.json:6`、`OpenHerPersona.js:2320–2366,2488–2509` 异步观测属不同产品语义。B `Plugin/TimeGrain/plugin-manifest.json.block`、`index.js:531–656` 的兴趣、线程、提醒等也没有逐项复刻。不能把日记索引训练、人设变化、模型权重训练混为一谈 |
| 整理 | `M/memory-maintenance-store.ts:152–170,660–661` 新设置 `enabled=true, autoReview=true, automaticDreamProposals=false`。`M/memory-maintenance.ts:10,135–148,177–184` 引用 MemoMaster 原文规则并加结构化证据、30 天冗余沉淀与豁免，普通整理可由模型复核后执行，疑难留人。`M/memory-maintenance-runtime.ts:276,311–316` 区分任务 | 复用 `B/Agent/MemoMaster.txt`、DailyNoteManager.associate 与原生向量，调度、续接、版本校验、提交和审批由宿主负责。30 天约束冗余判定，不是所有编辑、合并或手动遗忘的统一等待期 |
| 梦境 | `R/maintenance-host.cjs:15–38,111–201` 用受限文件视图运行原版 DreamWaveEngine。`src/shared/companion-bot-maintenance.ts:4–8`、`M/memory-maintenance-store.ts:205–215,294–386` 夜间 01–06 点每 15 分钟按伙伴抽样 60%，成功冷却 8 小时，另有唤醒宽限 20 秒、空闲 120 秒等桌面条件。自动梦境默认只产叙事，梦境修改候选需用户批准 | B `Plugin/AgentDream/plugin-manifest.json.block` 原检出未默认启用，`AgentDream.js:17–23,137–141,762–784,901–989` 是启用后的缺省。伙伴显式复用波次引擎和模板。实测前台打断、候选待审、批准后感悟标为非用户事实。未跨夜观察实际抽样或真实模型质量 |

**独立时钟。** B `Plugin/OneRing/OneRingMemo.js:26–35,481–484` 缺省不自动生成、间隔 360 分钟。`Plugin/VCPTimeLine/VCPTimeLine.js:10–15` 自动同步缺省关，配置含启动延迟 120 秒及 00:30 计划。W `R/runtime.cjs:235–242` 根据 `Boolean(CHAT_MODEL)` 写入自动生成及同步开关。它们依赖模型、内容和进程驻留，关闭日记维护不能推断摘要停止。B `Plugin/ContextFoldingV2/plugin-manifest.json.block` 和 W `R/runtime.cjs:477–485` 也不同，伙伴显式尝试折叠，是否产生摘要另看条件。

### 6. 工作台与消息系谱

- C `Memomodules/memo-thread.js:238–324,728–759,786–823,849–934,1077–1104` 可组合线索和索引、查看路径、取消任务、回看历史、刷新或回退轮询，勾选合法来源进入整理台。`memo-workbench.js:281–325,332–376,428–434` 可带引用发布，选择保留、归档或删除旧文。伙伴提供目录、编辑、合并、试查、校准、维护、按消息补查，未完整移入上述多库任务界面、归档管理或外部书签写回。
- C 的旁路观察事件和工具卡没有直接证明某条回复的送达证据。W `U/BotWorkspace.tsx:1264,1324–1339` → `U/BotMessageMemoryPanel.tsx:369–425` → `M/service.ts:1989–1994,2652–2659,3054–3068` → `M/message-memory-graph.ts:47–106,213–245,331–383` → `R/message-memory.cjs:55–120,146–169,310–399`。有本轮定位、工具顺序、写入、依赖、原文版本复核及跨域脱敏。**当时提供、工具查过、写入过、现在补查、被模型实际采用是五件不同的事。** 最后一项无法从系谱推断。
- 完成时压缩定位信息至 32 KiB，广播每事件最多 20 条，内部候选未全部公开。旧数据、截断、撤回或版本失配可能缺证。`R/message-memory.cjs:117–120,310–322`、`M/memory-evidence.ts:90–143`。试查、回复旁的系谱、工作台的校准页有不同入口和证据范围。

## 三、隔离验证结果

本机 i9-14900HX，32 逻辑处理器，约 31.6 GiB 物理内存，Windows x64。使用随包 Node 24.23.0、Electron 43.8.3、解压自工程运行包的 DSH 0.4.0-rc.1、CPU 版 EmbeddingGemma 2（768 维）。检索对照脚本用 4 线程。HTTP 只用回环测试端。运行中有其他本地任务，延迟是一次开发机观测，不作跨机器性能承诺。

### 1. 哪些测试真正到了模型请求

| 实验 | 观测 | 证据上限 |
|---|---|---|
| `verify-bot-memory-context.cjs`、`verify-bot-memory-recall.cjs` | 从指定原仓提交提取，思维区 → RAG → OneRing 选定夹具 5 条消息一致，C 侧 4 条一致。3 篇日记严格 RiverMemo 重启前后通过，2 个命中的排名、分数及语义 RAG 材料与原版一致 | 选定阶段和查询，不含完整原版服务、所有插件和会话形态 |
| `tests/unit/bot-live-diary-native.test.ts:31–85,104–129` | 真实 DSH 收到工具声明、执行本机模型选择的写入、新话题无需补查工具找回，梦境中插入普通聊天和人工批准也通过 | 本地应答按脚本做决定，不能测自然写入率 |
| `benchmark-bot-chat-recall.mjs` 与 `tests/unit/bot-live-chat-recall-benchmark.test.ts:82–118,217–230,319–352,378–475` | 24 篇日记、64 条历史、12 种事实轮换。冷 5/5、热 25/25 的**当前 HTTP 请求记忆区和 RAG 块**含目标。30 轮的受限历史输入、其他消息和过期上下文均无目标。控制性占用同域工作进程时 0/1，问题照常送达 | 先种已索引日记，关闭预热和维护，冷测重建服务/进程但保留 DSH 宿主与 OS 缓存。30 次并非 30 种事实。无外网、无生成时长 |
| `verify-bot-memory-training.cjs`、`…-river-fix.cjs`、`…-geometry.cjs` | 20 篇自动形成可联合查询的图，加一篇达到阈值后 30,143 ms 完成刷新，重启可用。Probe、Search、发布 1、撤销 2、修复与作用域通过，3 个几何样本四轨各有 10 条并返回 V6.1 | 训练达阈值的正例。小库与重建后发布失效另测 |
| `verify-bot-message-memory.cjs`、`benchmark-bot-message-memory.mjs` | 8 个引用、3 篇、1 条依赖、传递阻断和撤回通过。密集图 99 篇、4,096 边，首次 330 ms、再读 108 ms。独立离屏组件 5,000 节点、12,000 边，首视图 26 ms、全图 58 ms、平移帧 P95 17.7 ms、定位 33 ms | 后一项为合成前端负载、按层聚合显示，不含真实工作区取数、用户交互评价 |
| W 记忆相关回归 | 初始副本加截至 09:15:37 的校准页、共享类型和受管代码，建议投影仍为 `457d0c38d9ea`。67 个测试文件 665 项全部通过，无跳过，221.02 秒。包含 ACL、撤回、崩溃、恢复、历史、原生活动、整理、成长、UI 和桥接。前期临时副本缺图标与本地依赖的收集失败已补齐并整批复跑 | 并非全项目所有测试，存在 React act/KaTeX 测试环境告警。C 子代理另在隔离目录跑 8 个测试文件 59/59，Node 22.19，含 DOM 和模拟传输 |

| 时间边界 | 中位数 | P95 |
|---|---:|---:|
| 伙伴首次查询，进程已打开，含嵌入与传输，264 次 | 37.1 ms | 49.3 ms |
| 同条件原版 | 35.3 ms | 46.2 ms |
| 伙伴预编码原生读出 / 原版原生读出 | 9.2 / 9.1 ms | 18.1 / 16.9 ms |
| 伙伴热重复 / 带来源复核热重复 | 11.1 / 13.4 ms | 17.4 / 21.7 ms |
| 聊天冷启动记忆准备 / 发出至本地模型收到 | 3,451 / 3,548 ms | 3,945 / 5,122 ms |
| 聊天热启动记忆准备 / 发出至本地模型收到 | 43 / 114 ms | 69 / 140 ms |

冷样本仅 5 次，P95 即本次最大值。`M/service.ts:2252–2289` 预算热 1.8 秒、冷 4 秒、显式追溯再加 2.5 秒。普通忙碌先等约 200 ms，仍忙则延期。本次占用时约 271 ms 送到模型，未注入目标。4 秒限制适用于记忆准备，不能据此约束整个请求。冷机准备最大值离预算约 55 ms。低配、同时打开多个域、全库训练及长期大库仍需专项实测。

### 2. 检索正确性与普通聊天差距

`tests/fixtures/vcp-recall-benchmark.json`，SHA-256 前缀 `45baebd186d9`，48 篇合成日记，42 道有答案、2 道无答案，正例共 48 个预期来源。区分“至少一个命中”和“全部找齐”。各行的数据装载、命名空间、检索方式不同，不应把差值全归因于某一算法。

| 测试 | 至少命中一个 | 找齐所有来源 | 观察 |
|---|---:|---:|---|
| 原版与伙伴固定 K=3、同索引、同向量模型 | 41/42 | 39/42 | 首位正确 39/42，来源覆盖 45/48，多来源全中 4/6，MRR@3 为 0.9484。q28 全漏，q40、q41 少一个。q43、q44 均返回 3 条。`scripts/benchmark-bot-memory-recall.cjs:108–126,206–216` 逐轮按查询、阶段、图签名、命中 ID 和分数比较，44×4×6 对零差异 |
| 强制 `bot.thread`，正式脚本 | 42/42 | 42/42 | 6/6 多来源，2/2 负例返回空，共 142 个候选，12 次 partial，0 次 degraded，4 次有稀疏候选。P50/P95 为 97/121 ms。含别名、日期、撤回并重开 |
| 首个追加库，单问 `prepareTurn` 与真实意图规则 | 40/42 | 38/42 | 逐篇写入、确认索引、全训。每题独立话题、只有当前用户消息，无聊天摘要模型，不提交回复。按完整原文在当前 RAG 段出现计，覆盖 44/48 个预期来源，44 问共 400 个片段命中，两个负例也有 8/10 段。未跑前台超时或最终答题 |
| 第二个隔离副本，同一单问探针 | 41/42 | 40/42 | 覆盖 46/48 个来源，44 问共 416 个片段命中，两个负例也有 9/10 段。q28 漏掉 n34，q40 也缺 n34 |
| 两个追加库手动调用 `bot.thread` | 均 42/42 | 均 42/42 | 分别 138、140 个候选，两负例都为空。与正式脚本的 142 不同，入库正文时间前缀、流程和运行批次不同。未标注项不一定无关 |

两轮各 44 个原问句都是本地 `asksForMemoryThread` 返回 false，其中包括 6 道更正和 6 道多来源题。并非每题都需要追溯，但 q41 明确要求两版，`M/memory-thread.ts:29–68` 缺少覆盖这一句式的组合。首个库里 q01、q41 只给出 n01 西门七点，缺少 n02 北岸六点和旧约取消。给 q41 前加“请追溯，”后，普通 RAG 仍缺 n02，追溯段补齐 n01、n02，返回 5 条且标为 partial。第二个库的普通 RAG 已经有两版，显式追溯仍能取回两版。

**稳定复现的是路由和漏证风险。** 两库的 q28 与 q40 都漏掉同一篇湖畔合唱团日记 n34。q41 只在首库漏掉更正。两次都重新写入、索引和训练，探针、基准题及核心服务文件一致，未固定入库时间和生成图，不能把差异归因于某次界面改动或特定随机因素。将两库混为单一百分比也会掩盖差异。被动检索遗漏后能否靠模型主动补查，仍依赖模型。

## 四、缺口、复现和验收

下面按对用户的风险排序。P0 建议在扩大使用前处理，P1 优先进入下一次记忆修复，P2 用于降低日常摩擦。验收数字是建议门槛。

### P0-1　切换连接后，摘要仍走旧端

新建两个 `127.0.0.1` 测试端 A、B。A 下打开私聊并等 `isWarm && !isBusy`，两个端均无请求。把测试配置改到 B，调用生产的 `configurationChanged()`，首次发送只在此时生成的标记。真实 DSH 用 B 的 `/chat/completions` 发流式请求，B 收到新问题。旧端 A 随后收到一次 `/v1/chat/completions` 非流式 OneRingMemo 请求，同时包含新问题和新回复。记忆的配置 getter 全程只读取过 A。测试直接控制配置 getter，未操作真实设置页或凭据存储。

**依据。** `src/main/index.ts:2269–2289,2333–2335,6201–6206` 的保存、激活、删除通知 → `M/service.ts:383` 只重置操作状态。`M/memory-service.ts:323–339,375–387` 以伙伴及受众命中旧进程即返回，聊天配置只在新建时取值。`R/worker.cjs:19–35,270–284` 创建路由，`R/runtime.cjs:235–242` 开启自动摘要。正常聊天与摘要可走两个配置。仅证实本机模拟切换，不代表发生过真实外发。

**修复和验收。** 为聊天配置、凭据和开关维护递增版本。切换时同步拒绝旧版本的新外发，取消或隔离在途摘要，更新或重建已预热及创建中的进程。保留本地日记和索引。A→B、删除 A、移除密钥、同 URL 换账号、切换时生成摘要五组测试中，切换后新正文到旧连接的请求数应为 **0**。同步检查时间线及折叠摘要，不能只重置主聊天。

### P0-2　模型可以把只读提问变成遗忘

新私聊只有 1 篇已索引的合成日记。用户问“我之前给你的牌子上写的是什么？”让回环模型在真实 DSH 中依次选择已公布的 `companion_guide(topic=organize) → memory_list → memory_note → memory_forget`，按已出现的日记 ID 调用。测试没有批准删除。可读日记从 1 变 0，回复状态 cancelled。没有人为绕过主进程或 DSH 工具注册。模拟的是模型选择错误，并未测量此错误的发生概率，也不表示物理删除了全部原始聊天。

**依据。** `M/tools.ts:117` 用说明文字要求明确意图。`M/capability-guide.ts:82–83` 按指南开放工具。`M/service.ts:3427–3434,4377–4381` 检查域和动作预算，先 `await this.forget(...)` 再 `confirmMemoryForget`，后者记录结果。此处缺少与目标、版本和影响范围绑定的用户确认。

**修复和验收。** 把模型请求转成可预览的遗忘申请，宿主显示当前受众、原文摘要和派生影响。确认凭证单次有效，绑定日记 ID、checksum、受众、来源修订和操作类型。误调、取消、过期、版本变化、跨域及重放均须保持数据不变。明确批准后只执行一次，并能从工作台查到结果。

### P1-1　日期范围和“不读日记”没有约束所有通道

在同一域写入 5 月 3 日南门、5 月 24 日改到北门、5 月 28 日仙人掌。问“只看 2026-05-01 到 2026-05-07 的日记，追溯一下观鸟活动的集合地点怎么变化？”真实 DSH 的当前 HTTP 记忆区里，追溯段只有南门，普通 RAG 段有三篇。问“请不要查阅我的日记，只帮我计算 6+8 的结果。”和无关天气问题，也见三篇。测试同时比对本次消息 ID 和完整序列化上下文，排除了其他历史消息中的同名内容。

`M/memory-thread.ts:29–68` 的否定词和日期只影响扩查，`M/memory-service.ts:512–534,569–575` 在扩查前已经取完普通 RAG。B `Plugin/RAGDiaryPlugin/RAGDiaryPlugin.js:1176–1178,3383–3390,3648–3664,4384–4422` 的 `::Time` 还可能补近期片段。这是**同一受众内部**的使用范围问题。现有文档也写明限制只作用于指定查询。

建议新增清楚可见的“本轮不用长期记忆”和“仅看此范围”。在任何插件运行前统一执行，覆盖日记、历史摘要、盘点、追溯、后续工具及重试。另行说明当前话题已有对话如何保留。验收直接断言聊天及派生模型请求中禁止的标记均为零。日期不合法时明确提示，避免静默放宽。

### P1-2　自动触发漏掉版本问题，强制追溯又混入同名异事

除第三节 q41 外，另建 8 篇跨日库。甲组《灯塔》桌游 3 篇，乙组同名摄影 2 篇，电影、读书会、电子版 3 篇。甲组从南门改到书店，最后用林队、原型试玩等线索确认咖啡馆。全训后问甲组地点变更，返回 8 篇，3 篇目标全中，按此题定义的候选精确率 **3/8**。问不存在的丙组、《北极星》或从未记过的报名费也各返回全部 8 篇，`partial:center-cap`、非降级。限 4 月 6–8 日返回 A2、B2、A3，日期正确，主体仍混，状态 complete。

`R/memory-thread.cjs:155–160,174–204` 允许标签、标题、别名及父路径促成二元纳入。`scripts/verify-bot-memory-thread.cjs:38–56` 主要检验预期来源齐全和两个负例，不处罚正例中的所有噪声。建议识别“最初和最终、两版、哪项作废”等，分离实体、参与者、事项与所问属性，把弱关联留在“线索”层。验收 q41 原句自动带两版，甲组主证据留 3 篇且不混乙组，三道困难负例明确缺证。单列找齐率、主证据精确率、无证据误报率和最终答对率。

### P1-3　新库有索引，未必已经使用联合检索

首篇日记 `indexed` 后普通预处理能读到正文，状态却是 `compatible=true, nodes=0, edges=0`，Geometry 返回 `RF_NO_WARPED_POOL`。即使请求 `fallback:'none'`，本次读到 `engine:'rivermemo', riverMemoUsed:true, nativeJointQueryUsed:false, artifactSig:null, fallbackReason:null`，首分约 −4.31。另一库只给三篇日记各一个标签，分别为青鹭湾、青鹭湾、白塔书店，手动全训失败在 `warped-tags`。重启后任务显示 idle，图仍为空。追溯能找到两篇目标，并正确标 `degraded=true`。

B `Plugin/RAGDiaryPlugin/ContextBridge.js:173–207` 内层传 `fallbackToLegacy:true`，成功返回分支固定标 River。B `KnowledgeBaseManager.js:2982–3076` 和 W `R/runtime.cjs:145–158` 可回退。B `rust-vexus-lite/src/warped_tag_field.rs:178–198` 要求满足残差、向量、入流等条件的标签。普通 RAG 在 `RAGDiaryPlugin.js:3347` 有独立的降级标记。不能由此泛称每个 UI 都错报。

建议返回“原文已保存、片段已索引、向量可用、图已就绪、实际引擎、回退原因”并持久化最近失败。严格无回退模式在联合读出未使用时给结构化失败。单篇、无共现、故障、重启、充分共现五类测试须能区分，等待更多共现时避免循环全训。

### P1-4　新日记触发重训后，发布代还在，补丁已不参与查询

沿用 `scripts/verify-bot-memory-river-fix.cjs` 的 3 篇游戏日记，对“游戏音效设计”创建 4 条关系声明，包括“工作 → 游戏 [1.5]”与“工作 → 游戏音效设计 [-1]”。执行 Refresh(fill)、Compare、确认 Apply，再加 `verify-bot-memory-training.cjs` 的苇塘调查日记并同步。三次建库分别在 30,689、30,726、30,744 ms 记录到 threshold-rebuild 完成。以下为更新校准适配器后的复测。

| 时刻 | 发布代 | 图节点 | 生效证据 |
|---|---:|---:|---|
| 训练后 | 0 | 10 | sample-1 首位 |
| Apply 后 | 1 | 10 | sample-0 首位，sample-1 的门控从 1 变 0 |
| 无关新增触发重建及重启 | 1 | 16 | activeCandidate 还在，baseMismatch=true、state=pending、diff 各项为 0，门控回 1，sample-1 重返首位，Train 返回 RF_ACTIVE_RELEASE |
| 再验证并发布 | 2 | 16 | 门控回 0，sample-0 再次首位 |

B `rust-vexus-lite/src/riverfix/release.rs:23–35` 按 `bound==base` 过滤补丁，防止不兼容的旧图修正污染新图。`TagMemoEngine.js:297–302,463–480` 自动重建和管理端全训的处理不同。W `R/river-fix.cjs:110–139,235–248,339–346` 保存任务和发布信息。`U/BotMemoryRiverFix.tsx` 的 `baseMismatch` 当时为“底层索引已变化”。这里的风险是用户把“已有发布”当成“仍生效”。普通被动召回还会补近期材料，主动首位变化不能外推为所有首条注入必变。

建议显式列出“已发布但当前图未加载”，显示签名、上次成功验证和重新比较入口。保留草稿、重跑原问题和无关对照，用户确认后再发布。禁止无提示自动重发。验收覆盖重建、重启、旧票据拒绝、重新发布、撤销全周期，状态与实际命中、门控对应。

### P1-5　同域复述可能保留，另一个无关回合的系谱却可能丢失

1. 真实 `BotService.handle(message.send)`、回环工具、索引、历史投影和 `memory.forget`，仅替换脑的选工具行为。让新回合显式 `memory_note` 读取源 A，再复述并 `memory_write` 写 B。群→授权私聊对照组忘记群源后，私聊新日记、DeepMemo 投影及语义命中消失，原始聊天仍留存。同一私聊组忘记 A 后，B 和复述回复仍能检索。直接写入 `derivedNoteIds:[A]` 的对照能级联。`M/agent-memory-scope.ts:143–153`、`M/service.ts:3210–3228,4329–4336`、`M/store.ts:1257–1285` 和 `M/experience-journal.ts:269–272` 显示跨域桥、普通写入与经历回顾的来源记录不同。未证明模型会主动复制所有读取内容。
2. 完成回合 A 有 2 个引用、2 篇来源，随后才写入无关 B。忘记 B 后，A 的 `messageMemory` 从 ready 变 unavailable、0 引用，原来两篇仍 indexed。`R/bot-host.cjs:438–446` 整域重置 OneRing 并执行无 WHERE 的 `UPDATE requests`。`R/message-memory.cjs:146–169,310–321` 因而失去定位。不是所有原始历史、写入记录都被删除。

建议为直接引用、明确读后派生、工具证据与回复保存可校验依赖。对明确依赖做定向失效，未知依赖保守隐藏，不能把所有相似片段都算成父源。验收要成对检查“相关副本不可再用”和“无关引用仍可核验”，包括重启、缓存、历史投影、系谱、成长和下轮模型输入。

### P1-6　打开的试查页面可能继续展示已撤回内容

真实 React 工作台组件、合成 API 与模拟事件。先显示一条脉络并载入最近记录，然后将 API 的记录清空，同一会话同一伙伴依次广播 `memory-invalidated`、`changed`。右侧仍显示旧命中，点击缓存记录可以直接重显旧摘录。手动刷新后列表变空，右侧摘录仍在。`M/service.ts:2123–2129,2187,2207–2211` 发失效，`U/BotMemoryWorkspace.tsx:275–298,692–718,738` 的试查状态没有同等处理，`U/BotMessageMemoryPanel.tsx:369–375` 有同域重置。实验只证明组件的可见残留，未证明真实跨窗口传输、数据库失删或模型再次读取。

验收同域编辑、整理、遗忘、跨窗口撤回后立即清除命中、最近记录与详情，旧请求迟到不得覆盖，另一域不受影响。测试覆盖先发请求、后撤回、最后成功返回的顺序。

### P2　工作台可用性、断网降级及升级边界

- **草稿与跳转。** 勾选两篇 → 整理 → 写草稿 → 点原文 → 再点整理。实测正文为空、提交禁用、确认次数 0，期间只有目录和读取请求。脉络命中内无直达原文的操作，来源编号也不能靠正文过滤直接定位。`U/BotMemoryWorkspace.tsx:355–371,447–451,519–542,645–690`、`R/journal-page.cjs:59–70`。聊天系谱另有原文入口，勿混淆。建议把预览和编辑状态拆开，按受众及版本保存草稿，切换确认、版本冲突提示、命中一键核验，失效来源不得打开旧文。
- **原话降级。** 冷开时令 `embedding()` 在解析配置阶段抛错，`workspaceCatalog` 成功，`appendHistory`、DeepMemo、系谱均报 `MEMORY_PROVIDER_UNAVAILABLE`。`M/memory-service.ts:321–341,369–398` 的 sourceOnly 仍在创建时取配置。已有有效配置但端口不可达是另一种情况。建议只读原话、原文与撤回校验独立于向量服务，分别测配置失败、服务不可达、模型签名改变和待修复墓碑。失去授权校验时仍要拒绝。
- **升级。** `M/memory-generation.ts:7–10,109–115,128–139` 初始化新目录并清退旧 `memory`、捕获计划和结果，`M/store.ts:428` 与 `memory-session-migration.ts:39–82` 处理旧证据会话。`R/workspace.cjs:62–106,122–131` 仅对受管、已知旧签名的运行副本自动升级。没有证据说明旧日记一律无损迁移。建议升级前展示清退范围、可导出项、条数和失败恢复方案，以合成旧库验证可恢复性。未对用户资料执行升级。

## 五、复跑指南与发布验收

### 建立隔离环境

本次使用工程内已准备的依赖和离线资源。新建短路径临时目录，复制**实际工作树**的 `src`、`resources/{vcp-memory,dsh-bridge,embedding-models}`、受管 Node、`tests/{unit,fixtures,helpers}`、`scripts`、`assets/icons`、配置及锁文件、本地依赖和 `.tools/bot-memory-release/vcp-memory`。跳过仓库元数据与缓存。还原 `vendor/soullink-emotion/{engine,live2d-pixi}` 两个本地依赖到副本。校验 `.tools/dsh-runtime-release/dsh-runtime/manifest.json` 中 archiveSha256 后将本地 `runtime.7z` 解到临时区。把 TEMP、TMP、HOME、USERPROFILE、APPDATA、LOCALAPPDATA 都指向临时区，屏蔽外部代理，只用测试回环端。不要运行真实配置、在线模型或 live 客户端脚本。

交付的临时复现包 `vcp-memory-audit-repro.zip` 只含合成探针、结果摘要和离线准备脚本，不含依赖、模型、用户库或真实配置。解压到仓库外后，Windows 下运行 `python run.py <WorldlineBox绝对路径>` 会另建副本。`--only wire` 只复核两项 P0 与日期、拒用场景，`--only suite` 只跑项目回归。观察探针成功退出代表实验运行完毕，是否修好要看输出值。默认五组在第二个新副本复核，前四组直接跑完。最后的 UI 探针首次没找到 jsdom，修正脚本对随包依赖的搜索路径后，单独重跑该组成功。两项 P0、范围问题、重训失效及 UI 残留均复现。`observed/passive.json` 和 `observed/repeat/passive.json` 分别保存两轮逐题证据。临时包可独立留存，下面保留不依赖包的项目验证方法。

### 项目现有脚本

仅在上述独立副本的根目录执行。预先将 `$vcp` 指向原版检出的父目录，将 `$program` 设为刚解出的临时 `program` 目录。两个原仓只供 Git 读取。`stage` 仅在隔离副本内运行，依赖不全时先准备匹配的离线依赖。

```powershell
$env:GIT_OPTIONAL_LOCKS = '0'
$env:NPM_CONFIG_OFFLINE = 'true'
$env:WORLDLINEBOX_VCP_TOOLBOX = Join-Path $vcp 'VCPToolBox'
$env:WORLDLINEBOX_VCP_CHAT = Join-Path $vcp 'VCPChat'
$env:WORLDLINEBOX_BOT_DSH_PROGRAM = $program
$node = (Resolve-Path 'resources/portable-tools/win32-x64/node/node.exe').Path
$env:WORLDLINEBOX_BOT_NODE = $node
& $node scripts/stage-bot-memory.mjs
& $node scripts/verify-bot-memory.mjs
foreach ($name in 'memory-context','memory-recall','memory-thread','memory-training','memory-river-fix','memory-geometry','message-memory') {
    & $node "scripts/verify-bot-$name.cjs"
    if ($LASTEXITCODE -ne 0) { throw "Failed $name" }
}
& $node scripts/benchmark-bot-memory-recall.cjs
& $node scripts/benchmark-bot-chat-recall.mjs --program="$program" --notes=24 --history=64 --cold=5 --hot=25
& $node scripts/benchmark-bot-message-memory.mjs "$env:TEMP/panel"
$cases = 'tests/unit/bot-memory- tests/unit/bot-message-memory-entry tests/unit/bot-agent-memory- tests/unit/bot-persona-growth tests/unit/bot-live-diary-native tests/unit/bot-presence-live-memory-native tests/unit/bot-presence-vcp-native tests/unit/dsh-bridge-session tests/unit/dsh-topic-compaction tests/unit/bot-experience- tests/unit/bot-persona-reflection tests/unit/bot-history-projection tests/unit/bot-maintenance- tests/unit/vcp-embedding-gateway'.Split(' ')
& $node scripts/run-vitest-with-electron.mjs run @cases --maxWorkers=2
```

需要 `ELECTRON_RUN_AS_NODE` 的主进程测试通过项目包装器启动。根依赖 SQLite 和记忆进程 SQLite 在这台机器上分属 ABI 148 和 137。避免直接用普通 Node 载入 Electron 的二进制。临时项目不含同级 `../vcp/.git`，故个别依赖该相对路径的额外断言不自动触发。另行执行了全量清单与 Git blob 比对，并单独确认 DailyNoteManager 文件与 `git show` 字节相等。

C 侧 59 个用例由前端子代理在独立源码副本、锁文件匹配的离线依赖下运行。使用 `node --test`，文件为 `tests/memoLab.test.js`、`memo-thread.test.js`、`deepmemo-central-adapter.test.js`、`context-compaction-state.test.mjs`、`memory-protocol-projection.test.js`、`topic-memo-archive.test.cjs`、`topic-memo-bookmarks.test.cjs`、`floor-projection.test.mjs`。

### 追加实验的读法

| 复现包中的入口 | 判定依据 |
|---|---|
| `wire/audit-route.test.ts` | 两个回环端记录配置加载及是否命中新标记。修复后旧端不能出现新标记，允许新端执行或明确停用摘要 |
| `wire/audit-misfire.test.ts` | 新建受管库，先种一篇合成记录，模拟错误工具选择。修复后未确认时条数应保持 1 |
| `wire/audit-probe.test.ts` | 3 篇、64 条历史，按服务送入的整段上下文和当前 messageId 匹配模型请求，分块检查期内、期外、无关标记 |
| `probes/sweep.cjs`、`collision.cjs` | 单问 44 题加显式追溯 q41，另有同名错主体、错属性和日期夹具。用 `receipts[0].state` 验证索引，分别查自动路由、RAG、完整上下文和强制追溯 |
| `probes/cold.cjs`、`sparse.cjs`、`refresh.cjs` | 新库少标签、训练与重启、补丁生效到重训失效再发布。检查联合标志、实际图、排名、门控和版本 |
| `probes/main.cjs` 后接 `graph.cjs`，另跑 `flow.cjs` | 前两者共享同一临时合成库。第三个使用真实主进程工具回调与本地 Node 版 SQLite，脑替换为固定行为，比较同域和跨域复制后的撤回 |
| `probes/harness3.cjs` | jsdom 中的实际工作台、文字输入与诊断组件，合成响应，替换其他页面和外观组件。检验草稿、原文入口、失效通知和迟到内容，不代表真实桌面全流程 |

### 建议的验收顺序

1. 先把连接切换和误遗忘做成强制回归。旧端新正文次数必须为零，未确认操作造成的日记变化必须为零。同步检查同一受众的禁用与日期边界。
2. 以 q41 和同名活动作为日常召回门槛。将正确率、全来源覆盖、错误主体混入、缺证误报、回退率、冷机错过率分别记录。系统应能解释“还没写、已存待索引、图未就绪、这轮没来得及取、取到了但证据不足”。
3. 再验重训、撤回、历史回放和 UI。发布校准之后添加无关日记、重启、重新验证、撤销，图与状态必须相符。遗忘后相关派生消失、无关系谱保留，旧试查内容立即失效。
4. 上线质量仍需另做经授权的盲评。用新编合成对话做写入意愿、跨日更正、否定、缺证、跨域、长文中段及多轮补查，逐条记录实际请求、回答、来源和延迟。不同机器、已打包应用、其他平台、真实用户长期满意度、实际外部 Jev/重排收益和夜间运行均未在本次验证。没有根据给出“移植完成百分比”或真实用户准确率。
