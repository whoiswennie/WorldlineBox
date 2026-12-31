<div align="center">

<img src="assets/icons/startup-logo.png" alt="世界线盒子" width="144" />

# WorldlineBox · 世界线盒子

**DeepSeek Harness（DSH）启动器 · 可成长的 AI 伙伴 · 本地数字资产管理器**

[Windows 下载](https://github.com/whoiswennie/WorldlineBox/releases/latest) · [Android 客户端](https://github.com/whoiswennie/WorldlineBoxMobile) · [使用手册](docs/user-guide/README.md) · [English](README.en.md)

</div>

世界线盒子是一款面向 Windows 的本地优先桌面应用。你可以用它启动和管理 DSH，在聊天中和伙伴一起完成任务，也可以单独用它整理电脑里的图片、视频、文档和模型。

每位伙伴都有自己的角色卡、长期记忆和社交关系。比如，一起改过一篇稿子后，伙伴可以在日记里记下你们最后选了哪个标题。经过几次合作，它也可能形成自己的编辑习惯，愿意先说出不同意见，再解释理由。你可以在角色卡里查看这项变化从何而来，也可以撤回它。

## 从哪里开始

| 想做的事 | 打开这里 | 第一步 |
| --- | --- | --- |
| 运行 DSH | [启动器](docs/user-guide/dsh-launcher.md) | 打开内置的「WorldlineBox DSH」，进入 Web 工作台或终端。 |
| 认识一位伙伴 | [伙伴](docs/user-guide/companions.md) | 在「设置 → 全局模型」配置聊天模型，从「通讯录」选择伙伴，或点加号创建一个。 |
| 整理本地素材 | [资产管理](docs/user-guide/basics.md) | 新建或打开资源库，把文件夹拖进窗口，双击素材即可预览。 |

启动器和伙伴都可以在没有资源库的情况下使用。整理、搜索和预览本地文件也不需要先配置聊天模型。

## 首次使用和扫码连接

### Windows 桌面端（x64）

1. 在 [WorldlineBox 最新发布页](https://github.com/whoiswennie/WorldlineBox/releases/latest) 的 **Assets** 中下载 `WorldlineBoxSetup.exe`，运行安装向导。覆盖升级也使用这个文件。同页的 `.sha256` 文件可用于校验下载。
2. 首次启动时，应用会用随包提供的 DSH 和 Node.js 准备默认实例。等「WorldlineBox DSH」就绪即可使用。需要切换环境时，在启动器里选择另一个实例，点「设为共享执行实例」。
3. 要和伙伴聊天，在「设置 → 全局模型」配置支持 OpenAI Chat Completions 的服务并选择模型。进入「伙伴」发一条消息。如果顶部显示「DSH 未启动」，点开后选择「启动」。

安装包包含本地检索和语音识别组件。聊天、部分记忆整理和成长回顾会使用所选模型，可能产生费用。DSH 工作台和终端的账号与模型设置由 DSH 自己管理。

### 设备互传和跨电脑委托

在「设置 → 设备连接」生成本机邀请码，在另一台电脑选择「输入对方邀请码」。配对后，在「伙伴 → 通讯录」展开设备分组，点「消息与文件」直接互传，或选择对方的伙伴私聊、组群。启用盒子后，本机伙伴也可直接联系对方伙伴并接收交付。只配对可信电脑。双方可以委托对方伙伴使用应用、执行命令、读写文件、查看桌面并回传结果，使用各自的模型额度。详见[跨设备协作说明](docs/user-guide/companions.md#跨设备协作)。

### Android 手机端（可选）

[WorldlineBox Mobile 仓库](https://github.com/whoiswennie/WorldlineBoxMobile) 提供手机端说明和源码。请从 [手机端最新发布页](https://github.com/whoiswennie/WorldlineBoxMobile/releases/latest) 下载 APK。桌面端和手机端分别发布，安装包和更新说明以各自仓库为准。

1. 保持电脑端运行，在「设置 → 设备连接」确认已允许连接。
2. 同一局域网下，在手机的「附近的电脑」中选择电脑，核对连接码并在电脑上同意。也可以在电脑上显示配对二维码，用手机扫码。异地配对前，先等电脑显示远程可连接。
3. 在手机上打开已有会话，继续聊天、收发附件或查看任务进度。伙伴记忆和 DSH 任务保留在电脑端。要暂停或撤销手机授权，打开电脑端的「已配对设备」。

<details>
<summary>远程连接、通知与隐私</summary>

手机优先通过局域网连接电脑。外出时需要电脑保持联网并允许远程连接。配对二维码仅供本人使用。长期无法重连时，可在手机「设置 → 扫码修复连接」扫描电脑上的新二维码。

临时远程入口通过 [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/concepts/) 转发 SSH 加密流量。电脑经 [Pkarr](https://github.com/pubky/pkarr) 更新每台授权设备的加密地址记录。记录不包含聊天、附件或配对凭据，服务方仍可能看到访问时间、IP 和随机标识。关闭远程入口后停止更新，先前的密文可能留在公共缓存中。

手机在线时，可以在电脑的「已配对设备」里为它打开「信息推送」，同时允许 Android 通知。通话中主动共享镜头后，提问和相关画面可能发给所选视觉模型。关闭摄像头、切到后台或挂断会停止共享。

</details>

## 伙伴怎样记住经历、形成个性

| 在哪里看 | 能看到什么 |
| --- | --- |
| **记忆工作台 → 日常经历** | 私聊、伙伴之间的对话、群聊、已执行的日程和桌面陪伴记录按时间排列。不开桌面陪伴也会保留日常交互。 |
| **记忆工作台 → 日记** | 伙伴可以主动写日记，也会在空闲时把值得记住的经历整理成手记。跨日后，伙伴会按会话回看当天的日记和手记，有新发现时再写一日回顾。可以按会话、标签或关键词查找。 |
| **记忆工作台 → 整理与梦境** | 伙伴从已有日记联想到过去的经历。在这里可以阅读梦境、核对来源和审阅整理建议。 |
| **角色卡 → 人格成长、社会关系** | 查看伙伴逐渐形成的判断、表达习惯和对他人的看法。你的通讯录分组与伙伴自己对一段关系的理解分别保存。 |

「日常经历」里的整理进度会显示积压批次和下一次可能检查的时间。退出应用期间暂停处理，重新打开后会检查积压。没有新经历的日子可以留白。

**成长回顾默认关闭。** 在「角色卡 → 日程」开启后，伙伴会在有足够新材料且空闲时回看经历。一次回顾可以保留原来的看法。VCP 在聊天时按当前会话召回相关记忆，角色卡则持续提供初始设定和有依据的成长记录。

- **聊天与协作**　从「消息」进入私聊或群聊，在「通讯录」管理分组和群成员。加号旁的铃铛可以带你回到待回答的问题、授权请求和记忆建议。
- **桌面陪伴**　私聊顶部的「悬浮球」打开一个收起的头像。点头像可展开输入框、切换桌宠或进入陪伴设置。视频通话从「拨号」单独开启。
- **屏幕采集**　首次使用需要主动开启陪伴模式。若退出应用时仍在陪伴，下次启动会恢复。只想保留悬浮球时，请先暂停或结束陪伴。

详见[伙伴使用说明](docs/user-guide/companions.md)，包括日记来源、记忆撤回、语音、任务中断恢复和模型用量。

## DSH 实例与工作区

启动器可以管理多个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 运行版本和实例。伙伴共用选中的执行实例，各自保留独立工作区与话题会话。你可以在工作台查看任务，也可以从启动器管理插件、技能和终端。

- 在「运行版本 → 官方版本」查看其他可用版本。已安装的版本以启动器显示为准，仓库源码使用的内置版本见[运行时清单](resources/dsh-runtime-release.json)。
- 用 `.dshpack` 分享插件、技能和配置组合。要保留会话和工作区，请使用实例快照或完整备份。备份可能包含私人数据，分享前请核对内容。
- Windows 随包提供 Node.js、Python、Git 和 FFmpeg 等工具，可在 DSH 环境中调用。详见[启动器指南](docs/user-guide/dsh-launcher.md)和[便携工具说明](docs/developer/portable-tools.md)。

## 数字资产管理

![世界线盒子的资源库、素材画布和详情面板](docs/assets/ui/WorldlineBox-Preview.png)

- **收集与整理**　从本地导入文件或用[内置浏览器](docs/user-guide/browser.md)保存网页素材。用文件夹、标签、评分和合集整理内容，在独立窗口中并排浏览。
- **截图与录屏**　左侧栏可以随时截图、录屏。用[全局工具](docs/user-guide/browser.md#全局截图录屏与划词助手)标注截图、提取文字，或把截图直接保存到资源库。
- **查找与预览**　通过[全文搜索、筛选和相似检索](docs/user-guide/search-and-filters.md)定位素材。预览图片、音视频、文本、PDF 和 3D 模型，设置自定义封面，调整模型材质与贴图。
- **分析与同步**　按需启用 [AI 描述与标签](docs/user-guide/ai.md)或 [WebDAV 同步](docs/user-guide/sync.md)。使用外部服务前，请确认选中的文件和模型配置。
- **扩展**　[浏览器扩展](docs/user-guide/browser-extension.md)可从外部浏览器采集素材。[资产插件、自动化脚本与 MCP](docs/manual/README.md)有各自的接入方式，DSH 插件则在启动器中管理。

## 数据与备份

资源库保存在你选择的目录。伙伴的聊天和记忆保存在应用用户目录，DSH 另行管理会话和工作区。更换电脑前，请退出应用并分别备份这些数据。WebDAV 同步只覆盖资源库。撤回记忆会影响后续召回，原始聊天记录和已有备份仍可能保留。

## 从源码运行

使用 Git LFS 克隆[桌面端仓库](https://github.com/whoiswennie/WorldlineBox)，在项目根目录运行以下 Windows 脚本。环境脚本会按 [`.nvmrc`](.nvmrc) 准备项目专用的 Node.js，无需替换系统里的 Node.js。

| 脚本 | 用途 |
| --- | --- |
| `01-Setup-Environment.bat` | 首次联网准备工具、依赖、原生模块和模型资源。更新后若依赖锁或工具清单变化，请重新运行。 |
| `02-Start-Development.bat` | 检查环境并启动开发版。默认与安装版共用 `%APPDATA%\WorldlineBox`，测试时可用 `WORLDLINEBOX_USER_DATA_PATH` 指定独立的绝对路径。 |
| `03-Build-Installer.bat` | 执行类型检查、应用打包和产物校验，生成 `out/make/inno/WorldlineBoxSetup.exe` 和校验文件。 |

打包前如需清理旧导出，先用 `npm run clean:out -- --dry-run` 预览，再用 `npm run clean:out` 清空本项目的 `out` 目录。请先备份要保留的安装包，并等正在运行的构建结束。

开发检查可运行 `npm run typecheck`、`npm run lint` 和 `npm run test:bot:quick`。真实模型测试 `npm run test:bot:real` 会使用配置的模型服务，可能产生费用。

[开发文档](docs/developer/README.md) · [构建与打包](docs/developer/build-packaging.md) · [故障排查](docs/user-guide/troubleshooting.md)

## 许可与致谢

世界线盒子自有代码采用 [MIT 许可](LICENSE)。感谢 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供执行环境，[VCPToolBox](https://github.com/lioensky/VCPToolBox) 和 [VCPChat](https://github.com/lioensky/VCPChat) 提供记忆与上下文组件，以及 dolag233 和 [Serpent](https://github.com/dolag233/Serpent) 贡献者提供资产管理基础。

Windows 随包提供的大肥鱼和月见八千代 Live2D 模型已获作者授权。上游代码、模型、工具和素材各自适用的许可与署名见[第三方声明](THIRD_PARTY_NOTICES.md)。
