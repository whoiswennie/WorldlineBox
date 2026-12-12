# WorldlineBox MCP API 参考

## 连接

WorldlineBox MCP 是由运行中的 WorldlineBox Desktop 提供的 loopback Streamable HTTP 服务：

```text
POST http://127.0.0.1:<port>/mcp
Authorization: Bearer <token>
```

在“设置 → MCP”开启服务后，点击客户端凭据行的“复制给 Agent”，把剪贴板中的连接信息发送给 Cursor、Claude、Codex 或其他 MCP Agent。连接信息包含 endpoint、`Authorization: Bearer ...`、对应客户端配置和最短使用步骤；客户端不需要安装 Node/npm，也不需要手工填写端口、命令或 token。

面向普通用户时，推荐直接复制剪贴板中的**全部文本**并粘贴到 Agent 对话或连接说明中，不要只复制 endpoint 或 token，也不要手动改写配置。Agent 会读取其中的连接信息和使用提示；连接后先调用 `worldlinebox_library_list_open` 或 `worldlinebox_library_list_recent` 获取 `libraryId`，再把它带入每个资源库相关请求。

服务只绑定 `127.0.0.1`，并校验 Host/Origin。它不是公网或局域网网关。

MCP transport 仍可能有协议层 `Mcp-Session-Id`，但它只用于请求关联、进度、日志、取消和连接生命周期；它不保存当前资源库、权限、默认目标或工具目录。

## 初始化与工具目录

客户端使用 MCP SDK 标准 `initialize`，并提供有限长度的 `clientInfo.name`。服务器提供 `tools` 和 `logging` 能力。

初始化响应会带上简短的服务器使用说明；Agent 不需要猜测调用顺序。推荐先读取这段说明和 `tools/list`，再调用 `worldlinebox_library_list_open` 或 `worldlinebox_library_list_recent` 获得目标 `libraryId`。

核心 Registry 工具目录对所有已认证客户端保持静态，不会因 Desktop 当前显示哪个资源库、重连或工具刷新而变化。插件工具可以随插件贡献变化发送 `tools/list_changed`。

每个库级工具的 `inputSchema` 都要求显式 libraryId。不能省略它，也不能用 `library.use` 设置后续调用的默认库。全局工具可以在没有资源库时执行。

## 资源库工具

| MCP 工具 | 作用 |
| --- | --- |
| `worldlinebox_library_list_open` | 列出当前可访问的资源库；空列表是正常结果，不建立默认资源库。 |
| `worldlinebox_library_list_recent` | 列出最近使用过的资源库（只返回 ID 和名称，不返回路径）。没有资源库时也可调用。 |
| `worldlinebox_library_create` | 根据显式 `displayName` 和 `selectedParentPath` 创建资源库，返回新的 `libraryId`。不打开文件夹选择器。 |
| `worldlinebox_library_open` | 根据显式 `libraryId` 打开已知资源库；没有目标时返回结构化错误，不打开选择器。 |
| `worldlinebox_library_show_in_desktop` | 让 Desktop 显示显式 `libraryId`；只改变可见 UI，不改变任何后续 MCP 调用目标。 |
| `worldlinebox_library_close` / `worldlinebox_library_rename` | 关闭或重命名当前目标资源库。 |
| `worldlinebox_library_export` | 按显式 `destinationPath` 导出 folder/zip；不会打开保存对话框。 |
| `worldlinebox_library_import_folder` / `worldlinebox_library_import_zip` | 从显式路径导入已导出的资源库；导入完成后可用返回的 ID 调用 `library.open`。 |
| `worldlinebox_library_delete_from_disk` | 从磁盘永久删除资源库；仅危险操作确认后执行。链接源目录不删除。 |

创建或打开后，Agent 从结果中取得 `libraryId`，之后每个库级请求都把它放回参数中。多个客户端可以同时操作不同资源库；Desktop 焦点切换不会影响 MCP 请求。

库内结果应包含实际 `libraryId`；资源库变更通过 logging notification 报告 `changeSequence`，通知不是完整快照。

## 浏览与整理

