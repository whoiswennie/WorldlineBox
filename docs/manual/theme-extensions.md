# 制作与管理扩展主题

在「通用设置 → 外观」中打开「制作规范」，可以查看当前版本支持的基础主题和颜色字段。下载[月海示例](moon.wlb-theme.json)，在「导入」中选中该文件，即可切换到月海。建议分别查看浅色和深色模式下的正文、按钮与选中状态。

## 文件规范

使用 UTF-8 编码的 JSON，建议以 `.wlb-theme.json` 结尾，大小不超过 64 KiB。文件只包含以下六个必填字段。

| 字段 | 取值 |
| --- | --- |
| `format` | 固定为 `"worldlinebox.theme"` |
| `version` | 数字 `1` |
| `name` | 1 至 40 个字符的主题名 |
| `base` | 内置主题 ID，如 `soft`。扩展继承它的配色和内置背景 |
| `light` | 浅色模式下要修改的颜色，全部继承时填 `{}` |
| `dark` | 深色模式下要修改的颜色，全部继承时填 `{}` |

颜色字段只接受制作规范列出的键，例如 `--ui-surface-pane` 控制面板背景，`--ui-content-primary` 控制正文，`--ui-action-accent` 控制强调色。颜色值支持 `#RGB`、`#RGBA`、`#RRGGBB`、`#RRGGBBAA` 和 `transparent`。文件不携带图片、视频、路径、网址、脚本或 CSS 表达式。

## 分类与编辑

- 内置主题和内置分类只读。调整内置配色会创建扩展副本。也可以先选择基础主题，再点「新建主题」为副本命名。
- 搜索支持名称、ID 和分类名。选中扩展分类后，新建或导入的主题会进入该分类。分类只在当前设备保存，导出时不写入文件。
- 每次导入都创建独立主题。每张扩展卡片下方都有「导出」和「删除」，无需先切换主题。删除前会提示确认，删除正在使用的主题后会切回它的基础主题。选中扩展后还可以编辑、重命名和移动。删除分类会把其中的主题移到「未分类」。
- 最多保存 48 个扩展主题和 48 个自建分类。分类名最长 24 个字符。

## 通过伙伴制作

在聊天中启用「盒子」，可以直接提出要求，例如「参考柔和主题做一款蓝色的月海主题，亮色用浅蓝面板，暗色用深蓝面板，放进海洋分类并切换过去」。

伙伴通过 `box_appearance` 依次执行下列操作。每行示例是一次调用的参数，示例中的主题和分类 ID 应替换成实际返回的值。

| 操作 | 参数 |
| --- | --- |
| 查询当前设置和完整目录 | `{}` |
| 搜索并查看匹配项 | `{"search":"水墨"}` |
| 切换主题 | `{"profile":"shuimo-danqing"}` |
| 查看文件规范、基础主题 ID、颜色键和示例 | `{"userTheme":{"action":"spec"}}` |
| 从工作区导入并选用 | `{"userTheme":{"action":"import","workspacePath":"moon.wlb-theme.json"}}` |
| 导出完整文件内容 | `{"userTheme":{"action":"export","id":"user-123"}}` |
| 更新已有扩展 | `{"userTheme":{"action":"update","id":"user-123","workspacePath":"moon.wlb-theme.json"}}` |
| 新建分类 | `{"category":{"action":"create","name":"海洋"}}` |
| 移动主题 | `{"category":{"action":"move","themeId":"user-123","id":"category-456"}}` |
| 分类改名 | `{"category":{"action":"rename","id":"category-456","name":"蓝色海洋"}}` |
| 删除分类 | `{"category":{"action":"delete","id":"category-456"}}` |

导入或更新时，在 `workspacePath`、`attachmentId` 和完整的 `json` 字符串中选用一种。更新前先导出，在返回的 `extension` 上修改，保留其余字段。导入后从 `profile` 读取新主题 ID，创建分类后从 `changedCategoryId` 读取分类 ID。移动时将分类 `id` 设为 `null` 可移回「未分类」。
