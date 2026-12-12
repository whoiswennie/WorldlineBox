import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import {
  growthDirectionNames,
  growthHabits,
  personaTraitLimit,
  type GrowthFilter,
  type GrowthPage,
  type GrowthRecord,
} from '../../shared/companion-growth';
import { BotIcon } from './BotIcon';
import { botTime, localDay, nearbyDay } from './bot-date';

type Locale = 'zh-CN' | 'en';
type Direction = GrowthRecord['direction'];
const directionIcons = {
  identity: 'profile',
  attitude: 'users',
  emotion: 'sparkles',
  interest: 'star',
  values: 'star',
  methodology: 'check',
  worldview: 'world',
  voice: 'quote',
  principle: 'check',
  aspiration: 'sparkles',
} as const;
const englishDirections = {
  identity: 'Self-concept',
  attitude: 'Social attitude',
  emotion: 'Emotional responses',
  interest: 'Past interests',
  values: 'Values',
  methodology: 'Methods',
  worldview: 'Outlook',
  voice: 'Voice',
  principle: 'Principles',
  aspiration: 'Aspirations',
};
const actionNames = {
  'zh-CN': { form: '形成特质', confirm: '实际检验', revise: '调整特质', release: '放下特质' },
  en: { form: 'New trait', confirm: 'Tested in practice', revise: 'Trait changed', release: 'Trait released' },
};
const earlierActions = {
  'zh-CN': { form: '形成看法', confirm: '再次验证', revise: '改变看法', release: '放下看法' },
  en: { form: 'Formed a view', confirm: 'Tested again', revise: 'Changed perspective', release: 'Let go' },
};
function actionLabel(row: GrowthRecord, locale: Locale) {
  return (row.legacy ? earlierActions : actionNames)[locale][row.act];
}
const emptyFilter: GrowthFilter = {};
function stamp(time: string, locale: Locale, clock = false) {
  const date = new Date(time), zh = locale === 'zh-CN';
  return clock ? botTime(date, zh) : nearbyDay(date, zh) ?? localDay(date);
}

