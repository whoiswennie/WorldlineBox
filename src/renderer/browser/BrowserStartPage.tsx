import { useId, useRef, useState } from 'react';
import type { BrowserState } from '../../shared/browser';
import type { BrowserAiRequest } from '../../shared/browser-ai';
import { Icon, type IconName } from '../Icons';
import { useLocale } from '../i18n';
import { BrowserSourceCard } from './BrowserSourceCard';
import brandLogo from '../../../assets/icons/startup-logo.png';

type Mode = 'browse' | 'search' | 'fetch' | 'research';
type Shortcut = 'bookmarks' | 'history' | 'downloads' | 'ai';
const modes: { id: Mode; icon: IconName; zh: string; en: string }[] = [
  { id: 'browse', icon: 'globe', zh: '直接浏览', en: 'Browse' },
  { id: 'search', icon: 'search', zh: 'DeepSeek 搜索', en: 'DeepSeek Search' },
  { id: 'fetch', icon: 'file-text', zh: '抓取阅读', en: 'Fetch & read' },
  { id: 'research', icon: 'sparkles', zh: 'AI 联网研究', en: 'AI research' },
];
const shortcuts: { id: Shortcut; icon: IconName; zh: string; en: string }[] = [
  { id: 'bookmarks', icon: 'star', zh: '收藏夹', en: 'Bookmarks' },
  { id: 'history', icon: 'clock', zh: '历史记录', en: 'History' },
  { id: 'downloads', icon: 'download', zh: '下载记录', en: 'Downloads' },
  { id: 'ai', icon: 'message-circle', zh: 'AI 助手', en: 'AI assistant' },
];

