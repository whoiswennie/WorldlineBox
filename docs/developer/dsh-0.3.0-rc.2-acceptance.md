# 内置 DSH 0.3.0-rc.2 升级验收

2026 年 12 月 15 日在 Windows x64 上验证。WorldlineBox 的[内置清单](../../resources/dsh-runtime-release.json)固定了 [DSH 0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2) 对应的官方 npm 包、Node 版本范围、SHA-512 和源包 SHA-256。上游标签对应 [3c8592f541](https://github.com/deepseek-ai/deepseek-harness/commit/3c8592f5417a5cb74e52832ac656260f3a3b58ee)。

## 本次构建

| 项目 | 实测 |
| --- | --- |
| Node / npm | 24.23.0 / 11.21.3 |
| 运行时文件 | 43,324 个，共 768,642,821 字节 |
| runtime.7z | 142,059,512 字节 |
| 压缩包 SHA-256 | `8e001a4f8da39b83467d63f8a8becfdd0b74ebff89f2b0ca46684ed861aa32bd` |
| 依赖锁 SHA-256 | `4d76ab05cc53e85717bbf8466be9177fbaf47e555d1309e9e2c113ad59d5d65f` |

后续构建应按当次生成的 `manifest.json` 校验归档。

## 验收结果

- 在空目录离线安装，核对 CLI 版本。冷启动后复用同一份运行时并通过完整校验。
- 从 RC.1 升级临时共享实例，保留原生会话、历史、附件、技能、工作区、插件及其状态。重复事件复用原回执，新事件在同一会话内继续调用插件。
- 在原生工作台检查「插件 → 内置插件配置 → 自动电脑操作」。默认关闭，打开后伙伴能发现 `cua_run_code`，关闭后工具从可用列表移除。Windows 辅助程序 `dsh-cua-windows.exe` 的 Authenticode 签名有效。
- 另用本地模拟模型通过伙伴发起一次 `cua_run_code` 调用，只执行 `cua.getCapabilities()` 并读取返回值。Windows 提供方报告 25 个方法。没有授权或操作实际应用，也没有使用在线模型。

## 复验

准备好项目指定的 Node、已安装的 Playwright Chromium 和旧版 RC.1 运行时缓存，在仓库根目录运行以下命令。最后一项测试覆盖工作台开关和伙伴工具发现。

```powershell
node scripts/stage-bundled-dsh.mjs
$base = (Resolve-Path '.tools/dsh-runtime-release').Path
$env:WORLDLINEBOX_DSH_TEST_BUNDLE = "$base/dsh-runtime"
node scripts/stage-bundled-dsh.mjs $env:WORLDLINEBOX_DSH_TEST_BUNDLE
node scripts/run-vitest-with-electron.mjs run tests/unit/dsh-node-runtime.test.ts
$id = (Get-Content "$base/dsh-runtime/manifest.json" -Raw | ConvertFrom-Json).runtime.id
$old = Get-ChildItem "$base/cache/runtimes/*/artifact.json" |
  Where-Object { (Get-Content $_.FullName -Raw | ConvertFrom-Json).version -eq '0.3.0-rc.1' } |
  Select-Object -First 1
if (!$old) { throw '需要 0.3.0-rc.1 运行时缓存' }
$env:WORLDLINEBOX_BOT_DSH_PROGRAM = Join-Path $old.DirectoryName program
$env:WORLDLINEBOX_DSH_UPGRADE_PROGRAM = "$base/cache/runtimes/$id/program"
node scripts/run-vitest-with-electron.mjs run tests/unit/dsh-companion-upgrade-native.test.ts
$env:WORLDLINEBOX_BOT_DSH_PROGRAM = $env:WORLDLINEBOX_DSH_UPGRADE_PROGRAM
$env:WORLDLINEBOX_WORKBENCH_CHROMIUM = node -p "require('playwright').chromium.executablePath()"
node scripts/run-vitest-with-electron.mjs run tests/unit/dsh-computer-use-native.test.ts
```

若使用其他版本的 Chromium，将 `WORLDLINEBOX_WORKBENCH_CHROMIUM` 指向实际的 `chrome.exe`。本次使用本机已有的 Playwright Chromium 1234。