| MCP 工具 | 作用 |
| --- | --- |
| `worldlinebox_asset_search` | 使用桌面的关键词、类型、标签、分辨率及日期筛选。 |
| `worldlinebox_asset_semantic_search` / `worldlinebox_asset_find_similar` | 使用目标库的向量索引，按相关度返回资产 ID 并报告索引状态。 |
| `worldlinebox_folder_find_duplicates` | 按内容哈希查重。传 `folderId: null` 扫描整个库。 |
| `worldlinebox_asset_trash` | 清理查重结果时提供 `duplicateGroups` 与 `assetIds`。每组指定 `sha256`、`keepAssetId` 与要移入回收站的资产 ID。执行和重做都会验证副本。 |
| `worldlinebox_asset_restore` / `worldlinebox_asset_relink` | 恢复回收站资产或用明确路径修复失联资产。 |
| `worldlinebox_linked_folder_convert` / `worldlinebox_linked_folder_move_managed` | 将链接目录转为普通文件夹，或经二阶段确认将托管子树移到链接目录。 |
| `worldlinebox_sync_preview_bound` / `worldlinebox_sync_run_bound` | 使用已有 WebDAV 绑定预览或同步。开始传输前在桌面核对并确认本次操作。 |

伙伴话题附加「资产管理器」后，`asset_manager` 可以发现、描述并调用这些工具。每次库内操作都使用显式 `libraryId`。

## 撤回与重做

撤回/重做由资源库 Worker 持有，Desktop、脚本、MCP 和插件共享同一条每库线性历史。MCP 不保存自己的 session 撤回栈，也不把文件 `operationId` 当作可执行的恢复凭据。

`worldlinebox_history_undo` 和 `worldlinebox_history_redo` 需要 `library.read` 与受控的 `history.write` capability；只读 credential 不能绕过这项能力检查，也不会把请求送入 Worker。读写/Auto 按普通受控写入策略执行，Full Access 只改变 MCP 档位授权，不绕过历史前置条件。

| MCP 工具 | 作用 |
| --- | --- |
| `worldlinebox_history_status` | 返回当前库的 `undoTop`、`redoTop`、`staleTop` 和 `transitionInProgress`；不返回路径或内部 recipe。 |
| `worldlinebox_history_undo` | 用 `libraryId` 和从 `history.status` 读到的 `expectedHistoryEntryId` 撤回当前栈顶。 |
| `worldlinebox_history_redo` | 用 `libraryId` 和当前 `redoTop.historyEntryId` 重做当前栈顶。 |

调用必须显式带预期条目 ID；条目不是当前栈顶、已经 stale、被新的写入截断或存在并发转换时，服务器拒绝请求，不会跳过中间操作。新的正向写入会清除 redo 分支。永久删除等不可逆操作是 history barrier，不会因为开启 Full access 就变得可撤回。

推荐流程：先调用 `worldlinebox_history_status`，确认目标条目的 label/state，再调用 undo/redo；成功后使用返回的新 status 刷新显示。`staleTop` 只说明被阻塞的历史摘要，不能让 Agent 绕过前置条件强行恢复。

## 路径与导入

Agent 工作流始终传显式路径，不调用原生文件选择器：

```json
{
  "libraryId": "<uuid>",
  "sourceKind": "files",
  "sourcePaths": ["/absolute/path/one.png", "/absolute/path/two.png"]
}
```

`worldlinebox_library_create` 使用 `selectedParentPath`。Main/Worker 会进行路径规范化、存在性、类型、权限和 WorldlineBox 边界校验；路径错误直接作为 MCP 错误返回。客户端不能提交 Worker 命令、SQL、计划证明或任意内部字段。

Windows 路径必须按 Windows 语义传递：盘符、反斜杠、UNC、长路径、大小写不敏感、保留名和 junction/reparse point 均由 Main/Worker 校验。

## 权限模式

权限绑定 MCP credential，跨 transport 重连、WorldlineBox 重启和多个客户端连接保持一致。设置页里每个凭据有：复制 Agent 连接信息、权限档选择、删除按钮；主界面可以添加新客户端。两种权限档：

- **自动（Auto）**：普通读取、写标签、创建文件夹/合集、导入、可恢复整理等日常操作直接执行，不弹出人类权限窗口；危险操作仍需 Agent 二阶段确认。默认档。
- **完全（Full Access）**：受信任客户端可直接执行所有普通和可恢复操作；开启时设置页会弹出红色危险提示，用户确认后生效。危险操作仍需 Agent 二阶段确认，WorldlineBox 始终保留路径、目标、版本和 Worker 安全校验。

权限档不能由 MCP 参数、环境变量或配置文件覆盖。撤销 credential 或停止服务会立即阻断后续调用。

