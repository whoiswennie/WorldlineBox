import React from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';

export default function Home() {
  const zh = useDocusaurusContext().i18n.currentLocale === 'zh-CN';
  const title = zh ? '世界线盒子文档' : 'WorldlineBox documentation';
  const guides = [
    ['user-guide/installation', '安装与升级', 'Installation'],
    ['user-guide/dsh-launcher', 'DSH 启动器', 'DSH launcher (中文)'],
    ['user-guide/companions', '伙伴与持续聊天', 'Companions'],
    ['user-guide/browser', '浏览器与全局网络', 'Browser and network'],
    ['developer/setup', '开发环境搭建', 'Developer setup'],
    ['manual/intro', '插件、脚本与 MCP', 'Plugins, scripts and MCP (中文)'],
  ];
  return <Layout title={title}>
    <main className="container docs-home">
      <h1>{title}</h1>
      <p>{zh ? '从安装桌面应用开始，配置共享执行实例，再和第一位伙伴聊天。'
        : 'Install the desktop app, configure a shared runtime and start your first conversation.'}</p>
      <Link className="button button--primary" to="/docs/intro">{zh ? '查看使用手册' : 'Open user guide'}</Link>
      <nav aria-label={title}>
        {guides.map(([to, cn, en]) => <Link key={to} to={'/docs/' + to}>{zh ? cn : en}</Link>)}
      </nav>
    </main>
  </Layout>;
}