export function BrowserStartPage({ state, navigate, start, settings, reset, openPanel }: {
  state: BrowserState; navigate(url: string): void;
  start(mode: Extract<BrowserAiRequest, { type: 'ai.start' }>['mode'], query: string): void;
  settings(): void; reset(): Promise<boolean>; openPanel?(panel: Shortcut): void;
}) {
  const zh = useLocale().locale === 'zh-CN';
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState<Mode>();
  const [resetting, setResetting] = useState(false);
  const { config, task, page } = state.ai ?? {};
  // Only an untouched start page follows configuration changes. A draft must
  // never silently switch between the default search engine and DeepSeek.
  const mode = choice ?? (config?.hasSearchKey || page ? 'search' : 'browse');
  const engine = { bing: 'Bing', baidu: zh ? '百度' : 'Baidu', duckduckgo: 'DuckDuckGo' }[state.preferences.searchEngine];
  const needsKey = (mode === 'search' || mode === 'fetch') && !config?.hasSearchKey;
  const needsModel = mode === 'research' && !config?.hasModel;
  const working = mode !== 'browse' && (task?.status === 'running' || task?.status === 'approval');
  const tooLong = mode === 'search' && [...query.trim()].length > 128;
  const disabled = !needsKey && (working || needsModel || !query.trim() || tooLong);
  const clear = async () => {
    setResetting(true);
    try {
      if (await reset()) { setQuery(''); setChoice(undefined); input.current?.focus(); }
    } finally { setResetting(false); }
  };
  const submit = () => {
    if (disabled) return;
    if (needsKey) settings();
    else if (mode === 'browse') navigate(query.trim());
    else start(mode, query.trim());
  };
  const labels = {
    browse: { placeholder: zh ? '搜索或输入网址' : 'Search or enter a URL', action: zh ? '前往' : 'Go',
      hint: zh ? '网址直接打开，关键词由 ' + engine + ' 搜索。' : 'Open a URL or search with ' + engine + '.' },
    search: { placeholder: zh ? '输入关键词查找网页和来源' : 'Search the web for sources', action: zh ? '搜索' : 'Search',
      hint: zh ? 'DeepSeek 将接收搜索词，并在这里列出来源。' : 'DeepSeek receives your query and lists sources here.' },
    fetch: { placeholder: zh ? '粘贴公开网页链接' : 'Paste a public URL', action: zh ? '读取' : 'Read',
      hint: zh ? 'DeepSeek 将访问此链接并提取网页正文。' : 'DeepSeek opens the link and extracts the page text.' },
    research: { placeholder: zh ? '想让 AI 调查什么？' : 'What should AI research?', action: zh ? '研究' : 'Ask AI',
      hint: zh ? '由全局模型分析，进度和回答会显示在 AI 侧栏。' : 'Follow the model’s progress and answers in the AI sidebar.' },
  }[mode];
  let hint = labels.hint;
  if (needsKey) hint = zh ? '请先在浏览器设置中添加 DeepSeek 密钥。' : 'Add a DeepSeek key in browser settings first.';
  else if (needsModel) hint = zh ? '请先打开应用设置，在「全局模型」中配置模型。' : 'Configure a model in app settings under Global model.';
  else if (tooLong) hint = zh ? '请将搜索词缩短到 128 个字符以内。' : 'Shorten the query to 128 characters or fewer.';
  else if (working) hint = task?.stage || (zh ? '正在处理上一个请求…' : 'Finishing your previous request…');

  return <div className={'browser-start' + (page ? ' has-results' : '')}>
    <div className="browser-start-content">
      {!page && <header className="browser-start-intro">
        <img src={brandLogo} alt="WorldlineBox" />
        <h1>{zh ? '探索网络' : 'Explore the web'}</h1>
      </header>}
      <form className="browser-start-search" role="search" onSubmit={event => { event.preventDefault(); submit(); }}>
        <div className="browser-start-modes" role="group" aria-label={zh ? '搜索方式' : 'Search mode'}>
          {modes.map(item => <button key={item.id} type="button" aria-pressed={mode === item.id}
            onClick={() => { setChoice(item.id); input.current?.focus(); }}>
            <Icon name={item.icon} size={16} />{zh ? item.zh : item.en}
          </button>)}
        </div>
        <div className="browser-start-input">
          <Icon name={mode === 'research' ? 'sparkles' : mode === 'fetch' ? 'link' : 'search'} size={20} />
          <input ref={input} aria-label={zh ? '开始探索' : 'Start exploring'} aria-describedby={hintId}
            autoComplete="off" value={query} maxLength={8000} placeholder={labels.placeholder}
            onChange={event => { setChoice(mode); setQuery(event.target.value); }} />
          <button type="submit" disabled={disabled}>
            {needsKey ? zh ? '去配置' : 'Set up' : labels.action}
            <Icon name={needsKey ? 'settings' : working ? 'loader' : 'arrow-up-right'} size={16} />
          </button>
        </div>
        <div className="browser-start-search-note">
          <span id={hintId} role="status">{hint}</span>
          {!needsKey && <button type="button" onClick={settings}><Icon name="settings" size={14} />{zh ? '搜索设置' : 'Search settings'}</button>}
        </div>
      </form>
      {task?.error && ['search', 'fetch'].includes(task.mode) && (!state.activeTabId || task.tabId === state.activeTabId)
        ? <p className="browser-ai-error" role="alert">{task.error}</p> : null}
      {!page ? openPanel && <nav className="browser-start-shortcuts" aria-label={zh ? '常用操作' : 'Quick access'}>
        {shortcuts.map(item => <button type="button" key={item.id} aria-label={zh ? '打开' + item.zh : 'Open ' + item.en}
          onClick={() => openPanel(item.id)}>
          <span><Icon name={item.icon} size={20} /></span>{zh ? item.zh : item.en}
        </button>)}
      </nav> :
        <section className="browser-search-results" aria-label={zh ? '原生搜索结果' : 'Native search results'}><header><div><span>{zh ? '探索结果' : 'RESULTS'}</span><h1>{page.query}</h1></div><div className="browser-results-actions"><small>{page.sources.length} {zh ? '个来源' : 'sources'}</small>
          <button type="button" disabled={resetting} onClick={() => void clear()}><Icon name={resetting ? 'loader' : 'rotate-ccw'} size={14} />{zh ? '清空结果' : 'Clear results'}</button></div></header>
          {!page.sources.length ? <p className="browser-ai-empty">{zh ? '没有找到结果。试着缩短搜索词或调整站点、时间筛选。' : 'No results. Try broader terms or different filters.'}</p> : page.sources.map(source => <BrowserSourceCard key={source.id} source={source} open={navigate} zh={zh} />)}
        </section>}
    </div>
  </div>;
}