危险工具包括 `worldlinebox_asset_delete_permanent` 和 `worldlinebox_library_delete_from_disk`：**Auto 和 Full Access 都采用 Agent 二阶段确认**。第一次调用绝不执行，只返回绑定本次精确调用的完整风险计划（challengeId、非空 planHash、影响对象、数量、可恢复性、资源库 revision、过期时间）。首次调用即提供非空 `idempotencyKey`；Agent 评估后以**同一工具**再次调用并原样回传 `challengeId`、非空 `planHash`、`acknowledged: true` 和同一个 `idempotencyKey`，只有命令、完整规范化参数、目标、library、revision 和幂等键完全匹配且未过期、未消费过的 challenge 才会执行，且只执行一次。单独提交 `acknowledged: true`、缺失字段、篡改参数、跨客户端复用、重放、状态变化都会拒绝并签发新风险报告。`tools/list` 会明确标注 `risk=critical`、`approval=agent-challenge` 和 `requiresCriticalConfirmation=true`。

## Desktop 信息投影

Desktop 是 Agent 工作的非阻塞投影。需要向用户解释阶段、目标或进度时，Agent 可以调用 `worldlinebox_ui_notify`；它只显示非阻塞 info/progress/success/warning toast（不接受 `dialog` 模式），不承担批准，也不阻塞 Agent 调用。

`worldlinebox_desktop_state_get` 返回桌面资产工作区的资源库、文件夹或合集、搜索、选中项和查看器状态。只需选区时可用 `worldlinebox_desktop_selection_get`。读取上下文后，库内工具仍使用显式的 `libraryId`。

`worldlinebox_script_run` 接收 `libraryId` 和 JavaScript 或 TypeScript 源码 `source`，也接受可选的说明和资产选区。桌面会展示请求方、目标库、源码和所需权限。用户批准后，脚本在现有 QuickJS 沙箱中运行，并返回执行结果与日志 ID。伙伴对话附加资产管理器应用后，可以通过同一 MCP 服务发现并调用这些工具。

资源库变化通过标准 logging notification：

```json
{
  "level": "info",
  "logger": "worldlinebox.library",
  "data": {
    "type": "library.changed",
    "libraryId": "<stable-id>",
    "changeSequence": 42
  }
}
```

## 错误与重试

工具失败返回 `isError: true`，内容包含稳定 `code` 和可行动的 `message`，例如：

```json
{
  "ok": false,
  "code": "MCP_LIBRARY_TARGET_REQUIRED",
  "message": "This tool requires an explicit libraryId."
}
```

常见错误包括：

- `MCP_CLIENT_UNAUTHORIZED`、`MCP_CLIENT_REVOKED`、`MCP_SESSION_NOT_FOUND`；
- `MCP_LIBRARY_TARGET_REQUIRED`、`AUTOMATION_LIBRARY_NOT_OPEN`；
- `AUTOMATION_INVALID_REQUEST`、`AUTOMATION_CAPABILITY_DENIED`；
- `AUTOMATION_PLAN_STALE`、`AUTOMATION_OUTPUT_LIMIT_EXCEEDED`；
- `AUTOMATION_EXECUTION_CANCELLED`、`AUTOMATION_EXECUTION_TIMED_OUT`。

超时后不要盲目重复文件操作。对支持幂等的命令复用原 `idempotencyKey`，并先查询状态、资源库变更序号和目标状态。

文件导入遇到一次 `VERSION_CONFLICT` 时，Gateway 会自动重新生成一次新计划并重试；第二次仍失败会原样返回可诊断错误，不会无限重试或重复导入。

## 配置、停止与撤销

配置流程只有：开启服务 → 可选开启自动启动 → 复制 Agent 连接信息 → 在客户端粘贴一次。设置页可以停止/启动服务、修改端口、切换 Auto / Full Access 和撤销 credential。

当前没有 stdio MCP、`npm run mcp`、独立 headless Host、Desktop attached proxy、公网监听或通用 Shell/Node/SQL/文件系统执行器。

## 资产管理器 MCP 工具速查

