# 伙伴怎样接手一个没做完的项目

**Orca、DeepSeek Harness 与 WorldlineBox 源码调研 · 2026-12-30**

**建议保留 DSH 作为伙伴内核，优先复用它的外部子智能体。把研发投入放在项目交接和验收上。** DSH 已经能把独立任务交给 Codex 或 Claude Code。要在执行者掉线、用尽额度或换人之后继续交付，盒子还得独立记住用户要什么、现场有什么、谁获准继续、什么算完成。

| 想实现的体验 | 现有能力 | 盒子需要补什么 |
| --- | --- | --- |
| 伙伴请 Codex 改文件，请 Claude 复核，再向我交付 | DSH 有两个官方可选组合包，盒子有伙伴分工和回传 | 验证当前实例的工具可见性、授权、工作目录和产物核对 |
| 优先使用本机已经装好的 CLI 和登录状态 | DSH 的实验工具 `subagent_oar` 可在配置的运行时之间选择 | 另行组合到目标实例，显式限定权限，检查本机 CLI 版本和终止行为 |
| Codex 做到一半，交给 Claude 或 Gemini 接着做 | Orca 支持选择其他 Agent 开新会话，也能对失败的同一任务重新派工 | 保存进度、确认旧执行停止、同一项目开新尝试、拒绝过期回报 |
| 换掉日常负责这个项目的伙伴 | Orca 的事项可以改负责人，保留评论与关联 | 将负责人、执行者、原交付对象分开 |
| 把任意 CLI 变成带历史、审批和用量面板的常驻伙伴 | Orca 对这些能力做了大量专门适配 | 暂缓。先向支持 ACP 的程序开放有限的一次性委托 |