function useGrowth(api: WorldlineBoxBotApi, owner: string, path: string | undefined, filter: GrowthFilter, locale: Locale) {
  const [page, setPage] = useState<GrowthPage>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const generation = useRef({ id: 0 });
  const read = useCallback(
    async (before?: number) => {
      const id = ++generation.current.id;
      setBusy(true);
      setError('');
      try {
        const result = await api.request({ type: 'companion.growth.list', companionId: owner, path, filter, before });
        if (id !== generation.current.id) return;
        if (!result.ok || !result.growth)
          throw Error(result.error || (locale === 'en' ? 'Could not load growth history' : '暂时无法读取成长记录'));
        const next = result.growth;
        setPage((prev) =>
          before && prev?.path?.id === next.path?.id && prev ? { ...next, records: [...prev.records, ...next.records] } : next,
        );
      } catch (e) {
        if (id === generation.current.id) {
          setPage(undefined);
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (id === generation.current.id) setBusy(false);
      }
    },
    [api, owner, path, filter, locale],
  );
  useEffect(() => {
    const requests = generation.current;
    const initial = setTimeout(() => void read(), 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = api.onEvent((event) => {
      if (
        (event.type === 'growth-changed' || event.type === 'data-cleared') &&
        (event.companionId === owner || event.companionId === '*')
      ) {
        clearTimeout(timer);
        timer = setTimeout(() => void read(), 120);
      }
    });
    return () => {
      ++requests.id;
      clearTimeout(initial);
      clearTimeout(timer);
      off();
    };
  }, [api, owner, read]);
  return { page, busy, error, read };
}

function OriginalSource({
  second,
  api,
  owner,
  path,
  record,
  zh,
}: {
  second?: boolean;
  api: WorldlineBoxBotApi;
  owner: string;
  path: string;
  record: number;
  zh: boolean;
}) {
  const [source, setSource] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function read() {
    if (source) {
      setSource('');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api.request({ type: 'companion.growth.source', companionId: owner, path, record, ...(second && {second}) });
      if (!r.ok || !r.growthSource) throw Error(r.error || (zh ? '来源不可用' : 'Source unavailable'));
      setSource(r.growthSource.text);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="gj-link" type="button" aria-expanded={!!source} disabled={busy} onClick={() => void read()}>
        <BotIcon name="file" />
        {source ? (zh ? '收起原文' : 'Hide source') : second ? (zh ? '查看第二段原文' : 'Read second source') : zh ? '查看来源原文' : 'Read original source'}
      </button>
      {source && <p className="gj-source-text">{source}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function GrowthStory({
  api,
  owner,
  path,
  anchor,
  locale,
  onBack,
}: {
  api: WorldlineBoxBotApi;
  owner: string;
  path: string;
  anchor: number;
  locale: Locale;
  onBack: () => void;
}) {
  const zh = locale === 'zh-CN',
    directions = zh ? growthDirectionNames : englishDirections;
  const [focus, setFocus] = useState(anchor),
    [mutation, setMutation] = useState(false),
    [failure, setFailure] = useState('');
  const filter = useMemo(() => ({ chain: focus }), [focus]);
  const { page, busy, error, read } = useGrowth(api, owner, path, filter, locale);
  const row = page?.records.find((record) => record.id === focus) ?? (page?.focused?.id === focus ? page.focused : undefined);
  const audit = zh
    ? { share: '允许跨会话使用', unshare: '仅在原会话使用', undo: '撤销变化', forget: '撤回来源' }
    : { share: 'Shared across chats', unshare: 'Restricted to original chat', undo: 'Change undone', forget: 'Source withdrawn' };
  async function change(r: GrowthRecord, action: 'share' | 'unshare' | 'undo') {
    setMutation(true);
    setFailure('');
    try {
      const result = await api.request({ type: 'companion.growth.change', companionId: owner, path, record: r.id, action });
      if (!result.ok) throw Error(result.error || (zh ? '未能更新记录' : 'Could not update this entry'));
      // Keep even a selected older page anchored after a mutation.
      await read();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setMutation(false);
    }
  }
  return (
    <section className="gj-story" aria-busy={busy}>
      <button type="button" onClick={onBack} className="gj-link gj-back">
        <BotIcon name="arrow" />
        {zh ? '返回成长轨迹' : 'Back to timeline'}
      </button>
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => void read()}>
            {zh ? '重试' : 'Retry'}
          </button>
        </p>
      )}
      {row && (
        <>
          <div className="gj-story-meta">
            <span className="gj-pill">
              <BotIcon name={directionIcons[row.direction]} />
              {directions[row.direction]}
            </span>
            <time>{stamp(row.time, locale, true)}</time>
          </div>
          <h3>{row.withdrawn ? (zh ? '这条依据已撤回' : 'Evidence withdrawn') : row.thought}</h3>
          <div className="gj-story-status">
            {actionLabel(row, locale)} ·{' '}
            {row.undone
              ? zh
                ? '已撤销'
                : 'Undone'
              : row.active
                ? zh
                  ? '正在生效'
                  : 'In effect'
                : zh
                  ? '历史记录'
                  : 'Historical'}
            {!row.withdrawn && ' · ' + (zh ? '独立检验 ' : 'Independent checks ') + row.checks}
          </div>
          {!row.withdrawn && (
            <div className="gj-story-fields">
              {(row.baseline || (row.previous && row.previous !== row.thought)) && (
                <section>
                  <h4>{zh ? '原来的倾向' : 'Earlier tendency'}</h4>
                  <p>{row.baseline || row.previous}</p>
                </section>
              )}
              <section>
                <h4>{zh ? '这次变化的依据' : 'What prompted this change'}</h4>
                <p>{row.reason}</p>
              </section>
              <section className="gj-next">
                <h4>
                  <BotIcon name="arrow" />
                  {row.legacy ? (zh ? '当时想尝试' : 'Planned experiment') : (zh ? '具体表现' : 'In practice')}
                </h4>
                <p>{row.next}</p>
              </section>
              <section className="gj-evidence">
                <h4>
                  <BotIcon name="quote" />
                  {zh ? '经历依据' : 'Evidence'}
                  <small>{row.roomTitle ?? row.room}</small>
                </h4>
                <blockquote>{row.quote}</blockquote>
                <OriginalSource key={row.id} api={api} owner={owner} path={path} record={row.id} zh={zh} />
                {row.secondQuote && <>
                  <h4>{zh ? '成长回顾中的另一段经历' : 'A second experience from reflection'}</h4>
                  <blockquote>{row.secondQuote}</blockquote>
                  <OriginalSource key={'second-' + row.id} second api={api} owner={owner} path={path} record={row.id} zh={zh} />
                </>}
              </section>
              {row.habit && (
                <section>
                  <h4>{zh ? '正在养成的习惯' : 'Habit in development'}</h4>
                  <p>{growthHabits[row.habit]}</p>
                </section>
              )}
            </div>
          )}
          <section className="gj-versions">
            <h4>
              {zh ? '演变过程' : 'How it evolved'} <small>{page?.matches}</small>
            </h4>
            {page?.records.map((item) => (
              <button
                className={row.id === item.id ? 'is-selected' : ''}
                aria-pressed={row.id === item.id}
                key={item.id}
                type="button"
                onClick={() => {
                  setFocus(item.id);
                  setFailure('');
                }}
              >
                <span className="gj-version">v{item.version}</span>
                <span>
                  {actionLabel(item, locale)}
                  <strong>{item.withdrawn ? (zh ? '依据已撤回' : 'Evidence withdrawn') : item.thought}</strong>
                </span>
                <time>{stamp(item.time, locale)}</time>
              </button>
            ))}
            {page?.before && (
              <button type="button" disabled={busy} onClick={() => void read(page.before)}>
                {zh ? '更早的变化' : 'Earlier changes'}
              </button>
            )}
          </section>
          {!row.withdrawn && !row.undone && (row.active || row.act === 'release') && (
            <div className="gj-manage">
              {row.active && (
                <button type="button" disabled={mutation} onClick={() => void change(row, row.shared ? 'unshare' : 'share')}>
                  <BotIcon name={row.shared ? 'lock' : 'world'} />
                  {row.shared
                    ? zh
                      ? '仅在原会话使用'
                      : 'Use in original chat only'
                    : zh
                      ? '让其他会话也使用这项特质'
                      : 'Use this trait in other chats'}
                </button>
              )}
              <button type="button" disabled={mutation} onClick={() => void change(row, 'undo')}>
                <BotIcon name="history" />
                {zh ? '撤销本次变化' : 'Undo this change'}
              </button>
            </div>
          )}
          <details className="gj-audit">
            <summary>{zh ? '状态变更与记录编号' : 'Status history and references'}</summary>
            {row.changes.map((c, i) => (
              <p key={i}>
                {stamp(c.time, locale, true)} · {audit[c.action]}
              </p>
            ))}
            <small>
              #{row.id} · v{row.version}
            </small>
            {!row.withdrawn && <p>{[...new Set([row.source, ...row.evidence])].join(' · ')}</p>}
          </details>
          {failure && <p role="alert">{failure}</p>}
        </>
      )}
    </section>
  );
}

export function BotGrowthJournal({
  api,
  companion,
  locale,
  onManage,
  onChat,
}: {
  api: WorldlineBoxBotApi;
  companion: BotCompanion;
  locale: Locale;
  onManage: () => void;
  onChat: () => void;
}) {
  const zh = locale === 'zh-CN',
    owner = companion.id,
    names = zh ? growthDirectionNames : englishDirections;
  const [path, setPath] = useState<string>(),
    [direction, setDirection] = useState<Direction>(),
    [view, setView] = useState<GrowthFilter['view']>('current');
  const [text, setText] = useState(''),
    [query, setQuery] = useState(''),
    [story, setStory] = useState<number>(),
    [compare, setCompare] = useState(false),
    [current, setCurrent] = useState(true);
  const board = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      api.onEvent((event) => {
        if (event.type === 'data-cleared' && (event.companionId === owner || event.companionId === '*')) {
          setPath(undefined);
          setStory(undefined);
          setCompare(false);
          setQuery('');
          setText('');
          setView('current');
          setDirection(undefined);
        }
      }),
    [api, owner],
  );
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 170);
    return () => clearTimeout(t);
  }, [text]);
  const filter = useMemo(
    () => (direction || query || view !== 'all' ? { direction, query, view } : emptyFilter),
    [direction, query, view],
  );
  const { page, busy, error, read } = useGrowth(api, owner, path, filter, locale);
  const overview = story === undefined && !compare;
  const focus = page?.directions.find((d) => !direction || d.direction === direction);
  const paths = page?.paths ?? [],
    seed = (page?.seed ?? companion.persona).trim(),
    title = page?.path?.name ?? '';
  const intro = seed.split(/\n\s*\n/u)[0] || seed;
  const goOverview = () => {
    setStory(undefined);
    setCompare(false);
  };
  const reset = () => {
    setText('');
    setQuery('');
    setDirection(undefined);
    setView('all');
  };
  const selectPath = (id: string) => {
    goOverview();
    reset();
    setPath(id);
    board.current?.scrollTo(0, 0);
  };
  return (
    <section className="bot-editor-tabpanel growth-desk">
      <div className="gj-body" hidden={!overview} ref={board}>
        <header className="gj-heading">
          <h3>{zh ? '成长轨迹' : 'Growth timeline'}</h3>
          {!!page?.total && (
            <label className="gj-search">
              <BotIcon name="search" />
              <input
                aria-label={zh ? '搜索全部成长记录' : 'Search growth history'}
                placeholder={zh ? '搜索人格变化…' : 'Search personality changes…'}
                value={text}
                maxLength={160}
                onChange={(e) => { setText(e.target.value); if (e.target.value) setView('all'); }}
              />
              {text && (
                <button
                  type="button"
                  aria-label={zh ? '清空搜索' : 'Clear search'}
                  onClick={() => {
                    setText('');
                    setQuery('');
                  }}
                >
                  <BotIcon name="close" />
                </button>
              )}
            </label>
          )}
        </header>
        <div className="gj-toolbar">
          <div className="gj-lineage">
            <label htmlFor="gj-path">{zh ? '成长档案' : 'Growth profile'}</label>
            {paths.length > 1 ? (
              <select id="gj-path" value={page?.path?.id} onChange={(e) => selectPath(e.target.value)}>
                {paths.map((p, i) => (
                  <option value={p.id} key={p.id}>
                    {p.name} · {stamp(p.created, locale, true)} · #{paths.length - i}
                    {p.id === page?.activePath ? (zh ? '（使用中）' : ' (in use)') : ''}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{title}</strong>
            )}
          </div>
          <div className="gj-rail-tools">
            <button
              type="button"
              aria-pressed={compare}
              onClick={() => {
                setCompare(true);
                setStory(undefined);
                setCurrent(true);
              }}
            >
              <BotIcon name="profile" />
              {zh ? '查看人格' : 'View persona'}
            </button>
            <button type="button" onClick={onManage}>
              <BotIcon name="settings" />
              {zh ? '管理设定' : 'Manage settings'}
            </button>
          </div>
        </div>
        {!!page?.total && (
          <nav className="gj-directions" aria-label={zh ? '按成长方向查看' : 'Filter by direction'}>
            <button
              type="button"
              aria-pressed={overview && !direction}
              onClick={() => {
                goOverview();
                reset();
              }}
            >
              <BotIcon name="journal" />
              <span>{zh ? '全部成长' : 'All growth'}</span>
              <small>{page?.total ?? '—'}</small>
            </button>
            {page?.counts.map((d) => (
              <button
                key={d.direction}
                type="button"
                aria-pressed={overview && direction === d.direction}
                onClick={() => {
                  goOverview();
                  setDirection(d.direction);
                  setView('all');
                  setText('');
                  setQuery('');
                }}
              >
                <BotIcon name={directionIcons[d.direction]} />
                <span>{names[d.direction]}</span>
                <small>{d.count}</small>
              </button>
            ))}
          </nav>
        )}
        {error && (
          <p role="alert">
            {error}{' '}
            <button type="button" onClick={() => void read()}>
              {zh ? '重试' : 'Retry'}
            </button>
          </p>
        )}
        {page && (
          <>
            {!query && (focus || !direction) && (
              <article className="gj-focus">
                <div className="gj-focus-label">
                  <BotIcon name={focus ? 'sparkles' : 'profile'} />
                  {focus ? (zh ? '当前特质' : 'Current traits') : zh ? '初始人格' : 'Starting persona'}
                  {focus && <span> / {names[focus.direction]}</span>}
                  <span className="gj-capacity" title={zh ? '生效特质数量' : 'Active traits'}>
                    <span aria-hidden="true">{Array.from({ length: personaTraitLimit }, (_, index) =>
                      <i key={index} className={index < page.directions.length ? 'is-filled' : ''} />
                    )}</span>
                    <small>{page.directions.length} / {personaTraitLimit}</small>
                  </span>
                </div>
                {focus ? (
                  <>
                    <h4>{focus.thought}</h4>
                    <p className="gj-focus-next">
                      <strong>{zh ? '具体表现' : 'In practice'}</strong>
                      {focus.next}
                    </p>
                  </>
                ) : (
                  <p className="gj-seed-preview">{intro}</p>
                )}
                <button
                  type="button"
                  className="gj-link"
                  onClick={() => {
                    if (focus) setStory(focus.id);
                    else {
                      setCurrent(false);
                      setCompare(true);
                    }
                  }}
                >
                  {focus ? (zh ? '追溯这项变化' : 'Trace this change') : zh ? '查看完整设定' : 'Read full persona'}
                  <BotIcon name="arrow" />
                </button>
              </article>
            )}
            <div className="gj-history-bar">
              <h4>
                {query ? (zh ? '搜索结果' : 'Search results') : view === 'current' ? (zh ? '生效特质' : 'Active traits') : (zh ? '成长记录' : 'Entries')} <small>{page.matches}</small>
              </h4>
              {!!page.total && (
                <div className="gj-switch" aria-label={zh ? '筛选记录' : 'Filter entries'}>
                  {(['current', 'all', 'open', 'turning'] as const).map((v, i) => (
                    <button type="button" key={v} aria-pressed={view === v} onClick={() => setView(v)}>
                      {(zh ? ['当前', '历史', '待检验', '转折'] : ['Current', 'History', 'To test', 'Turning points'])[i]}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ol className="gj-timeline" aria-busy={busy}>
              {page.records.map((r, i) => {
                const day = stamp(r.time, locale),
                  first = i === 0 || day !== stamp(page.records[i - 1]!.time, locale);
                return (
                  <li key={r.id}>
                    {first && <div className="gj-day">{day}</div>}
                    <button type="button" className={'gj-entry gj-' + r.act} onClick={() => setStory(r.id)}>
                      <span className="gj-marker">
                        <BotIcon name={directionIcons[r.direction]} />
                      </span>
                      <span className="gj-entry-main">
                        <span className="gj-entry-meta">
                          {names[r.direction]}
                          <i /> {actionLabel(r, locale)}
                          {r.undone ? ' · ' + (zh ? '已撤销' : 'Undone') : ''}
                        </span>
                        <strong>{r.withdrawn ? (zh ? '依据已撤回' : 'Evidence withdrawn') : r.thought}</strong>
                      </span>
                      <span className="gj-entry-arrow">
                        <BotIcon name="arrow" />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {page.before && (
              <button type="button" className="gj-link" disabled={busy} onClick={() => void read(page.before)}>
                {zh ? '查看更早记录' : 'Show earlier entries'}
              </button>
            )}
            {!page.total && (
              <section className="gj-begin">
                <span className="gj-marker">
                  <BotIcon name="journal" />
                </span>
                <div>
                  <strong>{zh ? '从这份设定出发' : 'Started from this persona'}</strong>
                  <p>
                    {page.path && stamp(page.path.created, locale)} · {title}
                  </p>
                  <p>
                    {zh
                      ? '当伙伴在相似情境中开始用不同的语气、态度或方式回应，这里会显示她的变化。'
                      : 'Changes in how your companion speaks, relates or responds will appear here.'}
                  </p>
                  <button type="button" className="gj-link" onClick={onChat}>
                    {zh ? '回到聊天' : 'Back to chat'}
                    <BotIcon name="arrow" />
                  </button>
                </div>
              </section>
            )}
            {!!page.total && !page.records.length && (
              <section className="gj-empty">
                <BotIcon name="search" />
                <h4>{zh ? '没有符合条件的记录' : 'No matching entries'}</h4>
                <button type="button" className="gj-link" onClick={reset}>
                  {zh ? '查看全部成长' : 'See all growth'}
                </button>
              </section>
            )}
          </>
        )}
      </div>
      {story !== undefined && page?.path && (
        <div className="gj-body" key={story}>
          <GrowthStory api={api} owner={owner} path={page.path.id} anchor={story} locale={locale} onBack={goOverview} />
        </div>
      )}
      {compare && page && (
        <section className="gj-body gj-persona">
          <button className="gj-link gj-back" type="button" onClick={goOverview}>
            <BotIcon name="arrow" />
            {zh ? '返回成长轨迹' : 'Back to timeline'}
          </button>
          <header className="gj-heading">
            <h3>{zh ? '人格档案' : 'Persona'}</h3>
            <div className="gj-switch">
              {[false, true].map((v) => (
                <button key={String(v)} type="button" aria-pressed={current === v} onClick={() => setCurrent(v)}>
                  {v ? (zh ? '当前私聊人格' : 'Current persona') : zh ? '初始设定' : 'Initial persona'}
                </button>
              ))}
            </div>
          </header>
          <article className="gj-persona-text">{current ? page.current : page.seed}</article>
          <button className="gj-link" type="button" onClick={onManage}>
            <BotIcon name="edit" />
            {zh ? '编辑初始模板' : 'Edit initial template'}
          </button>
        </section>
      )}
    </section>
  );
}
