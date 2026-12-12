# 内置 DSH 0.3.0-rc.1 升级验收

2026 年 12 月 12 日，Windows x64。上游将 [0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1) 标为候选版。WorldlineBox 在 [内置清单](../../resources/dsh-runtime-release.json) 固定官方 npm 包、Node 版本范围、SHA-512 和源文件 SHA-256。源码核对使用 [bb6cdc3826](https://github.com/deepseek-ai/deepseek-harness/commit/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87)。

## 本次构建

| 项目 | 实测 |
| --- | --- |
| Node / npm | 24.23.0 / 11.21.3 |
| 运行时文件 | 43,273 个，共 767,373,633 字节 |
| runtime.7z | 140,935,760 字节 |
| 压缩包 SHA-256 | `bd0b709ab86b6578c5ba51ee93c78c8cb5306d7f848e32c0e11ba7c45be7a27e` |
| 依赖锁 SHA-256 | `b2045015c53949c749b7379eae4be99bc948f55d483e6ce133da5b7bcb1347ff` |

首次下载时，LibreOffice Kit 的 Windows x64 包传输缓慢。构建使用同一份官方依赖锁，按其 SHA-512 校验镜像取得的该归档后，通过缓存执行离线 npm ci。清单中的版本和源包校验适用于后续构建。依赖解析或压缩元数据变化后，应对照当次生成的 manifest.json 验证归档。

## 验收重点

| 路径 | 检查结果 |
| --- | --- |
| 空目录安装 | 从归档解压并核对封存文件，实际启动 CLI 核对版本，重开后复用同一份运行时并再次完整校验。 |
| 从 0.2.2-rc.5 升级 | 在同一共享实例中完成升级，保留工作区、会话历史和已启用的插件。重放已完成事件不产生新推理，后续新事件可以继续执行。 |
| 人格、关系和 VCP | 按原生结构识别替换指令。用同一会话的两次请求验证新分组、关系变更和旧分组移除，并检查角色切换后发给模型的系统指令。 |
| 日记与梦境 | 隔离任务接入新版会话数据服务，检查聊天和日程到手记、梦境的链路，以及中断续接和撤回。 |
| 并发和恢复 | 共享宿主 17 路并发，连续 5 次强退后恢复。核对取消、暂停、子任务重新派发及提问权限。按任务核对原生写文件调用和对应回执。 |
| 插件和工作目录 | 两个独立配置的插件状态和笔记互相隔离。检查热加载、旧任务与新任务的能力范围、同名文件以及旧版和新版目录事件恢复。 |
| 工作台 | 隔离 Electron 中打开两个会话并往返，检查页面没有重载。导入合成历史，验证本机 OAuth 跳转参数和连接器列表。 |

原生回归测试启动本机 DSH 进程，使用临时资料目录和本地可控的模型响应，覆盖请求、工具执行、会话持久化和重启。连接器验证止于本机授权跳转，没有登录真实账号，也没有遍历全部第三方插件。

## 伙伴实局

另用配置的真实模型和 768 维嵌入执行五人狼人杀。大肥鱼自主建群、分别私发身份、主持两夜和一次白天投票，最后在群内公布全员身份和胜方。18 次投递各执行一次，产生 33 条消息。首夜预言家查到 2 号是好人，出局后未在群里发言。4 号质疑 3 号只提标准而回避点名，最终 1、2、3 号投 4 号，4 号投 3 号。第二夜 2 号出局，狼人获胜。

第一版观察器把带座号和姓名的选票漏判为没有投票。保留首次失败报告，给选票解析补上署名与实际发言人核对。用修复后的 `auditHostedGame` 重新验算原始记录，四张票全部匹配，未发现身份简报越界或未完成的投递。原始 audit.json 的 SHA-256 为 `1e1989a9e6c1254267a60f03aea97dd97f623370f1c4d5f75bc9a9d9ee2164a8`。单局结果只能说明本次协作与信息隔离情况。

## 复验

在仓库根目录使用项目指定的 Node，准备好旧版运行时的 program 路径后执行。两个原生运行时环境变量在升级测试中分别表示升级前和升级后的程序。

```powershell
node scripts/stage-bundled-dsh.mjs
$bundle = (Resolve-Path .tools/dsh-runtime-release/dsh-runtime).Path
node scripts/stage-bundled-dsh.mjs $bundle
$env:WORLDLINEBOX_DSH_TEST_BUNDLE = $bundle
node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/unit/dsh-node-runtime.test.ts
$id = (Get-Content "$bundle/manifest.json" -Raw | ConvertFrom-Json).runtime.id
$next = (Resolve-Path ".tools/dsh-runtime-release/cache/runtimes/$id/program").Path
$old = Get-ChildItem .tools/dsh-runtime-release/cache/runtimes/*/artifact.json |
  Where-Object { (Get-Content $_.FullName -Raw | ConvertFrom-Json).version -eq '0.2.2-rc.5' } |
  Select-Object -First 1
if ($old) {
  $env:WORLDLINEBOX_BOT_DSH_PROGRAM = Join-Path $old.DirectoryName program
  $env:WORLDLINEBOX_DSH_UPGRADE_PROGRAM = $next
  node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/unit/dsh-companion-upgrade-native.test.ts
}
$env:WORLDLINEBOX_BOT_DSH_PROGRAM = $next
node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts --maxWorkers=1 tests/unit/bot-native-service.test.ts tests/unit/bot-incremental-input-native.test.ts tests/unit/bot-dsh-private-plugins-native.test.ts tests/unit/bot-dsh-shared-instance-native.test.ts tests/unit/bot-dsh-workspace-grouping-native.test.ts tests/unit/bot-experience-integration.test.ts tests/unit/dsh-bridge-subagent-native.test.ts
```
