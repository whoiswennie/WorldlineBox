# 内置 DSH 0.4.0-rc.1 升级验收

世界线盒子使用 [DeepSeek Harness 0.4.0-rc.1 候选版](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)。上游标签和本地源码对应 [a27af8b](https://github.com/deepseek-ai/deepseek-harness/commit/a27af8b2726eccfcbdbffc1c79b5100248bb81bc)。[内置清单](../../resources/dsh-runtime-release.json)固定了官方 npm 包、Node 范围、npm 完整性值和源包 SHA-256。

## Windows x64 构建

| 项目 | 本次构建 |
| --- | --- |
| Node / npm | 24.23.0 / 11.21.3 |
| 桥接器 | 1.1.1 |
| 运行时 | 44,063 个文件，共 772,258,044 字节 |
| runtime.7z | 142,764,879 字节 |
| 归档 SHA-256 | `cd970c10efe7abb7a07a2f8a01abb73513cb1ed268f266deee5df9189b6c370d` |
| 依赖锁 SHA-256 | `11b07f7de34522aedcadbf6fccccfd6c580c029ee3be31d81cc7c6a4c4e01de5` |

在仓库根目录用 `node scripts/stage-bundled-dsh.mjs` 构建。用 `node scripts/stage-bundled-dsh.mjs .tools/dsh-runtime-release/dsh-runtime` 按当前清单复验。后续构建以各自的 `manifest.json` 为准。

## 桥接与迁移

- 原生工作区用会话归属和默认环境识别。保留用户改名、其他资源目录和独立任务的工作目录。多个工作区共用同一主目录时，未归属的会话不会被随意分配。工作台删除会话时，桥接器按 DSH 提供的会话集合释放写入句柄。
- 伙伴调用使用当前工具注册表和原生子代理树。撤销应用会同时撤销执行和后续声明。生成压缩摘要时，桥接器从发送给模型的请求中移除旧伙伴指令和工具声明，保留原生检查点指令及会话记录。
- 通过 `dsh_plugins_read` 的 `detail` 查询 `auxiliary-model`，可查看共享模型和标题、翻译、时间线报告、自动审查的设置。修改使用原有审批流程、对应命名空间和最新修订号。自动电脑操作通过工作台插件详情页控制。
- 离线清理仍能读取尚未迁移的工作区索引。日志按不可变的会话头判断归属，混合工作区和仍被使用的环境会保留。

## 验证范围

[工作台待机测试](../../tests/e2e/dsh-workbench-standby.test.ts)使用 `WORLDLINEBOX_DSH_STARTUP_MANAGER` 指向的测试运行时，在隔离配置中检查默认实例预加载、静音、两个入口重用同一页面以及停止时释放窗口。原生工作区测试在设置 `WORLDLINEBOX_WORKBENCH_CHROMIUM` 后还会延迟会话列表响应，验证启动时恢复的历史选择不会覆盖伙伴请求的会话。DSH 在没有历史选择时可以初始化空白会话，重复打开时会复用它。

在临时目录启动真实 DSH Host。先用 0.3.0-rc.5 和之前的桥接器安装示例插件、运行任务，再切到新版。核对工作区 ID、主目录、会话 ID、历史前缀、回执、附件和插件数据，重放相同请求不增加模型请求，升级后同一会话可再次调用插件。复验用例见 [跨版本升级](../../tests/unit/dsh-companion-upgrade-native.test.ts)、[工作区](../../tests/unit/bot-dsh-workspace-grouping-native.test.ts)、[工作台与压缩](../../tests/unit/bot-compaction-sync-native.test.ts)、[应用撤销](../../tests/unit/companion-apps-native.test.ts)和[插件管理](../../tests/unit/dsh-management-native.test.ts)。

模型响应由本地测试服务提供。运行包的离线导入、完整性和独立启动分别由 [离线安装测试](../../tests/unit/dsh-node-runtime.test.ts)和[运行时校验测试](../../tests/unit/dsh-runtime-sealed-native.test.ts)覆盖。测试使用隔离配置，未升级用户当前运行中的实例。
