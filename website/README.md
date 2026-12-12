# WorldlineBox 文档站

在仓库根目录使用项目指定的 Node.js 版本运行以下命令。文档站单独安装依赖，使用自己的锁文件。

```sh
npm --prefix website ci
npm --prefix website run typecheck
npm --prefix website run build
npm --prefix website run serve
```

本地预览地址为 [中文首页](http://localhost:3000/WorldlineBox/) 和 [英文首页](http://localhost:3000/WorldlineBox/en/)。构建产物位于 `website/build/`。构建时会检查站内链接、锚点和 Markdown 图片。

## 更新页面

1. 在仓库根目录的 `docs/` 编辑 Markdown。英文翻译与原文并排存放，如 `user-guide/browser.en.md`。
2. 新页面需加入 `website/docs-source.ts` 的公开列表。没有英文正文时，提供英文导航标题，页面会标注正文仅有中文。
3. 重新启动 `npm --prefix website start` 或重新构建以刷新文档副本。不要直接编辑 `website/.generated/` 和 `website/i18n/en/docusaurus-plugin-content-docs/current/` 中的生成文件。

导航翻译位于 `website/i18n/en/` 下的 JSON 文件。未列入站点的开发资料通过仓库链接打开。