| 领域 | 工具名称 | 核心用途 |
| --- | --- | --- |
| 语义与视觉衍生图 | `worldlinebox_asset_semantic_search`, `worldlinebox_asset_find_similar`, `worldlinebox_asset_derivative_read` | 自然语言语义/混合搜图、以图搜相似、返回原生 MCP `image` 图像块（缩略图/高清预览/EXR 通道/视频九宫格） |
| AI 专属图层 | `worldlinebox_asset_ai_content_set`, `worldlinebox_asset_ai_content_clear`, `worldlinebox_ai_clear_library_content` | 向独立 AI 图层写回描述/标签/评分（不覆盖人工内容）、按资产或全库二阶段挑战清理 AI 层 |
| 序列、精灵图与批量元数据 | `worldlinebox_asset_sequence_{create,dissolve,dissolve_batch,set_fps,frames}`, `worldlinebox_asset_metadata_{set,set_many}`, `worldlinebox_asset_extracted_metadata_get_many` | 图像序列编组/解组/改帧率/读成员帧、读写 `spriteSheet` 精灵图网格、批量读取技术元数据 |
| 在线资产与 URL 入库 | `worldlinebox_online_asset_{create,read,update,refresh,download_video,save_frame}`, `worldlinebox_asset_import_from_url` | 创建与维护在线网页/视频资产、视频截帧入库、转存本地视频、远程图片/媒体 URL 去重下载入库 |
| 自定义封面 | `worldlinebox_asset_cover_set`、`worldlinebox_asset_cover_clear` | 为非图像资产压缩保存封面或恢复默认预览 |
| 3D 模型与色彩空间 | `worldlinebox_model_{resolve_companions,convert_fbx}`, `worldlinebox_asset_model_materials_{get,set,reset}`, `worldlinebox_asset_color_space_set` | 3D 缺失贴图诊断、FBX 缓存预热、3D PBR 材质槽工作流/贴图/标量覆盖与重置、持久化色彩空间（如 `ACEScg`） |
| 文本与压缩包 | `worldlinebox_asset_text_{read,save}`, `worldlinebox_asset_zip_{list,read_entry}` | 自动编码识别文本读写（UTF-8/GBK/Shift-JIS 等）、ZIP 免解压文件列表与单条目读取 |
| 目录治理、查重与忽略规则 | `worldlinebox_folder_{find_duplicates,trash,list_trashed,restore_trashed,clone}`, `worldlinebox_folder_cover_{set_asset,clear}`, `worldlinebox_appearance_set`, `worldlinebox_ignore_{list,set}`, `worldlinebox_ignore_rules_{get,preview,set}` | SHA-256 精确查重、非空目录回收/恢复/克隆、封面与图标颜色外观、`.worldlineboxignore` 预览与更新 |
| 健康诊断、批量重连与同步 | `worldlinebox_library_navigation_summary`, `worldlinebox_linked_folder_relink_batch_{preview,apply}`, `worldlinebox_asset_relink_batch_{preview,apply}`, `worldlinebox_sync_{probe,preview,run,asset_status}` | 全局资产健康计数、离线目录/缺失资产批量重连预览与应用、已绑定 WebDAV 零凭据探测/预览/同步 |
| 后台队列与预检 | `worldlinebox_media_jobs_{pause,resume,cancel,retry}`, `worldlinebox_media_retry_artifact`, `worldlinebox_ai_jobs_{pause,resume,cancel,retry}`, `worldlinebox_semantic_index_{status,pause,rebuild}`, `worldlinebox_library_export_cancel` | 媒体/AI/语义/导出后台队列全局控制；`import`/`copy`/`move`/`rename_files`/`restore` 均支持 `dryRun: true` |
| 桌面工作区与剪贴板 | `worldlinebox_desktop_{state_get,selection_get,navigate,selection_set,open_viewer}`, `worldlinebox_clipboard_write_asset_image` | 读取多标签页与筛选/排序状态、新建/切换标签页展示结果、批量高亮选区、打开查看器、复制图像像素至剪贴板 |

### 封面、材质和同步参数

以下调用均需提供目标资源库的 `libraryId`。

- `worldlinebox_asset_cover_set` 需要 `assetId`。图片来源从 `coverAssetId`、`filePath`、`imageBase64` 中选择一种。Base64 输入可附 `mimeType`，支持 `image/png`、`image/jpeg`、`image/webp`。`worldlinebox_asset_cover_clear` 只需指定目标 `assetId`。
- `worldlinebox_asset_model_materials_get` 按 `assetId` 读取。`worldlinebox_asset_model_materials_set` 还需 `materialName` 和 `patch`。例如 `{"workflow":"specular-glossiness","glossiness":0.6}`。`worldlinebox_asset_model_materials_reset` 可指定 `materialName`，省略时重置全部材质。写入和重置都可用 `regenerateThumbnail: false` 跳过缩略图重绘。
- `worldlinebox_sync_run` 只使用现有绑定。`dryRun: true` 仅预览差异。实际写入前会在桌面显示上传、下载、冲突与删除计数，取消确认或更换绑定都会终止本次同步。
