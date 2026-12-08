# Windows 启动器的便携工具

安装包携带 Node.js 24.23.0、npm 11.21.3、pnpm 11.7.0、CPython 3.13.12（完整标准库、pip 25.3、ensurepip、venv）、Git for Windows 2.48.1、FFmpeg / ffplay / ffprobe 8.0.1 essentials。开发环境和安装包统一使用 Node.js 24.23.0 LTS，满足 DSH 0.2.3-alpha.3 的 `^24.22.3 || >=26.13.1` 要求。

工具内容位于 `resources/portable-tools/win32-x64`，属于忽略的二进制构建输入。`resources/portable-tools/manifests/win32-x64.json` 是纳入 Git 的完整逐文件清单，记录各文件的相对路径、大小和 SHA-256；`resources/portable-tools/tool-lock.json` 锁定其精确字节摘要，`download-lock.json` 固定公开下载来源。普通 clone 会取得这三份元数据和获取脚本，不依赖维护者电脑的安装目录。清单固定 LF 行尾，Windows checkout 不会使摘要漂移。Forge 打包前按原锁清单导出至 `.tools/portable-release/<构建 ID>/resources`，逐项核对原文件及导出文件的字节，再实际运行各工具。开发目录额外生成的缓存保留在原处，不更新锁文件，也不进入安装包。最终包验证再次检查完整文件树；缺失或改变任一已锁定文件仍会使打包失败。

开发入口的 `ensure` 仍核对每个已锁定文件，只允许额外存在由清单内 Python 标准库模块派生的 `__pycache__/*.cpython-313.pyc`，避免正常运行生成缓存后无法再次启动。显式 `verify` 与安装包验证继续要求文件树完全一致，发布副本不含这些新增缓存。

运行 `01-Setup-Environment.bat` 时，缺少便携工具包或本地清单与当前 Git 版本的锁不匹配，会自动准备当前版本工具。`resources/portable-tools/download-lock.json` 固定 Node.js 官方 ZIP、CPython 官方 NuGet 包、npm Registry 的 pnpm 包、Git for Windows PortableGit 和 Gyan FFmpeg 发布包的 URL 与 SHA-256；下载缓存位于 `.tools/portable-downloads`。下载后使用同一 staging 规则构建工具目录，再核对 `tool-lock.json` 中已审查的完整清单哈希。普通获取流程不改写锁文件，不从系统 PATH 收集任意版本的程序。

`git pull` 不会更新被忽略的二进制工具目录。若拉取后清单锁变化，`02` 开发启动与 `03` 打包会在打开应用之前提示运行 `01`，不再让用户进入启动器不可用的页面。只需更新工具而无需重新安装 npm 依赖时，可使用固定 Node 运行 `scripts/acquire-portable-tools.mjs --repair`，或在 Node 环境中运行 `npm run tools:repair`。

显式修复先在独立临时目录下载、校验完整工具包和运行版本探针；只有新清单完全匹配已提交的锁后才替换本地目录。旧包保留在 `.tools/portable-tool-backups/bundle-*/win32-x64`，替换失败会恢复旧目录。下载、解压或校验失败不移动旧目录，不自动提升锁，也不修改实例及用户数据。普通 `tools:acquire` 继续拒绝覆盖已有目录，`--repair` 与 `--promote-reviewed-sources` 不能合用。

可运行 `npm run tools:test-reproduction` 验证工具目录的独立重建：脚本在临时工作区复制仓库清单、获取脚本及已锁定的 npm 解压依赖，从缓存中经 SHA-256 复核的发行包（缺失时重新下载）重建完整目录，执行所有版本探针并逐文件校验，最后确认没有改写锁。它不复制当前工具目录，不修改应用数据，结束时移除自身临时工作区。此验收专门验证工具获取与重建，不替代整套 npm 环境准备或安装包构建。

需要代理时，可以在项目目录运行：

```bat
01-Setup-Environment.bat -Proxy http://127.0.0.1:7897
```

也可设置 `WORLDLINEBOX_PROXY`，或沿用已有的 `HTTP_PROXY` / `HTTPS_PROXY`。便携工具使用项目固定 Node.js 的流式下载器，并对连接中断执行有上限的重试，避免 Windows curl 的 Schannel 下载中断导致首次准备失败。代理只作用于该脚本及其子进程，不修改 Windows 全局代理或 npm 用户配置。

维护者手动准备其他已审查的便携发行版时，仍可使用 `npm run tools:stage` 并明确指定展开目录：

```powershell
node scripts/portable-tools.mjs stage --node C:/path/node-v24.23.0-win-x64 --python C:/path/Python313 --git C:/path/PortableGit --pnpm C:/path/pnpm --ffmpeg C:/path/ffmpeg-8.0.1-essentials_build
node scripts/portable-tools.mjs verify
```

默认获取流程使用上述固定的公开发行包，包含完整 CPython 标准库、pip 25.3、ensurepip 与 venv。准备便携工具的过程只解压和复制文件，不运行下载的安装器，也不读取用户凭据或修改系统 PATH。Python 排除额外第三方模块；Git 排除用户系统配置。包内的 `DOWNLOADS.json` 保留精确下载来源，`SOURCES.md` 和原组件许可证一同打包。重新准备其他工具版本必须审查版本约束和新锁文件；维护者更新下载配方后，可显式执行 `node scripts/acquire-portable-tools.mjs --promote-reviewed-sources` 生成待审查的新清单锁，此操作不会由 `01` 自动调用。

`resolvePortableTools()` 在开发目录与安装包 resources 中使用同一布局，校验编译进程序的清单哈希及入口程序。`portableToolEnvironment()` 只为子进程添加工具 PATH、Git 自有 CA 和执行目录，移除外部 PYTHONHOME / PYTHONPATH；完整 CPython 通过自身路径查找标准库。没有强制设置 PYTHONHOME，实例创建的 venv 可以正常生效。

Windows 安装器在复制新版文件前清理安装目录下随包的 `node/node_modules/npm`。覆盖升级时，旧 npm 遗留的嵌套依赖可能优先于新依赖被载入，即使 `npm --version` 能正常返回，安装 DSH 时仍可能报错。DSH 的实例、已安装运行版本和下载缓存保存在独立的用户数据目录。

安装 DSH 时，启动器会在下载版本包前核对完整的随包 npm 文件清单和 SHA-256，并检查该发行版声明的 Node.js 约束。预下载连续三分钟没有进展时会退出预下载进程，交由 npm 按同一份依赖锁安装并校验完整性。npm 解析依赖和安装也有无进展超时，用户主动暂停的时段不计入。

`tests/unit/portable-tools.test.ts` 实际验证最小系统 PATH 下的 Node、pip、Python venv、Git 本地仓库复制以及三种媒体命令。Python 包含的 pip.cmd 使用相对路径，不带源机器的 Python 安装路径。旧工程的资产媒体 bundle 仍独立管理，不被这个 GPL 命令行工具包替换。

发布来源与许可证见根目录 `THIRD_PARTY_NOTICES.md` 和随工具包 `SOURCES.md`。公开分发 GPL Git / FFmpeg 构建时须一并提供其对应源码和所启用依赖的源码；工具清单并不替代这项分发义务。
