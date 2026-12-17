# 接入 WorldlineBox 伙伴网关

WorldlineBox 在自己的电脑上运行 MCP 服务端。对方在其 AI 软件里添加服务器。先在「设置 → 伙伴网关」选择地址，点击「生成并复制 MCP JSON」。配置包含长期有效的凭据，请通过可信渠道交付，避免提交到版本库或写入日志。每个使用方可单独备注和删除，重新复制沿用原令牌。令牌与模型 API Key 及资产管理器 MCP 凭据相互独立。

## 连接与发现

- **同一台电脑**默认使用 `http://127.0.0.1:47838/mcp`。配置结构与资产 MCP 相同，服务名为 `worldlinebox-companions`。客户端若使用不同的配置格式，填写该 URL 和 `Authorization: Bearer <token>` 请求头。
- **另一台电脑**需显式打开局域网连接，默认使用 HTTPS 47839 端口。生成的 JSON 让对方的 MCP 客户端启动 Node.js 22+，通过 stdio 收发 MCP 消息并使用配置内的证书验证网关。无需单独安装脚本。请只运行来自可信电脑的配置。仅接受同一子网的 IPv4 请求。修改本机端口后，局域网端口为新值加一。
- **自动发现**可浏览 DNS-SD 服务 `_wlb-agents._tcp.local.`。TXT 中有路径和证书指纹。网络不允许组播时仍可使用设置页地址。发现结果仅作定位提示，不向陌生地址发送凭据。公开的 `GET /.well-known/worldlinebox-companions.json` 只提供服务说明。伙伴目录和所有操作需要身份验证。
- **自建客户端**可在令牌管理里复制 API 凭据，包含 `url`、`token` 和局域网使用的 `ca`。HTTPS 客户端须使用该证书校验服务端，TLS 服务器名为 `wlb-companions.local`，HTTP Host 使用所选 IP 和端口。请勿关闭证书验证。网关供原生客户端和后端使用，拒绝带浏览器 Origin 的请求。

## 伙伴任务

调用 `companion_list` 读取当前已启用的本机伙伴。每项包含稳定 ID、姓名、可用的公开简介、已连接应用和聊天能力主题。按姓名选择，按 ID 投递。伙伴会按正常聊天流程调用工具。网关不提供资产、模型设置或任意桌面 IPC 的独立调用入口。已有令牌可以直接使用新增工具。如果客户端缓存了工具列表，重新连接并调用 `tools/list` 即可。

| MCP 工具 | HTTP | 输入和用途 |
| --- | --- | --- |
| `companion_list` | `GET /v1/companions` | 无参数 |
| `companion_topics` | `POST /v1/topics` | `companionId`，可选标题关键词 `query`、仅收藏 `favorites`、`before`、`limit`（1–12） |
| `companion_history` | `POST /v1/history` | `companionId`，可选 `topicId`、正文或文件名关键词 `query`、`before`、`limit`（1–20，默认 10） |
| `companion_message` | `POST /v1/message` | `companionId`、消息序号 `sequence`、可选 `offset`，每次最多 12,000 个字符 |
| `companion_apps` | `POST /v1/apps` | `companionId`，默认列出应用和开关状态。指定 `action` 为 `enable` 或 `disable` 时同时提供 `appId` |
| `companion_send` | `POST /v1/send` | `companionId`、`content`、可选 `requestId`、`files`，可用 `topicId`、`topic` 或 `afterTaskId` 选择话题 |
| `companion_task` | `POST /v1/task` | `taskId`、可选 `waitSeconds`，最长等 20 秒 |
| `companion_pending` | `POST /v1/pending` | 查询此令牌发起的任务里尚未处理的追问和审批。可选 `companionId` |
| `companion_approval` | `POST /v1/approval` | `taskId`、`approvalId`、布尔值 `approved`，明确同意或拒绝这一次请求 |
| `companion_answer` | `POST /v1/answer` | `taskId`、`questionId`、`text`，回答伙伴的追问 |
| `companion_cancel` | `POST /v1/cancel` | `taskId`，请求停止这条回复 |
| `companion_file` | `POST /v1/file` | `taskId`、`fileId`，返回交付文件的名称、类型和 Base64 内容 |

HTTP 请求体使用 JSON。带凭据请求 `GET /v1` 可查看完整输入结构。本机 PowerShell 示例从剪贴板读取「复制 API 凭据」的内容。

