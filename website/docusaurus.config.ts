import { themes as prismThemes } from 'prism-react-renderer';
import type { Config } from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import { prepareDocs } from './docs-source';

const config: Config = {
  title: 'WorldlineBox',
  tagline: '世界线盒子使用手册与开发文档',
  staticDirectories: ['../docs/assets'],
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  url: 'https://whoiswennie.github.io',
  baseUrl: '/WorldlineBox/',
  organizationName: 'whoiswennie',
  projectName: 'WorldlineBox',

  i18n: {
    defaultLocale: 'zh-CN',
    locales: ['zh-CN', 'en'],
    localeConfigs: {
      'zh-CN': { label: '简体中文', htmlLang: 'zh-CN' },
      en: { label: 'English', htmlLang: 'en' },
    },
  },

  presets: [
    [
      'classic',
      {
        docs: {
          path: '.generated/docs',
          include: prepareDocs(__dirname),
          sidebarPath: './sidebars.ts',
          routeBasePath: 'docs',
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  markdown: {
    format: 'md',
    hooks: { onBrokenMarkdownLinks: 'throw', onBrokenMarkdownImages: 'throw' },
    mermaid: true,
  },

  themes: ['@docusaurus/theme-mermaid'],

  themeConfig: {
    image: 'ui/WorldlineBox-Preview.png',
    navbar: {
      title: 'WorldlineBox',
      logo: {
        alt: 'WorldlineBox Logo',
        src: 'ui/WorldlineBox-Logo.png',
        height: 32,
      },
      items: [
        { to: '/docs/intro', label: '文档', position: 'left' },
        { type: 'localeDropdown', position: 'right' },
        {
          href: 'https://github.com/whoiswennie/WorldlineBox',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: '文档',
          items: [
            { label: '使用手册', to: '/docs/intro' },
            { label: '开发者文档', to: '/docs/developer/setup' },
            { label: '扩展作者手册', to: '/docs/manual/intro' },
          ],
        },
        {
          title: '项目',
          items: [
            { label: 'GitHub', href: 'https://github.com/whoiswennie/WorldlineBox' },
            { label: '产品简报', to: '/docs/product-brief' },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} WorldlineBox contributors. MIT License.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