调研以本地 Orca `5b7f74c2085f`、DSH `29eacede0b60`、WorldlineBox `6297d7f8` 加当前工作区为准。DSH 与盒子 [Windows 内核验收记录](dsh-0.4.0-rc.2-acceptance.md#L3) 中的 `0.4.0-rc.2` 一致。下文跨仓库链接按三个目录平级编写。结尾列出实际运行过的检查和仍待验证的部分。

## 一、Orca 怎样把一个项目交出去

Orca 把不同厂商的 Agent 接到自己的 [运行时](../../../orca/docs/ARCHITECTURE.md#L5)。各方可以通过 Orca CLI 和消息系统协作。接手者依靠工作目录、记录和任务说明恢复进度，无需读取另一家私有的会话数据库。它把几种容易混淆的动作分得很清楚。

| 用户意图 | Orca 做法 | 谁对结果负责 |
| --- | --- | --- |
| 帮我看一下这个方案 | `question`，按消息 ID 回答，可指定会话 | 原负责人 |
| 这件事交给你处理 | `handoff`，可另开会话，也可以关联事项 | 接收方按消息办理。要正式改变归属，另做事项改派 |
| 只是记一条进展 | 对关联事项写 `status` 或评论，通常不唤醒 Bot | 负责人不变，避免伙伴互相唤醒 |
| 以后由你跟这个项目 | 在同一主机上改派打开的 `Item`，保留状态、评论和链接。交给 Bot 会唤醒它，交给用户不会 | 新负责人，临时 worker 不能成为事项负责人 |
| 请安排执行者，做好后回来报告 | 协调者启动受监督的 worker，给出任务、工作区和回报要求 | worker 负责本次尝试，协调者对最终交付负责 |

依据见 [Bot 通信约定](../../../orca/src/cli/skills/guides/orca-cli/references/takeover.md#L59)、[事项改派校验](../../../orca/src/main/runtime/rpc/methods/bots/items/bots-items.ts#L243) 与 [Orca Bot 操作说明](https://orca.dev/docs/bots#reassign-an-item)。消息类型表达意图，事项改派才有持久的归属变更。二者在产品里应该有不同按钮。

### 1. 接手现有工作区

[Orca 的接手指南](../../../orca/src/cli/skills/guides/orca-cli/references/takeover.md#L7) 有一套很实用的流程。取得用户同意后，把 Git 工作树挂到 Bot 名下。这个管理动作仅支持 Git 工作树，普通文件夹不适用。原 Agent 在线就发问题，请它交代最近的用户要求、已做决定、已完成或被替代的工作、未决事项、长期约束、最后确认时间与不确定性。**原 Agent 已离线也能接手**，此时查提交和 PR，再在原工作区启动新 worker。这里的问法属于指南，系统没有强制原 Agent 填完表才能切换。

对盒子最有价值的是“原执行者已无法回答”这条路径。额度耗尽时，再要求它先写总结常常来不及。项目目标和检查点应在执行中持续保存，文件、版本记录与外部回执可独立核验。

### 2. 把目标、任务和执行次数分开

Orca 的 [编排功能](https://orca.dev/docs/cli/orchestration) 在查阅版本的 [文档](../../../orca/docs/site/content/docs/cli/orchestration.mdx#L13) 中标为实验性。`Item` 是用户追踪的事项，可写完成标准、关联多个执行记录与 PR。`Run` 提供一组任务的范围和协调者收件箱。`Task` 描述要做的事和依赖。`Dispatch` 是一次具体派工。几者通过引用相连，无须强制一一对应。

- **拆分**。协调者检查哪些任务依赖已满足，选择执行者和工作区。可复用运行中的终端，也可新建子工作树或发往配对主机。两个会改相同文件的执行者应分开工作。[协调循环](../../../orca/src/cli/skills/guides/orchestration/references/coordinator-loop.md#L3)
- **派工**。系统把任务编号、派工编号、提问和报告方式注入任务说明。开始派工时先记住来自哪个会话，避免新消息到来后把结果交错人。[来源记录](../../../orca/src/main/bots/work/bot-work-start.ts#L7) · [worker 指令](../../../orca/src/main/runtime/orchestration/workers/launch/worker-dispatch-preamble.ts#L151)
- **等待决定**。需要协调者裁决可开决策门，需要用户拍板可把事项置为 `Needs you` 并列选项。等外部 CI、额度恢复等才用 `Waiting`，写清何时再检查。工作进度更新支持按版本校验。[事项操作约定](../../../orca/src/cli/skills/guides/orca-cli/references/items.md#L13)
- **结算**。回报 `worker_done` 携带 `taskId + dispatchId`。数据库事务核对归属、识别重复报告，拒绝无效、冲突或过期的尝试。执行者可以提交摘要和报告路径。[回报处理](../../../orca/src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts#L65)
- **验收**。worker 成功只说明它做完指定工作，审查发现严重缺陷也可算成功。关闭事项前 Orca 会检查关联 PR、活跃执行者和等待条件，强制关闭要给原因。项目要求仍由负责人核对，系统没有自动证明代码正确、文件合格或可直接合并。[报告含义](../../../orca/src/main/runtime/orchestration/workers/launch/worker-dispatch-preamble.ts#L169) · [关单检查](../../../orca/src/main/bots/items/bot-item-close-guard.ts#L135)

### 3. 失败后换人，保留任务

下面是按 [恢复指南](../../../orca/src/cli/skills/guides/orchestration/references/recovery-and-cleanup.md#L3) 改写的命令示意。前提是已确认原尝试失败或停止，用户没有取消任务，目标工作区仍可用。

```sh
orca orchestration worker-start --task <原任务ID> --retry-of <原派工ID> --worktree <原工作区> --agent claude
```

这里沿用任务 ID，新派工有自己的 ID。重新传 `--spec` 会新建任务。指南建议明确写工作区，当前 [本地重试实现](../../../orca/src/main/runtime/rpc/methods/orchestration/worker/start/worker-retry-launch-defaults.ts#L84) 在条件满足时还会从上一次记录补出工作区。换到不同 Agent 时不继承旧模型和推理强度。跨机器要另外解决文件可见性，远端能收到任务并不意味着本地未提交的改动也已过去。

## 二、Codex 额度用尽后，能不能换 Claude 或 Gemini

**可以由用户选择接手者，前提是目标 Agent 在运行主机上可用且已授权。** 在本次查阅的限额处理路径中，没有找到可普遍启用的“Codex 用尽后自动依次切到 Claude、Gemini”的策略。以下三条路径解决不同问题。

| 路径 | 触发和行为 |
| --- | --- |
| 等本账号恢复 | Claude 或 Codex 结构化聊天遇到可识别的限制且知道重置时间时，符合设置和会话状态才会自动续发。若一个事项的活跃 worker 全部受限，可显示等待及最近恢复时间。[聊天说明](https://orca.dev/docs/agents/native-chat) · [事项等待逻辑](../../../orca/src/main/bots/items/bot-item-usage-limit-wait.ts#L1) |
| 同产品切账号 | 具备相应配置和可用备用账号时，可在支持的产品内切换。Codex 账号轮换仍跑 Codex。[账号切换范围](../../../orca/src/shared/agent-accounts/automatic-switch-providers.ts#L2) · [Codex 账号说明](https://orca.dev/docs/agents/codex-hot-swap) |
| 跨产品接手 | 用户通过交接入口选择 Agent 和上下文，启动新的原生会话。在受监督的派工中，协调者也可待旧尝试结算后，指定另一 Agent 重试原任务。[交接说明](https://orca.dev/docs/agents/codex#hand-off-to-another-agent) · [额度卡片动作](../../../orca/src/renderer/src/components/native-chat/usage/NativeChatUsageLimitActions.tsx#L242) |

### 交接时实际带走什么

1. [Codex 限额识别](../../../orca/src/main/codex/structured/catalog/codex-usage-limits.ts#L123) 能处理 `usageLimitExceeded` 和重置时间。额度卡片启动的交接会排除预期进程名相同的启动方式，避免换个入口仍用同一 CLI。这一判断不能证明另一家还有余额。[候选过滤](../../../orca/src/renderer/src/components/agent-session-continuation/agent-session-continuation-selection.ts#L7)
2. 聊天端请求与当前会话对应的记录，过期请求不能覆盖新状态。可退回当前可见消息构建摘录。[会话上下文](../../../orca/src/main/native-chat/agent-session-wire/recovery/structured-agent-session-continuation-context.ts#L99) · [界面回退](../../../orca/src/renderer/src/components/native-chat/pane/routing/native-chat-session-context.ts#L16)
3. 快速摘录优先保留最初需求和最近问答，跳过推理块，限制每条消息、工具输入输出和总长度。该路径的 [总预算](../../../orca/src/shared/agent-session/requests/agent-session-context-budget.ts#L3) 是 36,000 个 UTF-16 代码单元，不能换算成等量 token。[摘录算法](../../../orca/src/shared/native-chat/transcript/agent-session-handoff-context.ts#L17)
4. 新 Agent 收到来源、目录、最近状态、摘录或快照路径。交接提示要求把旧记录当历史资料，对照 Git 和真实文件，只继续未完成部分。**快速模式也可能附上快照路径**，完整模式要求先读快照，无路径时不可用。过大的记录仍可能截断。提示中的只读要求不能替代访问控制。[交接提示生成](../../../orca/src/shared/agent-session/conversation-context/agent-session-continuation.ts#L79)
5. 原终端通常保留。额度交接在新会话启动和消息投递达到一定条件后，会尝试取消旧轮次的自动续跑。投递结果为“未确认”时也可能发取消请求，取消失败只记录警告。因此仍存在两边重复执行或两边都没继续的风险。[启动与取消次序](../../../orca/src/renderer/src/lib/agent-session/launch/continuation/launch-agent-session-continuation.ts#L213)

**另外两种看起来像“原地接着聊”的体验**也值得区分。[同一聊天内切换提供方](../../../orca/src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts#L103) 保留 Orca 的逻辑聊天，准备交接上下文并过滤目标不支持的选项。[Bot 主会话替换](../../../orca/src/main/bots/workspaces/bot-home-lifecycle.ts#L180) 还会检查新旧会话归属、可见性与工作区，符合条件才处理排队消息及相关 Run，并可更新默认 Agent。两者都不能把 Codex 内部线程、未结工具调用或授权直接移入 Claude。

## 三、为什么 Orca 的 Bot 适合长期负责工作

- **创建有明确授权边界**。用户可创建、从模板或分享内容导入。Bot 可以发起 `bot create --offer` 提案，用户从卡片确认创建。当前目录统计到 24 个内置模板，模板可附带技能、默认关闭的日程及建议连接项。[创建入口](../../../orca/src/main/runtime/rpc/methods/bots/roster/bots-create.ts#L44) · [模板目录](../../../orca/src/shared/bots/bot-template-catalog/) · [模板安装](../../../orca/src/main/bots/create/bot-template-create.ts#L24)
- **身份独立于执行者**。Bot 有自己的 ID、默认 Agent、工作区、行为规则、记忆及可用技能。`SOUL.md` 放职责，`MEMORY.md` 和 `memory/` 保存事实，`bot.json` 由宿主管理。具体进度放在事项与执行记录里。用户能换执行者而保留同一个协作对象。[Bot 目录](../../../orca/src/main/bots/workspaces/bot-home.ts#L217) · [切换同步](../../../orca/src/main/bots/chats/bot-provider-switch-sync.ts#L61)
- **长期工作有入口和出口**。消息、日程和外部事件可以触发工作，事项记录原始线程、验收条件、卡点及交付链接。需要人决定时有专门入口。盒子可以为创建伙伴增加“能使用哪些执行者、允许发出哪些资料、对什么交付负责”的模板预览，保留现有人格、形象、关系和记忆。[Orca Bots](https://orca.dev/docs/bots) · [盒子创建工具](../../src/main/companion-bot/tools.ts#L70)

## 四、DSH 提供的三条委托路线

与描述最吻合的实验功能是 **`subagent_oar`**。它与另外两个按需安装的官方子智能体、通用 ACP 提供方都能接受委派。另有 [Codex Hooks](../../../deepseek-harness/packages/experimental/hooks-codex/README.zh.md#L12) 和 [Claude Code Hooks](../../../deepseek-harness/packages/experimental/hooks-claude-code/README.zh.md#L12) 负责复用钩子，单独启用这些钩子不会启动相应编程助手。

### 1. 实验性 OAR，直接用本机 CLI

[实验提供方](../../../deepseek-harness/packages/experimental/subagent-oar/src/index.ts#L59) `@deepseek-ai/dsh-experimental-subagent-oar` 在构建时嵌入打过补丁的 `@botiverse/oar@0.67.0`。用户无需安装 OAR CLI，但目标 Codex 或 Claude Code 要已安装、可发现，并配置好自己的认证。每种运行时分别配置提供方名称、模型、推理强度、启动参数、环境和超时。

[选择工具](../../../deepseek-harness/packages/experimental/tool-subagent-oar/src/index.ts#L82) `@deepseek-ai/dsh-experimental-tool-subagent-oar` 暴露 `subagent_oar`。模型只能选预设别名，提交描述、独立文本任务和可选名称。工具先返回接受记录，完成通知稍后交给父级。执行者有自己的上下文，无法直接看到伙伴的对话。原生运行时可保留自己的记录，DSH 这里没有继续对话、逐步进度或回滚接口。[执行过程](../../../deepseek-harness/packages/experimental/subagent-oar/src/run.ts#L291) · [官方工具说明](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/experimental/tool-subagent-oar/README.zh.md)

**这个版本的 OAR 注册表有七项**，分别为 `codex`、`claude`、`antigravity`、`grok`、`kimi`、`opencode`、`pi`。上游提供原生端到端用例的是前两个，且相关测试需要显式启用。Gemini CLI 与 DSH 不在该版 OAR 默认清单，Antigravity 不能视为 Gemini CLI。未知运行时在注册时失败。不能随意给 OAR 填一个新命令就期待它工作。[运行时清单](../../../deepseek-harness/packages/experimental/subagent-oar/README.zh.md#L93) · [原生测试条件](../../../deepseek-harness/packages/experimental/subagent-oar/tests/native.e2e.ts#L16)

**Claude 权限模式需要显式配置。** 该版本省略这个参数时，会沿用 OAR 跳过权限检查的默认行为。DSH 加了 [专门补丁](../../../deepseek-harness/patches/@botiverse__oar@0.67.0.patch#L13)，示例明确指定 `dontAsk` 和关闭交互提示。Codex 示例指定工作区写入沙箱。两者都不把原生审批送回 DSH，启动过程还不受轮次超时保护。子进程清理由 OAR 管理，不能假设盒子的权限、目录和取消策略自动覆盖全部子进程。[该版本限制](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/experimental/subagent-oar/README.zh.md#known-limitations-and-deferred-work)

**选择工具可以与 OAR 运行时分开。** 它按名称查询 `ctx.subagents`，只接受独立、不可继续的提供方。从接口看可把专用 Codex、专用 Claude Code、另配的 Gemini ACP 放在同一个选择入口。此次用模拟注册表验证了路由。生产里可先直接使用两个原生工具，避免在同一实例给模型重复暴露多个等价入口。

### 2. 官方专用组合包，建议先验证这一条

DSH 把以下两项列入 [官方按需安装清单](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/util/official-bundles/src/bundles.ts#L90)。它们各自带匹配版本的运行时，依赖本产品原生认证和设置。系统已经装好的 CLI 版本并不决定它们使用的版本，缺少平台载荷时也不会自动退回 PATH。

| 组合包和工具 | 实际执行 | 返回边界 |
| --- | --- | --- |
| [`dsh-subagent-codex`](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/subagent/subagent-codex/README.zh.md) · `subagent_codex` | 固定 [`@openai/codex 0.153.4`](../../../deepseek-harness/packages/subagent/subagent-codex/package.json#L55)，启动 `app-server --stdio`，临时线程和单轮任务，默认 `never` 不向人发起审批，仍受原生沙箱约束 | 按消息阶段选答案并判断最终状态，可能选中部分答案。要核对实际产物 |
| [`dsh-subagent-claude-code`](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/subagent/subagent-claude-code/README.zh.md) · `subagent_claude_code` | 固定 [Claude Agent SDK 0.3.263](../../../deepseek-harness/packages/subagent/subagent-claude-code/package.json#L51)，使用配套运行时，[关闭会话持久化](../../../deepseek-harness/packages/subagent/subagent-claude-code/src/run.ts#L330)，默认 `dontAsk` | 不弹出审批，未授权操作会被拒绝。父级拿不到完整工具过程或工作区差异 |

**限额不能一概而论**。[Codex 映射](../../../deepseek-harness/packages/subagent/subagent-codex/src/wire.ts#L123) 把会话预算用尽和使用额度耗尽归到同一 `limit` 类别。[Claude 映射](../../../deepseek-harness/packages/subagent/subagent-claude-code/src/run.ts#L111) 还会把最大轮数和预算限制归入这一类。仅凭这个信号自动改用另一家，可能违背用户设的预算。盒子应该保留原始可验证的诊断，无法细分时让用户选择。

### 3. 通用 ACP，适合新增支持协议的 CLI

[`dsh-subagent-acp`](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/subagent/subagent-acp/README.zh.md) 可配置命令、参数、环境和权限策略。为实际支持 ACP 的本地程序注册提供方，再挂委托工具。DSH 仓库有 [组合用例](../../../deepseek-harness/packages/subagent/subagent-acp/tests/fixtures/loader/acp.patch.yml#L14)。每次启动独立进程，协商协议并新建会话，使用选定目录，不注入父级 MCP 服务或终端、文件系统能力，权限请求默认自动拒绝。子进程本身能访问的资源仍取决于本机授权。[握手](../../../deepseek-harness/packages/subagent/subagent-acp/src/run.ts#L485)

**Gemini 的候选方案**是验证 `gemini --acp` 加这个提供方。`dsh --profile acp` 则是让外部客户端驱动 DSH，调用方向相反。要接非 ACP 程序，先查是否已有适配器，只有普通终端界面的程序通常还要补专门实现。[ACP 支持名录](https://agentclientprotocol.com/get-started/agents)

三条对外路径都受 [DSH 子智能体生命周期](../../../deepseek-harness/docs/subsystems/subagent.zh.md#L323) 约束。下次追问应创建新的独立任务，并显式传必要的历史。把多个一次性调用串成连续项目，靠的是宿主保存的任务状态。

### 维护承诺怎么判断

[DSH 实验包政策](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/experimental/README.zh.md#status) 明确保留改变接口或撤回功能的可能。代码历史确有维护，例如 [升级 Codex 和 Claude 运行时](https://github.com/deepseek-ai/deepseek-harness/commit/ace0c4619e34b2af7213b29a4a9dc085b86cf928)、[处理 Codex 部分答案](https://github.com/deepseek-ai/deepseek-harness/commit/08d57291ad8c004a4ca7fba0d5b3a90dcbb9da11)、[变更子智能体输出协议](https://github.com/deepseek-ai/deepseek-harness/commit/399599ae8238c6ac109e7bfcd470387f7ed42494)。盒子可把底层适配交给 DSH 社区，自己仍须锁定兼容版本、做升级回归并能单独停用出问题的执行者。需要复用本地 CLI 时再提供 OAR 选项。

## 五、Orca 到底为各家 CLI 写了多少专门代码

本地统计有 [47 个终端启动标识](../../../orca/src/shared/agent-launch/catalog/tui-agent.ts#L1)，包含同一产品不同启动方式。[28 个标识在 Bot 支持清单里](../../../orca/src/shared/bots/core/bot-agents.ts#L8)，其中 [23 个共用 ACP](../../../orca/src/main/agent-acp/acp-launch-registry.ts#L220)，[另外 5 个走各自实现](../../../orca/src/main/runtime/agent-session/installation/structured-agent-runtime-registrations.ts#L285)，包括 Codex、Claude、Pi、Muse、ZCode。实际可用项还取决于主机安装、启用及兼容性。数据是源码清单统计，不能解读成已测通 47 个产品。

| Orca 结构化聊天 | 怎样启动 | 专门维护的内容 |
| --- | --- | --- |
| [Codex](../../../orca/src/main/codex/structured/launch/codex-structured-launch-args.ts#L122) | Codex CLI 的 app-server | 线程、轮次、流事件、审批、中断、模型与额度 |
| [Claude Code](../../../orca/src/main/claude/claude-stream-json-connection.ts#L98) | Claude Agent SDK 调用指定的 Claude Code 可执行文件 | 启动环境、权限回调、事件格式、历史与恢复 |
| [Gemini CLI](../../../orca/src/main/gemini/gemini-acp-launch-spec.ts#L39) | `gemini --acp --approval-mode default` | 原生 ACP 之外还处理授权、重放、错误与最低版本，因历史重放要求 Gemini CLI 至少为 0.68.0 |
| [DSH](../../../orca/src/main/dsh/dsh-acp-launch-spec.ts#L254) | 结构化会话用 [`dsh --profile acp`](../../../orca/src/shared/agent-launch/catalog/acp-chat-command-display.ts#L9)，终端使用 TUI 配置 | 主目录、模型来源、权限、恢复语义及 [DSH 特有选项](../../../orca/src/main/acp/acp-dialects/dsh-dialect.ts#L99) |

能在终端启动某条命令，仅证明程序可以运行。Orca [自定义启动器匹配](../../../orca/src/main/runtime/orchestration/workers/launch/configured-worker-agent-selector.ts#L12) 与 [派工预检](../../../orca/src/main/runtime/rpc/methods/orchestration/worker/start/launch/worker-configured-agent-preflight.ts#L9) 仍依赖已识别类型。结构化聊天还要有对应适配器。

**维护量取决于承诺的功能。** 2026-12-15 至 12-28 按 UTC 统计，Orca 中 `dsh-acp-launch-spec.ts` 和 `dsh-dialect.ts` 两文件合计有 10 个非合并提交触及，同口径 Gemini 两文件为 0。修正项包括误认同名程序、权限预设导致握手等待、首次发消息前发现模型。可查 `a9069fcfe08`、`fa8e76a8bba`、`4cffe906bb3`。这是局部样本，含产品自身改进，无法直接换算成每月人天。

| 对外承诺 | 相对维护量 | 出问题时优先查什么 |
| --- | --- | --- |
| 复用 DSH 官方包做单次委托 | 较低 | 组合包和内核是否匹配、原生认证、权限、结果回传 |
| 已有 ACP 或 OAR 支持，接入本机程序 | 低到中 | 版本、路径、授权、握手、超时和取消。OAR 还受注册表限制 |
| 只有一次性非交互命令和明确输出格式 | 视输出稳定性而定 | 要自建或找现成适配层，处理退出状态、错误、工作区、目录与权限 |
| 完整原生聊天、逐步审批、跨重启续接、账号与用量 | 高且长期 | 每家的会话模型、异步事件、恢复、版本差异和故障处理 |

## 六、和盒子已有能力逐项对照

| 盒子已有基础 | 建议保留和补充的部分 |
| --- | --- |
| [伙伴创建](../../src/main/companion-bot/service.ts#L4102) 基于事件和工具调用生成稳定 ID，有形象、工作区和授权流程 | 保留有身份的长期伙伴。给它选默认执行者和允许委托的范围。一次性 worker 无须进入通讯录 |
| [伙伴分工](../../src/main/companion-bot/service.ts#L2141) 已区分回到原话题和直接向用户交付。[回传处理](../../src/main/companion-bot/peer-returns.ts#L11) 有持久地址、可见性校验和结果聚合 | 沿用原受众、会话与去重逻辑。增加“询问、请执行、移交负责人、只记进展”的区别 |
| [外部网关](../../src/main/companion-gateway/actions.ts#L65) 已能让其他 AI 发给伙伴、查询结果、回答、审批和取文件，还有 [跨设备协作](../user-guide/companions.md#L357) | 保留外部调用伙伴的入口。伙伴主动调用外部 CLI 的相反方向由 DSH 子智能体完成 |
| [内核绑定](../../src/main/companion-bot/worker-host-selection.ts#L6) 禁止把已开始的事件改投其他环境或自动重发。[续做逻辑](../../src/main/companion-bot/service.ts#L2678) 已会带上部分操作回执 | 保持旧事件和原 Host 的绑定，另开有来源的新尝试。原 [旧任务引擎已退役](../../src/main/companion-bot/service.ts#L377)，不建议按旧文档恢复一套调度器 |
| [原生文件交付](../../src/main/companion-bot/service.ts#L2778) 已能把实际生成的文件带回会话，界面也能分别提示 [余额不足与请求过快](../../src/renderer/companion-bot/BotErrorNotice.tsx#L21) | 增加项目验收、结果证据和剩余工作。输出长度续写、临时限流、余额耗尽、权限拒绝分别处理 |

盒子[能管理 `web` 实例的插件](../../src/main/dsh/instance-service.ts#L761)，但 [`sessions_spawn`](../../resources/dsh-bridge/sessions.js#L198) 固定调用 DSH 的进程内 `spawn`。普通伙伴轮次以 [完整 worker 访问](../../src/main/companion-bot/service.ts#L2763) 进入，仍有 [运行时工具过滤](../../resources/dsh-bridge/index.js#L1291) 和 [角色限制](../../resources/dsh-bridge/index.js#L1397)。需要在真实伙伴预设检查工具是否出现、哪些伙伴可用。共享实例里启用全局工具要防止越过单个伙伴的授权。

**工作目录是最容易漏掉的验收点。** DSH [通用委托工具](../../../deepseek-harness/packages/subagent/tool-subagent/README.zh.md#L28) 继承调用者目录，不接受模型任意指定目录。如果伙伴工作区和目标项目不同，应由宿主在授权后选择实际目录或准备隔离副本，再校验子进程看到的文件。只在提示里写一个路径，无法保证权限、目录和变更归属都正确。

**盒子有两种拿结果的办法。** 先用原生工具的 `delivery: 'parent'` 模式，由 DSH 通知伙伴，验证委托是否好用。若要做可靠的项目派工，可在现有桥接插件里调用 [同一个 `startActivation` 接口](../../../deepseek-harness/packages/subagent/subagent/README.zh.md#L63)，让 `delivery: 'caller'` 把 `childId`、`result` 和 `dispose` 交给宿主。宿主先持久化本次尝试，再记录被接纳的子任务和最终结果，最后通过现有回传链交给伙伴。该模式的外部任务[由调用方自己留记录](../../../deepseek-harness/packages/subagent/subagent/README.zh.md#L146)，父会话不会另收一份自动通知。这个设计可统一包装不同提供方，仍需要在线的父 Agent，进程重启后也要核对未结算的任务。

## 七、建议的最小实现及验收

以下是针对盒子的设计建议。第一版只做一名长期负责人、多个可选执行者和明确交接。保留 DSH 现有会话机制，不需要先上完整的任务依赖图。

### 一个真实使用场景的推演

用户请伙伴修复导出问题，要求保留原稿、补回归测试、交付可预览文件。伙伴把修改委托 Codex。它改了三个文件后触发限制，没来得及交总结。

1. **在派工前记录**原需求、禁止改动、验收方式、目标目录、基线版本、用户已有未提交文件、允许交给哪些外部服务、原会话与交付对象。非 Git 项目记录文件清单和版本摘要。
2. **由宿主检查中断现场**。保存已有输出、错误类别、文件差异和未跟踪文件，查有无已发送、已提交、已发布等外部操作。分开标注实测事实、上个执行者的说法、仍待确认的部分。即使 DSH 主模型也耗尽额度，用户仍能从本地记录生成交接材料。
3. **给用户可操作的选择**。显示“已改 3 个文件，测试未确认”，让用户等待恢复、交给 Claude、交给已验证可用的 Gemini 或停止。展示将共享的资料和权限。只交目标、约束、相关文件和必要摘录，默认排除密钥、无关私聊、长期记忆与原始日志。
4. **确认旧执行权已经结束**。取消自动恢复，检查进程和外部操作。旧执行的副作用不明时先核对，暂不让新执行者写同一目录。可先采用独立副本只读评估。新工作树默认不能带走原目录未提交的更改，需要保存并核验差异和新增文件。
5. **同一事项新建尝试**。传递新尝试 ID、接手来源、已完成和未确认的部分。目标先查文件，再只处理剩余工作。原有审批不得跨执行者默认沿用。迟到回报保留作记录，不让它完成新尝试。
6. **由原伙伴交付**。验收原稿未变、回归测试通过、预览文件可打开，再把文件和检查结果交回原受众。若只收到文字说明、测试失败或产物缺失，继续补做或列明阻塞原因。

### 建议保存的最少信息

| 记录 | 必要信息 |
| --- | --- |
| 工作事项 | 稳定 ID、负责人、原话题与受众、目标、完成标准、工作区、版本、状态 |
| 一次派工 | 尝试 ID、上一次 ID、执行者、Host、事件或原生会话引用、目录、授权范围、开始与停止证据、结果 |
| 交接记录 | 关联尝试、基线、变更与新增文件、已核实操作、未知项、剩余步骤、可共享内容、来源时间 |
| 验收记录 | 对应尝试和文件版本、检查命令或预览结果、未完成项、用户决定、实际交付回执 |

**接收、执行完成、验收通过、已经交付**分别记录。只有当前有效尝试能推进事项，重复回报按同一事件处理。同一目录只允许一个可写执行者，状态判断之外还要确认原进程已停止写入。外部提供方如果没给可靠的进度或关闭证据，应向用户显示“待核实”。

### 推荐顺序

1. 在隔离实例验证两种官方包。先只读审查，确认原生凭据、目录、工具可见性、拒绝权限、取消和错误回传，再试受控改文件。同一任务仅暴露一个可审计的委托入口。
2. 做“转交剩余工作”与“待我决定”。先支持用户明确改派和查看交接摘要。优先解决半途失败、重启、旧任务迟到、两边同时写、交付漏文件。
3. 用通用 ACP 试点 Gemini，按需要提供本机 CLI 的 OAR 选项。只有用户确实需要原生连续会话、工具级审批和额度面板时，再考虑专用长连接。
4. 后续若要自动切换，仅针对用户预授权的执行者和项目，限制尝试次数与预算。授权拒绝、用户取消、原因不清、可能已产生外部副作用时暂停自动改派。

建议把以下场景纳入每次内核和插件升级的回归检查。记录通过的版本，出现回退时能单独禁用对应执行者。

| 场景 | 期望行为 |
| --- | --- |
| 原 Agent 无法再总结，已有未提交改动 | 从基线和当前文件生成交接记录，用户原有改动单独标注 |
| 旧进程状态未知或投递回执丢失 | 阻止第二个执行者写同一目录，核对后再决定 |
| 旧尝试迟到，或同一结果重复到达 | 更新历史，同一有效结果只结算一次 |
| 子进程输出半段文字后崩溃 | 保留线索，标记本次失败，不自动宣告交付 |
| 新执行者看不到原工作区 | 显示缺少的目录或文件，禁止在错误目录从头重做 |
| 换人后交付 | 仍能回到原受众，核对产物版本和验收证据 |

## 八、本次验证范围

| 实际检查 | 观察结果与边界 |
| --- | --- |
| Orca 提示生成函数，合成聊天文本 | 两种模式都能带快照路径。缺少路径时快速模式能用，完整模式返回空。没有发送真实聊天记录 |
| Orca 的 `withRetryWorkerLaunchDefaults`，用模拟数据库记录跑 5 组 | 原 Codex 重试可保留显式模型及强度。改成 Claude、Gemini、DSH 均能沿用工作区并舍弃原参数。显式指定工作区优先。覆盖默认参数推导，未实际启动三个程序 |
| 盒子缓存中的 DSH 与配套 Node 24.23.0，隔离用户目录 | 真实 `dsh --profile acp` 跑通初始化、新建、关闭、同 ID 恢复、再关闭，进程正常退出。仅验证 DSH 充当 ACP 服务端 |
| DSH [ACP 委托实现](../../../deepseek-harness/packages/subagent/subagent-acp/src/run.ts#L336) 与 [上游模拟端](../../../deepseek-harness/packages/subagent/subagent-acp/tests/mock-acp-server.ts#L145) | 使用内置依赖和测试进程启动器，验证只收答案、默认拒绝权限申请、进程退出码 17 时保留部分输出且返回错误、进程目录和会话目录一致。未覆盖真实平台的进程监管 |
| `subagent_oar` 真实工具代码与模拟提供方 | 三个配置别名能路由到指定提供方，返回启动记录。两个可继续或继承上下文的模拟提供方均被拒绝。未连接真实 OAR 进程或真实 Gemini |
| 包发布和预装状态 | npm 能查到这五个 `0.4.0-rc.2` 包，即两个专用包、ACP、OAR 提供方和 OAR 工具。本机核对的基础运行时未预装它们，未检查用户另行配置的实例。当前命令行可发现 Codex 与 DSH，未从 PATH 找到 Claude 和 Gemini，桌面 Host 环境可能不同 |

本次调研阶段未安装插件、修改伙伴配置或调用付费模型，Orca 的项目接手和审批流程依据本地源码、操作指南与公开资料分析。随后盒子已按本文件建议在自身层实现首版工作图和交接，验证记录见 [伙伴按话题自主编排设计](companion-topic-orchestration-design-2026-12-30.md) 的首版实现状态。调研结论仍然成立，尤其是额度耗尽后的自动换人不能默认开启，必须受到用户预授权、预算和现场核验约束。
