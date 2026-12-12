import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Only the public manual belongs in the site. Keep internal logs, release
// evidence and local working files outside Docusaurus' content tree.
export const guide = [
  'README', 'installation', 'dsh-launcher', 'companions', 'browser', 'music',
  'basics', 'search-and-filters', 'sync', 'ai', 'browser-extension', 'plugins',
  'automation', 'troubleshooting',
].map(name => 'user-guide/' + name);
export const developer = [
  'setup', 'architecture', 'application-navigation', 'dsh-launcher',
  'superagent-bot-runtime-guide', 'testing', 'build-packaging', 'contributing',
].map(name => 'developer/' + name);
export const manual = [
  'README', 'plugins/development', 'plugins/best-practices', 'plugins/api-reference',
  'plugins/distribution-and-updates', 'scripts/development', 'scripts/api-reference',
  'mcp/development', 'mcp/api-reference',
].map(name => 'manual/' + name);
const sources = [...guide, ...developer, ...manual, 'product-brief', 'glossary'].map(id => id + '.md');
const slugs: Record<string, string> = {
  'user-guide/README.md': '/intro',
  'manual/README.md': '/manual/intro',
};
const englishTitles: Record<string, string> = {
  'user-guide/dsh-launcher.md': 'DSH launcher',
  'user-guide/music.md': 'Music player',
  'developer/application-navigation.md': 'Application navigation',
  'developer/dsh-launcher.md': 'DSH Web Host',
  'developer/superagent-bot-runtime-guide.md': 'Companion runtime',
  'manual/README.md': 'Plugins, scripts and MCP',
  'manual/mcp/development.md': 'MCP development',
  'manual/mcp/api-reference.md': 'MCP API reference',
  'manual/plugins/development.md': 'Plugin development',
  'manual/plugins/api-reference.md': 'Plugin API reference',
  'manual/plugins/distribution-and-updates.md': 'Distribution and updates',
  'manual/plugins/best-practices.md': 'Plugin best practices',
  'manual/scripts/development.md': 'Script development',
  'manual/scripts/api-reference.md': 'Script API reference',
  'glossary.md': 'Glossary',
  'product-brief.md': 'Product brief',
};

export function prepareDocs(site: string) {
  const root = path.resolve(site, '..');
  const repository = 'https://github.com/whoiswennie/WorldlineBox';
  const docs = path.join(root, 'docs');
  for (const file of sources) {
    for (const en of [false, true]) {
      const translation = file.replace(/\.md$/, '.en.md');
      const source = en && existsSync(path.join(docs, translation)) ? translation : file;
      const original = readFileSync(path.join(docs, source), 'utf8');
      // Keep the title first so Docusaurus can derive sidebar and page titles.
      const body = en && source === file
        ? original.replace(/^# (.+)$/m, (_, title) =>
          '# ' + (englishTitles[file] ?? title) + ' (中文)\n\n> This guide is currently available in Simplified Chinese only.')
        : original;
      // The repository stores both languages side by side. Docusaurus expects
      // identical relative filenames and links in each locale.
      const content = body.replace(/\]\(([^)\s:]+?)(#[^)]*)?\)/g, (match, link: string, hash = '') => {
        const target = path.posix.join('docs', path.posix.dirname(file), link);
        if (target.startsWith('docs/assets/')) return '](/' + target.slice('docs/assets/'.length) + hash + ')';
        if (!link.endsWith('.md')) return match;
        const canonical = link.replace(/\.en\.md$/, '.md');
        if (sources.includes(path.posix.join(path.posix.dirname(file), canonical))) return '](' + canonical + hash + ')';
        if (!existsSync(path.join(root, target))) throw Error('Missing link in ' + source + ': ' + link);
        return '](' + repository + '/blob/main/' + target + hash + ')';
      });
      const header = [
        '---', 'custom_edit_url: ' + repository + '/edit/main/docs/' + source,
        ...(slugs[file] ? ['slug: ' + slugs[file]] : []), '---', '',
      ].join('\n');
      const folder = en ? 'i18n/en/docusaurus-plugin-content-docs/current' : '.generated/docs';
      const output = path.join(site, folder, file);
      mkdirSync(path.dirname(output), { recursive: true });
      if (!existsSync(output) || readFileSync(output, 'utf8') !== header + content) {
        writeFileSync(output, header + content);
      }
    }
  }
  return sources;
}
