import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';
import { developer, guide, manual } from './docs-source';

const sidebars: SidebarsConfig = {
  docsSidebar: [
    { type: 'category', label: '使用手册', collapsible: false, items: guide },
    { type: 'category', label: '开发者文档', items: developer },
    { type: 'category', label: '扩展作者手册', items: manual },
    'product-brief',
    'glossary',
  ],
};

export default sidebars;
