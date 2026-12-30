# 内置 DSH 0.4.0-rc.2 升级验收

Windows x64 的[内置清单](../../resources/dsh-runtime-release.json)固定使用 [DeepSeek Harness 0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.2)，对应提交 [29eacede](https://github.com/deepseek-ai/deepseek-harness/commit/29eacede0b60be1d4943f53ab40854d55a207ffd)。清单中的 npm 完整性值和源包 SHA-256 均已核对。

## 构建与复验

在仓库根目录执行 `node scripts/stage-bundled-dsh.mjs` 生成离线包，再执行 `node scripts/stage-bundled-dsh.mjs .tools/dsh-runtime-release/dsh-runtime` 校验。下表记录本次构建，重新构建时以生成的 `manifest.json` 为准。

| 项目 | 本次构建 |
| --- | --- |
| Node.js / npm | 24.23.0 / 11.21.3 |
| 运行时 | 44,133 个文件，共 772,536,078 字节 |
| runtime.7z | 142,741,815 字节 |
| 归档 SHA-256 | `08d480ee8f301c034188a78737e47178d9180a7c1f4060a3a6be393cf30d4346` |
| 依赖锁 SHA-256 | `e1d5be48e9997f3c63622adf687d8181146b5480c51edfc00c761c2d25938fa0` |

运行时顶层的 381 个 `@deepseek-ai/dsh` 和 `@deepseek-ai/dsh-*` 包均为 `0.4.0-rc.2`。[桥接器清单](../../resources/dsh-bridge/package.json)声明的 `>=0.4.0-rc.1` 是最低兼容版本。RC.2 沿用了桥接器使用的会话、工作区及插件接口，独立实例可以保留原有版本。

## 验证范围

- [离线安装](../../tests/unit/dsh-node-runtime.test.ts)在禁止下载的临时环境解包并运行官方 CLI，冷启动后复用同一版本。[完整性测试](../../tests/unit/dsh-runtime-sealed-native.test.ts)在真实 Host 启停前后逐文件复验。
- [跨版本升级](../../tests/unit/dsh-companion-upgrade-native.test.ts)先在 RC.1 安装示例插件并完成任务，再升级至 RC.2。在同一会话继续调用插件，核对历史前缀、附件、配置、技能和回执，重复请求未再次调用模型或工具。
- [工作台待机](../../tests/e2e/dsh-workbench-standby.test.ts)验证默认实例在后台预加载，启动器和伙伴入口复用同一页面。关闭窗口后恢复静音待机，停止 Host 时释放窗口。
- [工作区和会话跳转](../../tests/unit/bot-dsh-workspace-grouping-native.test.ts)在 Chromium 中延迟会话列表返回，检查启动恢复不会覆盖伙伴指定的会话，再从常驻页面跳回另一条会话，确认已完成工具轮次的分支按钮可用。

测试使用隔离配置和本地模拟模型服务，未访问用户的实例、账户或会话。上游对新文本文件权限的调整适用于 POSIX，本次 Windows 验收未覆盖 POSIX 权限行为。
