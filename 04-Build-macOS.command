#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  printf '%s\n' '此脚本须在 Apple Silicon Mac 的原生 arm64 环境运行。' >&2
  exit 1
fi

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  printf '%s\n' '请先安装 .nvmrc 指定的 arm64 Node.js 和 npm。' >&2
  exit 1
fi
pinned_node=$(tr -d '\r\n' < .nvmrc)
if [[ "$(node -p 'process.arch + ":" + process.versions.node')" != "arm64:$pinned_node" ]]; then
  printf '请切换到 arm64 Node.js %s 后重试。\n' "$pinned_node" >&2
  exit 1
fi

node <<'NODE'
const { runtime } = require('./resources/embedding-models/manifest.json');
if (!runtime.platforms['darwin-arm64']) {
  console.error('无法构建 macOS 安装包：嵌入模型清单缺少已验证的 darwin-arm64 运行时。');
  process.exit(1);
}
NODE

if [[ ! -x node_modules/.bin/electron-forge ]]; then
  printf '%s\n' '请先运行 npm ci 安装项目锁定的依赖。' >&2
  exit 1
fi

version=$(node -p 'require("./package.json").version')
npm run typecheck
npm run release:package
npm run release:e2e:packaged
npm run make -- --skip-package --targets @electron-forge/maker-dmg

cd out/make
built_dmg="WorldlineBox-$version-arm64.dmg"
release_dmg="WorldlineBox-darwin-arm64-$version-package.dmg"
hdiutil verify "$built_dmg"
mv -f -- "$built_dmg" "$release_dmg"
shasum -a 256 "$release_dmg" > "$release_dmg.sha256"
printf '安装盘：out/make/%s\nSHA-256：out/make/%s.sha256\n' "$release_dmg" "$release_dmg"