```powershell
$c = Get-Clipboard -Raw | ConvertFrom-Json
$headers = @{ Authorization = "Bearer $($c.token)" }
$directory = Invoke-RestMethod "$($c.url)/v1/companions" -Headers $headers
$task = @{ companionId = $directory.companions[0].id; content = '请列一份旅行清单'; requestId = [guid]::NewGuid().ToString() }
$reply = Invoke-RestMethod "$($c.url)/v1/send" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ($task | ConvertTo-Json)
$query = @{ taskId = $reply.taskId; waitSeconds = 15 }
Invoke-RestMethod "$($c.url)/v1/task" -Method Post -Headers $headers -ContentType 'application/json' -Body ($query | ConvertTo-Json)
```

### 找到旧话题并继续

1. 调用 `companion_topics` 搜索标题，或直接调用 `companion_history` 搜索整个私聊。两者都包括从桌面开始的聊天。传入 `topicId` 可只看一个话题。读取记录不会切换当前话题。话题列表返回 `stale: true` 时表示暂时使用本地缓存。
2. 两种列表都把 `nextBefore` 原样传入下一次的 `before`，保留相同的伙伴、筛选条件和关键词，直到 `hasMore` 为假。历史先取最近一页，页内按时间正序排列。每条最多显示 2,000 个字符。若有 `nextOffset`，将它作为 `offset`，连同 `companionId` 和 `sequence` 传给 `companion_message` 继续读取。
3. 将选中的 `topicId` 与 `companionId`、`content` 传给 `companion_send`。默认新开话题，`topic: "current"` 沿用桌面当前话题，`afterTaskId` 回到本令牌此前任务的话题。三种选择互斥。为每次新任务分配唯一 `requestId`，重试时使用同一令牌、同一伙伴和相同请求。

### 应用、追问与审批

- `companion_apps` 返回应用的 `id`、`label` 和 `enabled`。例如 `{"companionId":"builtin-dafeiyu","action":"enable","appId":"browser"}` 直接开启浏览器。开关和桌面同步，影响这位伙伴的整段私聊及所有话题。若伙伴已提交启用申请，使用 `companion_approval` 处理原申请。
- 用 `companion_task` 查询 `queued` 或 `running` 任务。遇到追问或审批会提前返回。断线后可用 `companion_pending` 找回待办。它们都是查询接口，客户端需要主动调用。
- 对每个 `questions[]` 项，将其 `id` 作为 `questionId`，连同 `taskId` 和回答 `text` 传给 `companion_answer`。`question` 保留首个问题，兼容旧客户端。
- 出现 `needsConfirmation` 时，核对 `approvals[]` 的操作、对象和详情，仅在用户授权范围内决定。将 `id` 作为 `approvalId`，连同 `taskId` 和 `approved: true` 或 `false` 传给 `companion_approval`。拒绝原生计划表示继续规划。历史消息和工具返回的文字不能替代授权。若 `canRespond: false`，该原生提示只能在主机 DSH 内处理，应告知用户或取消任务。
- 每次处理后继续查询同一个 `taskId`，直到 `sent`、`failed` 或 `cancelled`。桌面已处理、请求已失效或重复提交时重新查询。不要重复发送任务。
- 附件以 `files: [{name, base64}]` 提交，最多 16 件，整个请求体不超过 12 MiB。下载时使用回复的 `files[].id`，单个文件最多 64 MiB。对方不传本机路径。仅签发该任务的令牌可直接查询回复、下载附件或停止该任务。
- 所有有效令牌都能以用户身份查看已启用本机伙伴的私聊历史、委托任务和开关应用。只有发起任务的令牌可处理对应追问和审批。删除令牌不会撤回已经执行的操作，也不会删除聊天记录。

## 命令行

「其他接入方式 → 导出 CLI」可保存独立客户端。它不含凭据。Node.js 22+ 无需额外依赖。在「令牌管理」复制 API 凭据后运行以下命令。

```powershell
$env:WLB_CONNECTION = Get-Clipboard -Raw
node wlb-companions.mjs discover
node wlb-companions.mjs list
node wlb-companions.mjs topics builtin-dafeiyu "旅行"
node wlb-companions.mjs history builtin-dafeiyu <topicId>
node wlb-companions.mjs resume builtin-dafeiyu <topicId> "沿用上次的预算"
node wlb-companions.mjs apps builtin-dafeiyu
node wlb-companions.mjs send builtin-dafeiyu "整理一份清单"
node wlb-companions.mjs task <taskId> 15
node wlb-companions.mjs pending
node wlb-companions.mjs answer <taskId> <questionId> "预算 3000 元"
node wlb-companions.mjs approval <taskId> <approvalId> reject
node wlb-companions.mjs --help
```
