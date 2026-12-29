import { memoryRecallDate } from '../../shared/memory-recall-date';
import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { BotCompanion, BotMemoryApproval, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { BotMemoryActivity, BotMemoryCatalog, BotMemoryCatalogItem, BotMemoryFullNote, BotMemoryRecallMode, BotMemoryRecallReport, BotMemoryWorkspaceRequest } from '../../shared/companion-bot-memory';
import { MemoryCatalogCache } from './memory-catalog-cache';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { BotTime } from './BotTime';
import { BotPresenceObservations } from './BotPresenceObservations';
import { BotTextField } from './BotTextField';
import { BotMemoryMaintenance } from './BotMemoryMaintenance';
import { BotMemoryRiverFix } from './BotMemoryRiverFix';
import { BotMemoryRecallStatus } from './BotMemoryRecallStatus';
import { BotMemoryRecallDiagnostics, memoryRecallDuration } from './BotMemoryRecallDiagnostics';
import './bot-memory.css';
import './bot-memory-workspace.css';

const labels = {
  'zh-CN': { title: '记忆工作台', archive: '日记', learning: '日常经历', recall: '召回试查', riverFix: '语义校准', maintenance: '整理与梦境', close: '关闭记忆工作台', owner: '伙伴', scope: '当前聊天的可用记忆', catalog: '日记目录', resume: '返回正文',
    diarySource: '日记来源', allRooms: '全部会话', currentRoom: '当前私聊', direct: '私聊', group: '群聊', peer: '伙伴私聊', readOnly: '只读', noSource: '该会话暂不可用',
    search: '筛选日记', searchHint: '搜索日记内容', allTags: '全部标签', tags: '标签', filter: '筛选', loading: '正在读取…', retry: '重试', refresh: '重新读取', empty: '还没有匹配的日记', emptyHint: '换个关键词或标签，再看看。',
    readHint: '选择一篇日记', readSub: '在目录中打开日记，或新建一篇。', previous: '上一页', next: '下一页', page: '页', total: '篇日记', selected: '已选', organize: '整理选中日记', clear: '清空选择', select: '选择日记',
    edit: '编辑日记', forget: '忘记这条记忆', forgetConfirm: '确认忘记', forgetHint: '确认后撤回这条记忆及相关来源的使用。', cancel: '取消', save: '保存修改', content: '日记正文', editTags: '标签，用逗号分隔', newNote: '新日记', create: '保存日记', created: '新日记已保存，索引已确认', createHint: '写下要保留的事实、约定或想法。',
    saved: '修改已保存，索引已确认', organized: '新日记已可召回，原记录已归档', forgotten: '这条记忆已撤回', saving: '正在核实结果…', indexed: '可召回', pending: '索引处理中', failed: '索引失败', unknown: '结果待核实', partial: '部分完成', writing: '写入中', tagsInvalid: '最多填写12个标签，每个标签最多64个字符。', archived: '已归档', actions: '更多操作', editShort: '编辑',
    mergeTitle: '把这些记忆整理在一起', mergeHint: '阅读原记录后填写整理正文。保留时间、人物、不同观点与来源；系统不会自动生成摘要。', mergeSubmit: '保存并归档原记录', mergePlaceholder: '写下整理后的完整日记…', max: '最多选择20篇日记',
    query: '想回想什么？', queryHint: '例如：上次说到的周末计划后来改成了什么？', historyQueryHint: '输入人名、项目名，或原话中的具体关键词', passive: '被动召回', semantic: '语义查找', history: '原话关键词', run: '开始试查', running: '正在查询 VCP…',
    passiveHint: '用这句话查找相关日记和时间线。实际聊天会结合前文，结果可能不同。', semanticHint: '按含义查找日记，可以换种说法，不必记住原句。', historyHint: '在这段聊天的所有话题中查找原话。伙伴聊天时可能会略过当前话题。', result: '本次召回', noHits: '这次没有返回匹配记录', noHitsHint: '这只表示本次查询没有命中。',
    thread: '记忆脉络', threadHint: '在当前聊天的日记里追溯一件事的变化。日记日期可能晚于事件发生时间。',
    historySource: '原话来源 · VCPChat DeepMemo', formattedSource: '引擎原文', unavailableResult: '此试查没有可核验的结果，请重新试查。', excerpt: '仅显示已保存的节选。',
    unprovided: '未提供', duration: '总耗时', stages: '阶段耗时', stageHint: '阶段可能嵌套，不能相加为总耗时。', recent: '最近5次试查', noRecent: '还没有试查记录', source: '来源', date: '时间', score: '原始评分', scores: '其他原始评分', evidence: '本轮证据', coverage: '覆盖信息', raw: '原始返回', rank: '返回顺序',
    error: '操作未完成，请重试。', conflict: '这篇日记已发生变化。请重新读取最新内容后再编辑。', receipt: '未取得完整的完成回执，请刷新核实后继续。', noCompanion: '这个聊天还没有可查看的伙伴。',
  },
  en: { title: 'Memory workspace', archive: 'Journal', learning: 'Experiences', recall: 'Try recall', riverFix: 'Calibration', maintenance: 'Organization & dreams', close: 'Close memory workspace', owner: 'Companion', scope: 'Memories available to this chat', catalog: 'Journal entries', resume: 'Return to note',
    diarySource: 'Journal source', allRooms: 'All conversations', currentRoom: 'Current chat', direct: 'Direct chat', group: 'Group', peer: 'Companion chat', readOnly: 'Read only', noSource: 'Conversation unavailable',
    search: 'Filter notes', searchHint: 'Search journal content', allTags: 'All tags', tags: 'Tags', filter: 'Filter', loading: 'Loading…', retry: 'Retry', refresh: 'Reload note', empty: 'No matching notes yet', emptyHint: 'Try another keyword or tag.',
    readHint: 'Choose a note to read', readSub: 'Open a journal entry or start a new note.', previous: 'Previous', next: 'Next', page: 'Page', total: 'notes', selected: 'Selected', organize: 'Organize selected notes', clear: 'Clear selection', select: 'Select note',
    edit: 'Edit note', forget: 'Forget this memory', forgetConfirm: 'Confirm forgetting', forgetHint: 'Withdraw this memory and the use of its related sources.', cancel: 'Cancel', save: 'Save changes', content: 'Note content', editTags: 'Tags, separated by commas', newNote: 'New note', create: 'Save note', created: 'New note saved and indexing confirmed', createHint: 'Write facts, plans, or thoughts you want to keep.',
    saved: 'Changes saved and indexing confirmed', organized: 'New note indexed; originals archived', forgotten: 'Memory withdrawn', saving: 'Verifying the result…', indexed: 'Ready for recall', pending: 'Indexing', failed: 'Indexing failed', unknown: 'Outcome unconfirmed', partial: 'Partially completed', writing: 'Writing', tagsInvalid: 'Use up to 12 tags, with up to 64 characters each.', archived: 'Archived', actions: 'More actions', editShort: 'Edit',
    mergeTitle: 'Bring these memories together', mergeHint: 'Read the originals, then write the organized note. Keep dates, people, differing views, and sources. No summary is generated automatically.', mergeSubmit: 'Save and archive originals', mergePlaceholder: 'Write the complete organized note…', max: 'Select up to 20 notes',
    query: 'What would you like to recall?', queryHint: 'For example: What did we finally decide for the weekend?', historyQueryHint: 'Enter a person, project, or specific words from the original message', passive: 'Passive recall', semantic: 'Semantic search', history: 'History keywords', run: 'Try recall', running: 'Querying VCP…',
    passiveHint: 'Find entries and events using this question alone. Live chat may differ because it also considers earlier messages.', semanticHint: 'Search entries by meaning, even if you use different words.', historyHint: 'Search original messages across topics in this chat. Live chat may skip the current topic.', result: 'Recall results', noHits: 'No matching records returned', noHitsHint: 'This applies only to this query.',
    thread: 'Memory thread', threadHint: 'Trace changes through entries in this chat. An entry may have been written after the event.',
    historySource: 'Original messages · VCPChat DeepMemo', formattedSource: 'Engine response', unavailableResult: 'This inspection has no verifiable result. Try the query again.', excerpt: 'Showing the saved excerpt.',
    unprovided: 'Not provided', duration: 'Total duration', stages: 'Stage durations', stageHint: 'Stages may overlap or nest; their durations must not be added.', recent: 'Last 5 recall queries', noRecent: 'No saved recall queries yet', source: 'Source', date: 'Date', score: 'Original score', scores: 'Other original scores', evidence: 'Evidence', coverage: 'Coverage', raw: 'Original response', rank: 'Returned order',
    error: 'The operation did not complete. Try again.', conflict: 'This note changed. Reload the latest content before editing.', receipt: 'A complete receipt was not returned. Refresh to verify before continuing.', noCompanion: 'There is no companion in this chat yet.',
  },
};
type Locale = keyof typeof labels;
type Words = typeof labels[Locale];
type DiaryPage = BotMemoryCatalog & { privateOnly?: boolean };
type DiaryCursor = { value: string; privateOnly: boolean };
type DiaryRoom = NonNullable<BotMemoryCatalog['conversations']>[number];
const noteKey = (source: string, id: string) => JSON.stringify([source, id]);
function roomLabel(room: DiaryRoom, current: string, t: Words) {
  return room.id === current ? t.currentRoom : [t[room.kind], room.title].filter(Boolean).join(' · ');
}

function DiaryOrigin({ room, current, t }: { room: DiaryRoom; current: string; t: Words }) {
  const label = roomLabel(room, current, t);
  return <span className="bot-memory-origin" title={label} data-source={room.kind}>
    <BotIcon name={room.kind === 'group' ? 'users' : room.kind === 'peer' ? 'quote' : 'chat'} />
    <span>{label}</span>
  </span>;
}

// In-flight catalog reads may be shared. A completed page containing another
// room's names or excerpts must pass a fresh membership check before reuse.
function localPage(cache: MemoryCatalogCache, key: string, current: string) {
  const page: DiaryPage | undefined = cache.peek(key);
  if (page?.privateOnly || page?.unavailableCount || page?.conversations?.some(room => room.id !== current)
    || page?.items.some(item => item.conversationId && item.conversationId !== current)) return;
  return page;
}

const memorySections = { archive: 'journal', learning: 'history', recall: 'search', riverFix: 'exchange', maintenance: 'sparkles' } as const;
type MemorySection = keyof typeof memorySections;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const tagsOf = (value: string) => [...new Set(value.split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean))].slice(0, 12);
const printable = (value: unknown, missing: string) => value === undefined || value === null ? missing : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
const checksumValid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
function stamp(value: string | undefined, locale: Locale, missing: string) {
  return <BotTime at={value} zh={locale === 'zh-CN'} missing={missing} />;
}
function stateLabel(value: string, t: Words) { return value === 'indexed' ? t.indexed : value === 'pending' ? t.pending : value === 'failed' ? t.failed : value === 'archived' ? t.archived : value === 'unknown' ? t.unknown : value === 'partial' ? t.partial : value === 'writing' ? t.writing : value || t.unprovided; }
function failure(error: unknown, t: Words) {
  const value = error as { message?: string; code?: string };
  return /CONFLICT|CHECKSUM|STALE|CAS/i.test(`${value.code ?? ''} ${value.message ?? ''}`) ? t.conflict : value.message || t.error;
}
function visibleTabStop(element: HTMLElement): boolean {
  if (element instanceof HTMLInputElement && element.type === 'hidden') return false;
  if (element.hasAttribute('tabindex') && element.tabIndex < 0) return false;
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.hidden || ancestor.hasAttribute('inert') || ancestor.getAttribute('aria-hidden') === 'true') return false;
    if (ancestor instanceof HTMLDetailsElement && !ancestor.open) {
      const summary = [...ancestor.children].find(child => child.tagName === 'SUMMARY');
      if (!summary?.contains(element)) return false;
    }
    const style = getComputedStyle(ancestor);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return true;
}
/** Wide, audience-scoped memory management surface. A keyed body retires every request on a scope change. */
export function BotMemoryWorkspace({ api, conversationId, companions, locale, title, onClose: closeWorkspace, catalogCache, reviewTarget, openExperiences = false, suspended = false, showPresence = false, initialCompanionId, initialTab, initialNoteId, initialQuery }: {
  api: WorldlineBoxBotApi; conversationId: string; companions: readonly BotCompanion[]; locale: Locale; title: string; onClose(): void; catalogCache?: MemoryCatalogCache; reviewTarget?: BotMemoryApproval; openExperiences?:boolean; suspended?: boolean; showPresence?: boolean;
  initialCompanionId?: string; initialTab?: Exclude<MemorySection, 'learning'>; initialNoteId?: string; initialQuery?: string;
}) {
  const [target, setTarget] = useState(() => reviewTarget?.conversationId === conversationId &&
    companions.some(person => person.id === reviewTarget.companionId) ? reviewTarget : undefined);
  const [entry] = useState(() => ({ conversationId, companionId: initialCompanionId ?? companions[0]?.id, initialNoteId, initialQuery }));
  const t = labels[locale], [owner, setOwner] = useState(target?.companionId ?? entry.companionId ?? '');
  const [requestedTab, setTab] = useState<MemorySection>(target ? 'maintenance' : openExperiences ? 'learning' : initialTab ?? 'archive'), container = useRef<HTMLElement>(null);
  const [localCache] = useState(() => new MemoryCatalogCache());
  const companion = companions.find(item => item.id === owner) ?? companions[0];
  const atEntry = entry.conversationId === conversationId && entry.companionId === companion?.id;
  const privateChat = showPresence && companions.length === 1;
  const catalogScope = JSON.stringify([conversationId, companion?.id, companions.map(item => item.id), privateChat]);
  const tab = !privateChat && requestedTab === 'learning' ? 'archive' : requestedTab;
  const draftOwnerRef = useRef('');
  const [leave, setLeave] = useState<{ owner?: string; origin:string }>();
  const onClose = useCallback(() => {
    if (draftOwnerRef.current === catalogScope) setLeave(current => current ? undefined : {origin:catalogScope});
    else closeWorkspace();
  }, [closeWorkspace,catalogScope]);
  const selectOwner = (id:string) => { setTarget(undefined); setOwner(id); };
  useEffect(() => {
    if (suspended) return;
    const previous = document.activeElement;
    container.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [suspended]);
  useEffect(() => {
    if (suspended) return;
    const closeAfterFocusLoss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.target instanceof Node && container.current?.contains(event.target)) return;
      onClose();
    };
    document.addEventListener('keydown', closeAfterFocusLoss);
    return () => document.removeEventListener('keydown', closeAfterFocusLoss);
  }, [onClose, suspended]);
  const keyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,[tabindex="0"]'));
    const first = controls.find(visibleTabStop), last = controls.findLast(visibleTabStop);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === container.current)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  return <div className="bot-memory-backdrop" hidden={suspended} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="bot-memory-workspace" ref={container} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t.title} onKeyDown={keyboard}>
      <header className="bot-memory-heading">
        <div className="bot-memory-identity" title={title}><BotAvatar companion={companion} /><div><h2>{t.title}</h2><strong>{companion?.name}</strong></div></div>
        <nav className="bot-memory-tabs" aria-label={t.title}>{(Object.keys(memorySections) as MemorySection[]).filter(value => value !== 'learning' || privateChat).map(value => <button type="button" key={value} aria-pressed={tab === value} onClick={() => { if (tab !== value) setTarget(undefined); setTab(value); }}><BotIcon name={memorySections[value]} />{t[value]}</button>)}</nav>
        <div className="bot-memory-heading-tools">{companions.length > 1 && <select aria-label={t.owner} value={companion?.id ?? ''} onChange={event => {
          if (draftOwnerRef.current === catalogScope) setLeave({owner:event.target.value,origin:catalogScope});
          else selectOwner(event.target.value);
        }}>{companions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
          <button type="button" className="bot-memory-close" aria-label={t.close} onClick={onClose}><BotIcon name="close" /></button></div>
      </header>
      {leave?.origin === catalogScope && <div className="bot-memory-confirm bot-memory-leave" role="alertdialog" aria-label={locale === 'zh-CN' ? '未保存的日记草稿' : 'Unsaved journal draft'}>
        <p>{locale === 'zh-CN' ? '离开后，尚未保存的日记草稿会丢失。' : 'Leaving will discard your unsaved journal draft.'}</p>
        <button type="button" autoFocus onClick={() => setLeave(undefined)}>{locale === 'zh-CN' ? '继续编辑' : 'Keep editing'}</button>
        <button type="button" className="is-danger" onClick={() => { setLeave(undefined); if (leave.owner) selectOwner(leave.owner); else closeWorkspace(); }}>{locale === 'zh-CN' ? '放弃草稿' : 'Discard draft'}</button>
      </div>}
      {companion ? <MemoryBody draftOwnerRef={draftOwnerRef} reviewTarget={target?.companionId === companion.id ? target : undefined} key={catalogScope} catalogScope={catalogScope} privateChat={privateChat} cache={catalogCache ?? localCache} api={api} conversationId={conversationId} title={title} companion={companion} locale={locale} tab={tab} suspended={suspended}
        initialNoteId={atEntry ? entry.initialNoteId : undefined} initialQuery={atEntry ? entry.initialQuery : undefined} /> : <p className="bot-memory-empty">{t.noCompanion}</p>}
    </section>
  </div>;
}
function MemoryBody({ api, conversationId, title, companion, locale, tab, suspended, catalogScope, cache, privateChat, reviewTarget, initialNoteId, initialQuery, draftOwnerRef }: { draftOwnerRef:React.RefObject<string>; initialNoteId?: string; initialQuery?: string; reviewTarget?: BotMemoryApproval; privateChat: boolean; catalogScope: string; cache: MemoryCatalogCache; api: WorldlineBoxBotApi; conversationId: string; title: string; companion: BotCompanion; locale: Locale; tab: MemorySection; suspended: boolean }) {
  const t = labels[locale];
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''), [tag, setTag] = useState('');
  const [position, setPosition] = useState<DiaryCursor>(), [previous, setPrevious] = useState<Array<DiaryCursor | undefined>>([]);
  const cursor = position?.value, privateCursor = !!position?.privateOnly;
  const [sourceId, setSourceId] = useState('');
  const pageKey = JSON.stringify([catalogScope, sourceId, query, tag, cursor, privateCursor]);
  const foreignFilter = !!sourceId && sourceId !== conversationId;
  const localFirstPage = !foreignFilter && !query && !tag && !cursor;
  // A first diary can arrive while the dialog is closed. Share pending reads,
  // but recheck an empty archive before displaying it again.
  const cachedPage = useCallback(() => {
    const page = localPage(cache, pageKey, conversationId);
    return localFirstPage && page?.total === 0 ? undefined : page;
  }, [cache, pageKey, conversationId, localFirstPage]);
  const [catalog, setCatalog] = useState<DiaryPage>(() => cachedPage() ?? { items: [], tags: [] });
  const [loading, setLoading] = useState<'page' | 'refresh' | undefined>(() => cachedPage() ? undefined : 'page');
  const [localChanged, setLocalChanged] = useState(false);
  const rooms = useMemo(() => new Map(catalog.conversations?.map(room => [room.id, room])), [catalog.conversations]);
  const [catalogError, setCatalogError] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [readerOpen, setReaderOpen] = useState(false);
  const [selected, setSelected] = useState<Record<string, BotMemoryCatalogItem>>({}), [note, setNote] = useState<BotMemoryFullNote>(), [noteLoading, setNoteLoading] = useState(false), [active, setActive] = useState<{ id: string; source: string }>();
  const activeId = active?.id, activeSource = active?.source ?? conversationId;
  const external = activeSource !== conversationId;
  const currentReader = useRef({ active, editing: false });
  const [editing, setEditing] = useState(false), [creating, setCreating] = useState(false), [confirmForget, setConfirmForget] = useState(false), [content, setContent] = useState(''), [tags, setTags] = useState(''), [mutating, setMutating] = useState(false);
  const [mergeDraft, setMergeDraft] = useState<{ content: string; tags: string }>();
  const [viewingSource, setViewingSource] = useState(false);
  const [evidenceRevision, setEvidenceRevision] = useState(0);
  const unsaved = !!(mergeDraft?.content || mergeDraft?.tags || creating && (content || tags) ||
    editing && (content !== note?.content || tags !== note?.tags.join(', ')));
  useEffect(() => {
    draftOwnerRef.current = unsaved ? catalogScope : '';
    return () => { draftOwnerRef.current = ''; };
  }, [catalogScope,draftOwnerRef,unsaved]);
  const alive = useRef(true), listRevision = useRef(0), noteRevision = useRef(0), mutationLock = useRef(false), createRequestId = useRef<string | undefined>(undefined);
  const automaticRefreshes = useRef(0), catalogInFlight = useRef(false);
  const catalogVisible = useRef(tab === 'archive' && !suspended);
  useEffect(() => { catalogVisible.current = tab === 'archive' && !suspended; }, [tab, suspended]);
  const retireRequests = useCallback(() => { alive.current = false; ++listRevision.current; ++noteRevision.current; }, []);
  useEffect(() => { alive.current = true; return retireRequests; }, [retireRequests]);
  const call = useCallback(async (input: BotMemoryWorkspaceRequest) => {
    const result = await api.request(input);
    if (!result.ok) throw Object.assign(new Error(result.error || t.error), { code: record(result).code });
    return result.memory;
  }, [api, t]);
  const scope = { conversationId, companionId: companion.id };
  // Keep unfinished reads distinct even if two VCP ledgers use the same ID.
  const reads = useRef(new Map<string, Promise<unknown>>());
  const retireForeignReader = useCallback((authorized?: DiaryRoom[]) => {
    const target = currentReader.current.active;
    if (!target || target.source === conversationId || authorized?.some(room => room.id === target.source)) return;
    ++noteRevision.current;
    reads.current.delete(noteKey(target.source, target.id));
    setActive(undefined); setNote(undefined); setNoteLoading(false); setConfirmForget(false);
    setContent(''); setTags(''); setError('');
  }, [conversationId]);
  const load = useCallback(async (mode: 'page' | 'refresh' | 'poll' = 'page') => {
    const quiet = mode === 'poll';
    if (quiet && catalogInFlight.current) return;
    const revision = ++listRevision.current; catalogInFlight.current = true;
    const cached = cachedPage();
    setLocalChanged(false);
    if (!quiet) {
      automaticRefreshes.current = 0;
      setLoading(mode === 'page' && cached ? undefined : mode);
      if (mode === 'page') setCatalog(previous => cached ?? { items: [], tags: [], conversations: previous.conversations });
      else setCatalog(previous => previous.total === 0 ? { ...previous, total: undefined } : previous);
      setCatalogError('');
    }
    try {
      const next = await cache.read(pageKey, async () => {
        const request = { type: 'memory.catalog' as const, conversationId, companionId: companion.id,
          query: query || undefined, tag: tag || undefined, cursor, limit: 24 };
        const aggregate = privateChat && !privateCursor;
        let privateOnly = privateCursor;
        let response: unknown;
        try {
          response = await call(aggregate ? { ...request, allConversations: true, sourceConversationId: sourceId || undefined } : request);
        } catch (error) {
          // A renderer hot reload can precede the matching strict preload or
          // main schema. Never reinterpret another room or a merged cursor.
          if (!aggregate || foreignFilter || cursor !== undefined ||
            !(error instanceof Error) || error.message !== '伙伴请求格式不正确。') throw error;
          response = await call(request);
          privateOnly = true;
        }
        const raw = record(response);
        if (!Array.isArray(raw.items) || !Array.isArray(raw.tags)) throw new Error(t.receipt);
        const page = { ...raw, items: raw.items.slice(0, 24), privateOnly } as unknown as DiaryPage;
        // Older single-room catalogs have neither conversations nor item provenance.
        // Never infer write access from a missing or mismatched cross-room source.
        if (page.items.some(item => {
          const source = item.conversationId ?? conversationId;
          if ((sourceId && source !== sourceId) || (source !== conversationId && (!privateChat || privateOnly))) return true;
          if (!page.conversations) return source !== conversationId;
          return !item.conversationId || !page.conversations.some(room => room.id === source);
        })) throw new Error(t.receipt);
        return page;
      }, mode !== 'page' || !cached);
      if (alive.current && revision === listRevision.current) {
        retireForeignReader(next.conversations);
        setCatalog(next);
      }
    } catch (error) {
      if (alive.current && revision === listRevision.current) {
        retireForeignReader();
        if (!cached && (mode === 'page' || privateChat)) setCatalog({ items: [], tags: [] });
        if (!quiet || (privateChat && !cached)) setCatalogError(failure(error, t));
      }
    } finally {
      if (revision === listRevision.current) {
        catalogInFlight.current = false;
        if (alive.current && !quiet) setLoading(undefined);
      }
    }
  }, [cache, pageKey, cachedPage, call, conversationId, companion.id, privateChat, sourceId, foreignFilter, query, tag, cursor, privateCursor, retireForeignReader, t]);
  // IPC synchronization intentionally exposes pending state before the request;
  // results settle asynchronously and are fenced by the request revision.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- start external catalog synchronization with its loading indicator
  useEffect(() => { if (tab === 'archive' && !suspended) void load(); }, [load, tab, suspended]);
  const currentLoad = useRef(load);
  useEffect(() => { currentLoad.current = load; }, [load]);
  const invalidateCatalog = useCallback(() => cache.clear(), [cache]);
  useEffect(() => { currentReader.current = { active, editing }; }, [active, editing]);
  // Revalidate a changed remote audience without polling every ledger on
  // normal direct-chat traffic. General erasures immediately retire previews.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = api.onEvent(event => {
      if (event.type === 'memory-invalidated' || event.type === 'data-cleared') {
        if (event.companionId !== companion.id && event.companionId !== '*') return;
        const local = event.type === 'data-cleared' || event.conversationId === conversationId;
        if (local) setEvidenceRevision(value => value + 1);
        if (!local && !privateChat) return;
        invalidateCatalog();
        ++listRevision.current;
        catalogInFlight.current = false;
        setCatalog({ items: [], tags: [] });
        if (!mutationLock.current && (local || currentReader.current.active?.source === event.conversationId)) {
          ++noteRevision.current;
          reads.current.clear();
          setActive(undefined); setNote(undefined); setNoteLoading(false); setConfirmForget(false);
          setViewingSource(false);
          if (local) {
            setSelected({});
            setEditing(false);
            setMergeDraft(previous => event.type === 'data-cleared' ? undefined : previous);
            if (currentReader.current.editing || event.type === 'data-cleared') {
              setContent(''); setTags(''); setCreating(false);
            }
          }
        }
        if (!mutationLock.current && catalogVisible.current) void currentLoad.current('refresh');
        return;
      }
      if (event.type !== 'changed') return;
      if (event.conversationId === conversationId) {
        if (catalogVisible.current) setLocalChanged(true);
        return;
      }
      if (!privateChat) return;
      invalidateCatalog();
      if (!catalogVisible.current) {
        ++listRevision.current;
        catalogInFlight.current = false;
        retireForeignReader();
        setCatalog({ items: [], tags: [] });
      }
      if (!catalogVisible.current || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (catalogVisible.current && !mutationLock.current) void currentLoad.current('refresh');
      }, 350);
    });
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [api, conversationId, companion.id, privateChat, retireForeignReader, invalidateCatalog]);
  const maintenanceChanged = useCallback(() => {
    invalidateCatalog();
    if (!alive.current) return;
    // A review can change several notes at once. Drop the old reader and
    // outstanding requests, but preserve unsaved drafts for checksum checks.
    ++noteRevision.current;
    reads.current.clear();
    setSelected({});
    if (!currentReader.current.editing) {
      setActive(undefined); setNote(undefined); setNoteLoading(false); setConfirmForget(false);
    }
    if (catalogVisible.current) void currentLoad.current('refresh');
  }, [invalidateCatalog]);
  const journalChanged = (id: string, deleted: boolean) => {
    // Learning and the archive share notes. A receipt can also arrive after
    // the user returns to the archive and opens an unrelated note.
    invalidateCatalog();
    reads.current.delete(noteKey(conversationId, id));
    if (!alive.current) return;
    setSelected(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
    if (deleted) setCatalog(previous => ({ ...previous, items: previous.items.filter(item => item.id !== id || (item.conversationId ?? conversationId) !== conversationId) }));
    if (currentReader.current.active?.id === id && currentReader.current.active.source === conversationId && (deleted || !currentReader.current.editing)) {
      ++noteRevision.current;
      setActive(undefined); setNote(undefined); setNoteLoading(false); setConfirmForget(false);
      setEditing(false); setContent(''); setTags('');
    }
    if (catalogVisible.current) void currentLoad.current('refresh');
  };
  const activity = catalog.activity;
  const pendingHistory = !!activity && activity.originals.pending > 0;
  // Chat progress emits many changes. Collapse them into one check after a
  // completed empty read, including events that arrived during that read.
  const recheckEmpty = localChanged && localFirstPage && catalog.total === 0 && !catalog.items.length
    && !catalogError && !catalog.unavailableCount && !catalog.privateOnly;
  useEffect(() => {
    if (tab !== 'archive' || suspended || loading || (!pendingHistory && !recheckEmpty)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      if (stopped || (!recheckEmpty && automaticRefreshes.current >= 12)) return;
      timer = setTimeout(async () => {
        if (!mutationLock.current && !catalogInFlight.current) {
          if (recheckEmpty && (!pendingHistory || automaticRefreshes.current >= 12)) {
            // A chat change must not restart an exhausted history poll budget.
            await load(pendingHistory ? 'poll' : 'refresh');
            return;
          }
          automaticRefreshes.current++;
          await load('poll');
        }
        schedule();
      }, 2500);
    };
    schedule();
    return () => { stopped = true; clearTimeout(timer); };
  }, [pendingHistory, recheckEmpty, load, loading, tab, suspended]);
  const read = async (id: string, source = conversationId) => {
    const key = noteKey(source, id);
    const remote = source !== conversationId;
    if (!mutationLock.current) setNotice('');
    setReaderOpen(true);
    const revision = ++noteRevision.current; setActive({ id, source }); setNote(undefined); setNoteLoading(true); setError(''); setEditing(false); setViewingSource(!!mergeDraft); setCreating(false); createRequestId.current = undefined; setConfirmForget(false);
    try {
      let work = reads.current.get(key);
      if (!work) {
        work = call({ type: 'memory.note', ...scope, id, ...(remote && { sourceConversationId: source }) }).finally(() => {
          if (reads.current.get(key) === work) reads.current.delete(key);
        });
        reads.current.set(key, work);
      }
      const raw = record(await work);
      if (raw.id !== id || (raw.conversationId ?? conversationId) !== source || typeof raw.content !== 'string' || !checksumValid(raw.checksum)) throw new Error(t.receipt);
      if (alive.current && revision === noteRevision.current) { setNote(raw as unknown as BotMemoryFullNote); setContent(raw.content); setTags(Array.isArray(raw.tags) ? raw.tags.join(', ') : ''); }
    } catch (error) { if (alive.current && revision === noteRevision.current) setError(failure(error, t)); }
    finally { if (alive.current && revision === noteRevision.current) setNoteLoading(false); }
  };
  const initialNote = useRef(initialNoteId);
  const readInitial = useEffectEvent((id: string) => void read(id));
  useEffect(() => {
    if (suspended || tab !== 'archive' || !initialNote.current) return;
    let retired = false;
    void Promise.resolve().then(() => {
      if (retired || !initialNote.current) return;
      const id = initialNote.current;
      initialNote.current = undefined;
      readInitial(id);
    });
    return () => { retired = true; };
  }, [tab, suspended]);
  const mutate = async (kind: 'create' | 'update' | 'organize' | 'forget') => {
    if (foreignFilter || ((kind === 'forget' || kind === 'update') && (external || (note?.conversationId ?? conversationId) !== conversationId))
      || (kind === 'organize' && Object.values(selected).some(item => (item.conversationId ?? conversationId) !== conversationId))) return;
    const draft = kind === 'organize' ? mergeDraft : { content, tags };
    if (mutationLock.current || !['create', 'organize'].includes(kind) && !note || !draft || kind !== 'forget' && !draft.content.trim()) return;
    const rawTags = [...new Set(draft.tags.split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean))];
    if (kind !== 'forget' && (rawTags.length > 12 || rawTags.some(tag => Array.from(tag).length > 64))) { setError(t.tagsInvalid); return; }
    mutationLock.current = true; setMutating(true); setError(''); setNotice('');
    const sources = Object.values(selected).map(item => ({ id: item.id, expectedChecksum: item.checksum }));
    try {
      const input: BotMemoryWorkspaceRequest = kind === 'create' ? { type: 'memory.remember', ...scope, content, tags: tagsOf(tags), requestId: createRequestId.current ??= crypto.randomUUID() }
        : kind === 'forget' ? { type: 'memory.forget', ...scope, id: note!.id, expectedChecksum: note!.checksum }
        : kind === 'update' ? { type: 'memory.update', ...scope, id: note!.id, expectedChecksum: note!.checksum, content, tags: tagsOf(tags) }
          : { type: 'memory.organize', ...scope, sources, content: draft.content, tags: tagsOf(draft.tags) };
      cache.clear();
      const receipt = record(await call(input).finally(() => cache.clear()));
      const created = Array.isArray(receipt.receipts) ? receipt.receipts.map(record) : [];
      if (kind === 'create' ? receipt.withdrawn === true || !created.length || created.some(item => item.state !== 'indexed' || typeof item.id !== 'string' || !/^[a-f0-9]{64}$/i.test(item.id) || !checksumValid(item.checksum))
        : kind === 'forget' ? receipt.forgotten !== true || receipt.id !== note!.id
        : typeof receipt.id !== 'string' || !checksumValid(receipt.checksum) || receipt.state !== 'indexed'
          || kind === 'update' && receipt.id !== note!.id || kind === 'organize' && (!Array.isArray(receipt.archived) || !sources.every(source => (receipt.archived as unknown[]).includes(source.id)))) throw new Error(t.receipt);
      if (!alive.current) return;
      setNotice(kind === 'create' ? t.created : kind === 'forget' ? t.forgotten : kind === 'update' ? t.saved : t.organized); setEditing(false); setMergeDraft(undefined); setCreating(false); setConfirmForget(false);
      // The old excerpt and checksum are no longer valid. Never present them
      // as the saved version, even while waiting for the new file to verify.
      if (kind === 'forget' || kind === 'update') {
        const id = note!.id;
        reads.current.delete(noteKey(conversationId, id));
        setSelected(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
      }
      if (kind === 'forget') {
        setNote(undefined); setActive(undefined); setContent(''); setTags('');
        setCatalog(current => ({...current,items:current.items.filter(item => item.id !== note!.id || (item.conversationId ?? conversationId) !== conversationId)}));
      } else {
        if (kind === 'organize') setSelected({});
        if (kind === 'create') { setSearch(''); setQuery(''); setTag(''); setPosition(undefined); setPrevious([]); }
        await read(String(kind === 'create' ? created[0]!.id : receipt.id));
      }
      if (alive.current && catalogVisible.current) await currentLoad.current('refresh');
    } catch (error) { if (alive.current) setError(failure(error, t)); }
    finally { mutationLock.current = false; if (alive.current) setMutating(false); }
  };
  const selection = Object.values(selected);
  const zh = locale === 'zh-CN';
  const excerpt = activeId ? catalog.items.find(item => item.id === activeId && (item.conversationId ?? conversationId) === activeSource) : undefined;
  const origin = (source = conversationId) => {
    const room = rooms.get(source);
    return room && <DiaryOrigin room={room} current={conversationId} t={t} />;
  };
  const changeSource = (value: string) => {
    if (editing || creating || mergeDraft || mutating || value === sourceId) return;
    reads.current.clear();
    ++noteRevision.current;
    setSourceId(value); setSelected({}); setActive(undefined); setNote(undefined); setNoteLoading(false);
    setError(''); setNotice(''); setConfirmForget(false); setReaderOpen(false); setContent(''); setTags('');
    resetPage();
  };
  const resetPage = () => { setPosition(undefined); setPrevious([]); };
  const beginCreate = () => { ++noteRevision.current; setNoteLoading(false); setNote(undefined); setActive(undefined); setCreating(true); setMergeDraft(undefined); setEditing(false); setConfirmForget(false); setContent(''); setTags(''); setError(''); setNotice(''); createRequestId.current = crypto.randomUUID(); };
  const beginMerge = () => {
    setReaderOpen(true);
    setViewingSource(false);
    ++noteRevision.current; setNoteLoading(false); setConfirmForget(false); setError(''); setNotice('');
    if (mergeDraft) return;
    setMergeDraft({ content: '', tags: '' });
  };
  const showReader = readerOpen && !!(note || creating || mergeDraft || noteLoading || error || notice);
  const incomplete = !!(catalogError || catalog.privateOnly || catalog.unavailableCount);
  const problem = catalogError && <div className="bot-memory-alert" role="alert">{catalogError}
    <button type="button" disabled={mutating || !!loading} onClick={() => void load('refresh')}>{t.retry}</button>
  </div>;
  return <>
    {tab === 'archive' ? <div className="bot-memory-archive" data-reader-open={showReader}>
      <aside className="bot-memory-library">
        <header className="bot-memory-library-heading"><h3>{t.catalog}{!incomplete && catalog.total !== undefined && <small>{catalog.total} {t.total}</small>}</h3>
          {foreignFilter ? <span className="bot-memory-readonly">{t.readOnly}</span> :
            <button type="button" className="is-primary" aria-label={t.newNote} disabled={mutating || creating || !!mergeDraft}
              title={privateChat ? (zh ? '在当前私聊中新建日记' : 'Write in the current chat') : undefined}
              onClick={() => { setReaderOpen(true); beginCreate(); }}><BotIcon name="plus" />{t.newNote}</button>}</header>
        <form className="bot-memory-filters" onSubmit={event => { event.preventDefault(); resetPage(); setQuery(search.trim()); }}>
        <label className="bot-memory-search"><BotIcon name="search" /><input type="search" aria-label={t.search} placeholder={t.searchHint} disabled={mutating} value={search} maxLength={400} onChange={event => setSearch(event.target.value)} /><button type="submit" disabled={mutating}>{t.filter}</button></label>
        <div className="bot-memory-directories">
          {privateChat && !catalog.privateOnly && (catalog.conversations || sourceId) && <label className="bot-memory-tag-filter bot-memory-room-filter">
            <BotIcon name="chat" />
            <select aria-label={t.diarySource} value={sourceId} disabled={mutating || creating || editing || !!mergeDraft}
              title={rooms.has(sourceId) ? roomLabel(rooms.get(sourceId)!, conversationId, t) : t.allRooms}
              onChange={event => changeSource(event.target.value)}>
              <option value="">{t.allRooms}</option>
              {sourceId && !rooms.has(sourceId) && <option value={sourceId}>{t.noSource}</option>}
              {catalog.conversations?.map(room => <option key={room.id} value={room.id}>{roomLabel(room, conversationId, t)}</option>)}
            </select>
          </label>}
          <label className="bot-memory-tag-filter"><svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3 4h9l9 9-8 8-10-10z"/><circle cx="8" cy="9" r="1"/></svg><select aria-label={t.tags} disabled={mutating} value={tag} onChange={event => { resetPage(); setTag(event.target.value); }}><option value="">{t.allTags}</option>
            {tag && !catalog.tags.some(item => item.name === tag) && <option value={tag}>{tag}</option>}
            {catalog.tags.map(item => <option key={item.name} value={item.name}>{item.name} ({item.count})</option>)}</select></label>
        </div>
      </form>
        {!showReader && problem}
        {!catalogError && catalog.privateOnly && <div className="bot-memory-compatibility" role="status">
          <span>{zh ? '当前仅显示这段私聊的日记，重启应用后可查看其他会话。'
            : 'Only this chat’s journal is available. Restart the app to see entries from other conversations.'}</span>
          <button type="button" disabled={!!loading || mutating} onClick={() => cursor ? resetPage() : void load('refresh')}>{t.retry}</button>
        </div>}
        {!catalogError && !!catalog.unavailableCount && <div className="bot-memory-partial" role="alert">
          <span>{zh ? `有 ${catalog.unavailableCount} 个会话的日记暂时无法读取`
            : `Journal entries from ${catalog.unavailableCount} ${catalog.unavailableCount === 1 ? 'conversation' : 'conversations'} are temporarily unavailable.`}</span>
          <button type="button" disabled={!!loading || mutating} onClick={() => void load('refresh')}>{t.retry}</button>
        </div>}
        {catalog.activity && (!incomplete || catalog.activity.originals.archived > 0 || catalog.activity.originals.pending > 0) && <MemoryActivity activity={catalog.activity} locale={locale} privateChat={privateChat} onRefresh={() => void load('refresh')} disabled={!!loading || mutating} />}
      {(note || creating || mergeDraft || error || notice) && <button type="button" className="bot-memory-pane-toggle" onClick={() => setReaderOpen(true)}>{error || notice || t.resume}<BotIcon name="chevron-right" /></button>}
      <div key={pageKey} className="bot-memory-list" aria-busy={!!loading}>
        {loading === 'page' || (loading && !catalog.items.length) ? <p className="bot-memory-empty">{t.loading}</p>
          : !catalog.items.length && incomplete ? null
          : !catalog.items.length ? <div className="bot-memory-empty"><BotIcon name="memory" />
            {sourceId ? <><strong>{t.empty}</strong><button type="button" disabled={creating || editing || mutating || !!mergeDraft}
              onClick={() => changeSource('')}>{zh ? '查看全部会话' : 'Show all conversations'}</button></>
              : catalog.activity && !query && !tag && !catalog.unavailableCount ? <>
                <strong>{zh ? '伙伴还没有写日记' : 'No diary entries yet'}</strong>
                <span>{zh ? '可通过“原话关键词”回查已保留的对话。' : 'Search History keywords for archived messages.'}</span></>
              : <><strong>{t.empty}</strong>{!catalog.unavailableCount && <span>{t.emptyHint}</span>}</>}
          </div>
          : catalog.items.map(item => {
            const source = item.conversationId ?? conversationId, local = source === conversationId;
            const current = activeId === item.id && source === activeSource;
            return <article key={noteKey(source, item.id)} className={`bot-memory-row${current ? ' is-active' : ''}`}
              data-memory-note={item.id} data-memory-conversation={source}>
              {local ? <input type="checkbox" aria-label={`${t.select} ${item.content?.slice(0, 32) || item.id}`} checked={!!selected[item.id]}
                disabled={mutating || !['indexed', 'pending'].includes(item.indexState) || !checksumValid(item.checksum) || selection.length >= 20 && !selected[item.id]}
                onChange={event => {
                  const checked = event.target.checked;
                  setSelected(current => { const next = { ...current }; if (checked && Object.keys(next).length < 20) next[item.id] = item; else delete next[item.id]; return next; });
                }} /> : <span className="bot-memory-room-marker" title={t.readOnly}><BotIcon name="lock" /></span>}
              <button type="button" className="bot-memory-row-open" disabled={mutating || creating || editing}
                aria-current={current ? 'true' : undefined} onClick={() => void read(item.id, source)}>
                {origin(source)}
                <CatalogExcerpt item={item} locale={locale} />
              </button>
            </article>;
          })}
      </div>
      {(!incomplete || !!catalog.items.length || !!previous.length) && <div className="bot-memory-pagination"><button type="button" disabled={!!loading || mutating || !previous.length} onClick={() => { setPosition(previous.at(-1)); setPrevious(current => current.slice(0, -1)); }}>{t.previous}</button><span>{previous.length + 1} {t.page}</span><button type="button" disabled={!!loading || mutating || !catalog.nextCursor} onClick={() => { setPrevious(current => [...current, position]); setPosition({ value: catalog.nextCursor!, privateOnly: !!catalog.privateOnly }); }}>{t.next}</button></div>}
      {!!selection.length && <div className="bot-memory-selection"><span>{t.selected} <b>{selection.length}/20</b></span><button type="button" disabled={mutating} onClick={() => setSelected({})}>{t.clear}</button><button type="button" className="is-primary" disabled={mutating} onClick={beginMerge}>{t.organize}</button></div>}
      </aside>
      <section key={active ? noteKey(activeSource, active.id) : creating ? "create" : pageKey} className="bot-memory-reading" aria-busy={noteLoading || mutating}>
        <button type="button" className="bot-memory-pane-toggle" onClick={() => setReaderOpen(false)}><BotIcon name="chevron-left" />{t.catalog}</button>
        {showReader && problem}
        {error && <div className="bot-memory-alert" role="alert">{error}{!mergeDraft && activeId && <button type="button" disabled={mutating} onClick={() => void read(activeId, activeSource)}>{t.refresh}</button>}</div>}
        {notice && <p className="bot-memory-notice" role="status">{notice}</p>}
        {mergeDraft && viewingSource && <button type="button" className="bot-memory-pane-return" onClick={beginMerge}>
          <BotIcon name="chevron-left" />{zh ? '返回整理草稿' : 'Return to draft'}</button>}
        {noteLoading ? mutating ? null : <div className="bot-memory-loading-note" role="status">
          <p>{t.loading}</p>{origin(activeSource)}{excerpt?.content && <DiaryText text={excerpt.content} preview />}
        </div> : mergeDraft && !viewingSource ? <>
          <header className="bot-memory-reading-heading"><div><small>{selection.length} {t.total}</small><h3>{t.mergeTitle}</h3></div><button type="button" disabled={mutating} onClick={() => { setMergeDraft(undefined); setError(''); }}>{t.cancel}</button></header>
          <p className="bot-memory-hint">{selection.length ? t.mergeHint : zh ? '请重新选择并核对原文。当前整理草稿已保留。' : 'Your draft is here. Select the source entries again and review them before saving.'}</p><div className="bot-memory-source-chips">{selection.map(item => <span key={item.id}>{item.content?.slice(0, 38) || item.id.slice(0, 12)}</span>)}</div>
          <Editor {...mergeDraft} setContent={value => setMergeDraft({ ...mergeDraft, content: value })} setTags={value => setMergeDraft({ ...mergeDraft, tags: value })} disabled={mutating} t={t} placeholder={t.mergePlaceholder} />
          <button type="button" className="bot-memory-submit is-primary" disabled={mutating || !mergeDraft.content.trim() || !selection.length} onClick={() => void mutate('organize')}>{mutating ? t.saving : t.mergeSubmit}</button></>
        : creating ? <><header className="bot-memory-reading-heading"><h3>{t.newNote}</h3><button type="button" disabled={mutating} onClick={() => { setCreating(false); createRequestId.current = undefined; setContent(''); setTags(''); setError(''); }}>{t.cancel}</button></header><Editor content={content} tags={tags} setContent={value => { if (value !== content) createRequestId.current = undefined; setContent(value); }} setTags={value => { if (value !== tags) createRequestId.current = undefined; setTags(value); }} disabled={mutating} t={t} placeholder={t.createHint} /><button type="button" className="bot-memory-submit is-primary" disabled={mutating || !content.trim()} onClick={() => void mutate('create')}>{mutating ? t.saving : t.create}</button></>
        : note ? <><header className="bot-memory-reading-heading">
            <div className="bot-memory-note-meta">{origin(activeSource)}
              {external && <span className="bot-memory-readonly">{t.readOnly}</span>}{stamp(note.updatedAt || note.createdAt, locale, t.unprovided)}<span data-state={note.indexState}>{stateLabel(note.indexState, t)}</span></div>
            <div className="bot-memory-note-tools" hidden={!!mergeDraft}><button type="button" aria-label={t.refresh} title={t.refresh} disabled={mutating} onClick={() => void read(note.id, activeSource)}><NoteIcon name="refresh" /></button>
              {!external && <button type="button" className="bot-memory-edit" aria-label={t.edit} title={t.edit} disabled={mutating || !['indexed', 'pending'].includes(note.indexState) || !checksumValid(note.checksum)} onClick={() => { setEditing(true); setConfirmForget(false); }}><NoteIcon name="edit" /><span>{t.editShort}</span></button>}
              {!external && note.indexState !== 'archived' && <details className="bot-memory-more" onBlur={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); } }}><summary aria-label={t.actions} title={t.actions} aria-haspopup="menu"><NoteIcon name="more" /></summary><div className="bot-memory-popover" role="menu" aria-label={t.actions}><button type="button" role="menuitem" className="is-danger" disabled={mutating} onClick={event => { setConfirmForget(true); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{t.forget}</button></div></details>}
            </div>
          </header>
          {editing && !external ? <><Editor content={content} tags={tags} setContent={setContent} setTags={setTags} disabled={mutating} t={t} /><div className="bot-memory-actions"><button type="button" disabled={mutating} onClick={() => { setEditing(false); setContent(note.content); setTags(note.tags?.join(', ') || ''); }}>{t.cancel}</button><button type="button" className="is-primary" disabled={mutating || !content.trim()} onClick={() => void mutate('update')}>{mutating ? t.saving : t.save}</button></div></>
          : <><DiaryText text={note.content} /><div className="bot-memory-note-tags">{note.tags?.map(value => <span key={value}>{value}</span>)}</div>
            {(note.sourceEventId || !!note.sourceMessageIds?.length) && <details className="bot-memory-note-sources"><summary>{t.source}{note.sourceMessageIds?.length ? ` · ${note.sourceMessageIds.length}` : ''}</summary>{note.sourceEventId && <p>{note.sourceEventId}</p>}{note.sourceMessageIds?.map(id => <p key={id}>{id}</p>)}</details>}</>}
          {confirmForget && !external && <div className="bot-memory-confirm"><p>{t.forgetHint}</p><button type="button" disabled={mutating} onClick={() => setConfirmForget(false)}>{t.cancel}</button><button type="button" className="is-danger" disabled={mutating} onClick={() => void mutate('forget')}>{mutating ? t.saving : t.forgetConfirm}</button></div>}</>
        : !error && catalog.items.length ? <div className="bot-memory-digest">
          <header><h3>{zh ? '日记摘读' : 'Journal previews'}</h3><span>{tag || query || (zh ? '按记录时间倒序' : 'Newest first')}</span></header>
          {catalog.items.slice(0, 4).map(item => <article key={noteKey(item.conversationId ?? conversationId, item.id)}>
            <div className="bot-memory-preview-meta">{origin(item.conversationId)}
              {stamp(item.updatedAt || item.createdAt, locale, t.unprovided)}
            </div>
            <DiaryText text={item.content || item.id.slice(0, 12)} preview />
            <button type="button" disabled={mutating} onClick={() => void read(item.id, item.conversationId)}>
              {zh ? '阅读全文' : 'Read entry'}<BotIcon name="chevron-right" />
            </button>
          </article>)}
        </div> : !error && !incomplete && !notice && <div className="bot-memory-empty bot-memory-reading-empty">
          <BotIcon name="journal" />
          {loading ? <p role="status">{t.loading}</p> : query || tag || sourceId ? <><h3>{t.empty}</h3><p>{t.emptyHint}</p></> :
            <><h3>{zh ? '写下第一篇日记' : 'Start a journal'}</h3>
              <button type="button" onClick={beginCreate}>{zh ? '开始记录' : 'Start writing'}</button></>}
        </div>}
      </section>
    </div> : tab === 'learning' ? <div className="bot-memory-learning">{!suspended && <BotPresenceObservations embedded api={api} {...scope} companionName={companion.name} zh={locale === 'zh-CN'} onJournalChange={journalChanged} />}</div>
      : tab === 'recall' ? <RecallPanel key={evidenceRevision} call={call} scope={scope} locale={locale} initialQuery={evidenceRevision ? undefined : initialQuery} />
      : tab === 'maintenance' && <BotMemoryMaintenance reviewTarget={reviewTarget} key={JSON.stringify(scope)} onCatalogChange={maintenanceChanged} api={api} {...scope} locale={locale} />}
    <BotMemoryRiverFix key={'fix-' + evidenceRevision} call={call} {...scope} title={title} locale={locale} suspended={suspended || tab !== 'riverFix'} initialQuery={evidenceRevision ? undefined : initialQuery} />
  </>;
}
function MemoryActivity({ activity: { originals }, locale, onRefresh, disabled, privateChat }: { activity: BotMemoryActivity; privateChat: boolean; locale: Locale; onRefresh(): void; disabled: boolean }) {
  const zh = locale === 'zh-CN';
  return <section className="bot-memory-activity" aria-label={zh ? '自动记忆状态' : 'Automatic memory status'}>
    <div><strong>{privateChat && (zh ? '当前私聊 · ' : 'Current chat · ')}{zh ? `已保留 ${originals.archived} 条原话` : `${originals.archived} original messages archived`}</strong><button type="button" disabled={disabled} onClick={onRefresh}>{zh ? '刷新状态' : 'Refresh status'}</button></div>
    {originals.pending > 0 && <p>{zh ? `${originals.pending} 条原话正在等待保留。` : `${originals.pending} original messages awaiting archive.`}</p>}
  </section>;
}
const CatalogExcerpt = memo(function CatalogExcerpt({item,locale}:{item:BotMemoryCatalogItem; locale:Locale}) {
  const lines = item.content?.trim().split('\n') ?? [];
  const title = lines[0]?.replace(/^#{1,6}\s+/, '') || item.id.slice(0, 12);
  return <>
    <strong>{title.slice(0, 72)}</strong>
    <p>{lines.slice(1).join(' ').trim().slice(0, 150) || title.slice(72, 200)}</p>
    <footer>{stamp(item.updatedAt || item.createdAt,locale,labels[locale].unprovided)}
      <small data-state={item.indexState}>{stateLabel(item.indexState,labels[locale])}</small>
    </footer>
    {!!item.tags?.length && <div className="bot-memory-row-tags">{item.tags.slice(0, 3).map(value => <span key={value}>{value}</span>)}</div>}
  </>;
});

const DiaryText = memo(function DiaryText({text,preview=false}:{text:string;preview?:boolean}) {
  const clean = text.trim().replace(/\r\n?/g, '\n');
  const lineEnd = clean.indexOf('\n');
  const title = lineEnd === -1 ? clean : clean.slice(0, lineEnd);
  // A short paragraph (including a truncated preview) is not a heading.
  // Preserve explicit Markdown headings and short standalone title lines.
  const isTitle = title.length <= 90 && (/^#{1,6}\s+\S/u.test(title) ||
    (lineEnd > 0 && title.length <= 48 && !/[。！？!?；;]|[.，,…]$/u.test(title.trimEnd())));
  const body = isTitle ? clean.slice(title.length).trim() : clean;
  const paragraphs = body.split(/\n[ \t]*\n+/, 121);
  return <div className={preview ? 'bot-memory-excerpt' : 'bot-memory-fulltext'}>
    {isTitle && <h3>{title.replace(/^#{1,6}\s+/, '')}</h3>}
    {body && (preview || paragraphs.length > 120
      ? <p>{body}</p> : paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>))}
  </div>;
});
function NoteIcon({ name }: { name: 'edit' | 'refresh' | 'more' }) {
  if (name === 'more') return <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="13" cy="8" r="1.2" /></svg>;
  const d = name === 'edit'  ? 'M15 4l5 5M4 20l4-1L20 7a2.1 2.1 0 0 0-3-3L5 16z' : 'M20 10a8 8 0 1 0-1 7M20 4v6h-6';
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}
function Editor({ content, tags, setContent, setTags, disabled, t, placeholder }: { content: string; tags: string; setContent(value: string): void; setTags(value: string): void; disabled: boolean; t: Words; placeholder?: string }) {
  return <div className="bot-memory-editor"><BotTextField label={t.content} aria-label={t.content} value={content} onChange={event => setContent(event.target.value)} disabled={disabled} maxLength={24000} rows={10} showCount placeholder={placeholder} /><label>{t.editTags}<input aria-label={t.editTags} value={tags} maxLength={800} onChange={event => setTags(event.target.value)} disabled={disabled} /></label></div>;
}
type RecallPanelProps = { call(input: BotMemoryWorkspaceRequest): Promise<unknown>; scope: { conversationId: string; companionId: string }; locale: Locale };

function ReferenceImport({ call, scope, locale }: RecallPanelProps) {
  const zh = locale === 'zh-CN', [file, setFile] = useState<File>(), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const save = async () => {
    if (!file || busy) return;
    setBusy(true); setMessage('');
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error(zh ? '请选择小于等于 2 MiB 的文档。' : 'Choose a document of up to 2 MiB.');
      const content = await file.text();
      const receipt = record(await call({ type: 'memory.knowledge.put', ...scope, library: 'Companion', fileName: file.name, content }));
      if (receipt.indexStatus !== 'queued' || receipt.fileName !== file.name) throw new Error(labels[locale].receipt);
      setMessage(zh ? `${file.name} 已保存，正在建立索引。` : `${file.name} saved and queued for indexing.`);
    } catch (error) { setMessage(failure(error, labels[locale])); }
    finally { setBusy(false); }
  };
  return <details className="bot-memory-reference-import"><summary>{zh ? '导入参考资料' : 'Import a reference document'}</summary>
    <p>{zh ? '伙伴可以在当前受众范围内查阅这些资料。同名文档会被替换。' : 'The companion can consult these documents in this audience. A file with the same name will be replaced.'}</p>
    <input type="file" aria-label={zh ? '参考文档' : 'Reference document'} accept=".md,.txt,.json,.html" disabled={busy} onChange={event => { setFile(event.target.files?.[0]); setMessage(''); }} />
    <button type="button" disabled={!file || busy} onClick={() => void save()}>{zh ? '导入' : 'Import'}</button>{message && <p role="status">{message}</p>}
  </details>;
}
function OriginalPassage({ hit, call, scope, locale }: RecallPanelProps & { hit:BotMemoryRecallReport['hits'][number] }) {
  const [text, setText] = useState<string>(), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const zh = locale === 'zh-CN', source = hit.threadSource;
  const id = hit.source;
  if (!source || !id || !/^[a-f0-9]{64}$/u.test(id)) return null;
  const read = async () => {
    if (busy) return;
    if (text) { setText(undefined); return; }
    setBusy(true); setFailed(false);
    try {
      const note = record(await call({ type:'memory.note', ...scope, id }));
      if (note.id !== id || (note.conversationId ?? scope.conversationId) !== scope.conversationId ||
          note.sourceEventId !== source.eventId || !checksumValid(note.checksum) ||
          (source.checksum && note.checksum !== source.checksum) || typeof note.content !== 'string' ||
          (!source.checksum && !note.content.includes(hit.text))) throw Error();
      setText(note.content);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <div className="bot-memory-original">
    <button type="button" onClick={() => void read()} disabled={busy} aria-expanded={!!text}><BotIcon name="journal" />
      {text ? zh ? '收起原文' : 'Hide entry' : busy ? labels[locale].loading : zh ? '查看日记原文' : 'Read original entry'}</button>
    {failed && <p role="alert">{zh ? '原文已变化或不可用，请重新试查。' : 'Entry changed or unavailable. Run the search again.'}</p>}
    {text && <DiaryText text={text} />}
  </div>;
}
function ThreadEvidence({ result, locale, call, scope }: RecallPanelProps & { result: BotMemoryRecallReport }) {
  const thread = result.thread, zh = locale === 'zh-CN', t = labels[locale];
  if (!thread || thread.status === 'unavailable') {
    const reason = thread?.reason;
    const message = reason === 'memory-thread-unsupported'
      ? zh ? '当前索引不支持记忆脉络。可改用语义查找或原话关键词。' : 'This index cannot trace a thread. Try semantic search or history keywords.'
      : reason === 'memory-source-withdrawn' || reason === 'memory-source-revision-changed'
      ? zh ? '来源已撤回或发生变化。本次未展示片段，请重新试查。' : 'A source was withdrawn or changed. No excerpts are shown. Try again.'
      : reason === 'memory-provenance-capacity'
      ? zh ? '关联来源过多，请缩小查询范围。' : 'Too many sources to verify. Narrow your query.'
      : zh ? '暂时无法核实日记来源。请用原话关键词核对。' : 'Journal sources could not be verified. Try history keywords.';
    return <p className="bot-memory-alert" role="status">{message}</p>;
  }
  const partial = thread.status === 'partial';
  return <>
    <p className="bot-memory-hint bot-memory-result-notice" role="status">
      {partial ? zh ? '本次追溯不完整' : 'Partial results' : zh ? '本次追溯完成' : 'Trace complete'}
      {thread.probes > 0 && (zh ? ` · ${thread.probes} 次检索` : ` · ${thread.probes} probes`)}
      {thread.truncated && (zh ? ' · 仅展示部分片段' : ' · Some excerpts were omitted')}
      {thread.degraded && <strong>{zh ? ' · 降级检索，使用了近似向量匹配' : ' · Limited index, approximate vector search used'}</strong>}
    </p>
    {!result.hits.length && <div className="bot-memory-empty"><strong>{partial
      ? zh ? '目前没有可展示的证据' : 'No verified excerpts so far'
      : t.noHits}</strong><p>{partial ? zh ? '请用更具体的关键词再试。' : 'Try more specific terms.' : t.noHitsHint}</p></div>}
    <ol className="bot-memory-hits" aria-label={zh ? '按日记日期排列的证据' : 'Evidence by journal date'}>
      {result.hits.map(hit => {
        const source = hit.threadSource;
        return <li key={hit.rank} className="bot-memory-hit">
          <span className="bot-memory-rank" aria-label={t.rank}>{hit.rank}</span>
          <article>
            <header><strong><time dateTime={hit.date}>{hit.date || (zh ? '日记日期未知' : 'Undated entry')}</time></strong>
              {source?.writtenAt && <span>{zh ? '写于 ' : 'Written '}{stamp(source.writtenAt, locale, t.unprovided)}</span>}</header>
            <p>{hit.text}</p>
            <OriginalPassage key={result.requestId + ':' + hit.source} hit={hit} call={call} scope={scope} locale={locale} />
            <details><summary>{zh ? '核对来源' : 'Check sources'}</summary><dl>
              <div><dt>{zh ? '日记编号' : 'Entry ID'}</dt><dd>{hit.source}</dd></div>
              {source?.chunkId !== undefined && <div><dt>{zh ? '片段编号' : 'Chunk ID'}</dt><dd>{source.chunkId}</dd></div>}
              {source && <div><dt>{zh ? '来源事件' : 'Source event'}</dt><dd>{source.eventId}</dd></div>}
              {source && source.messageCount > 0 && <div><dt>{zh ? '来源消息' : 'Messages'} · {source.messageCount}</dt>
                <dd>{source.messageIds.join(' · ')}{source.messageCount > source.messageIds.length && ' …'}</dd></div>}
              {hit.score !== undefined && <div><dt>{t.score}</dt><dd>{hit.score}</dd></div>}
            </dl></details>
          </article>
        </li>;
      })}
    </ol>
  </>;
}
function RecallPanel({ call, scope, locale, initialQuery }: RecallPanelProps & { initialQuery?: string }) {
  const t = labels[locale], [query, setQuery] = useState(initialQuery?.slice(0, 4000) ?? ''), [mode, setMode] = useState<BotMemoryRecallMode>('passive'), [result, setResult] = useState<BotMemoryRecallReport>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [records, setRecords] = useState<BotMemoryRecallReport[]>(), [recordsLoading, setRecordsLoading] = useState(false), [recordsError, setRecordsError] = useState('');
  const revision = useRef(0), lock = useRef(false), recordsRevision = useRef(0);
  const presentation = result?.presentation ?? (result?.hits.length ? 'ranked' : result?.mode === 'history' ? 'unavailable'
    : record(result?.coverage).finalRankingAvailable === false ? (result?.evidence ? 'formatted' : 'unavailable') : 'empty');
  useEffect(() => () => { ++revision.current; ++recordsRevision.current; }, []);
  const invalidate = () => { ++revision.current; lock.current = false; setBusy(false); setResult(undefined); setError(''); };
  const run = async () => {
    if (!query.trim() || lock.current) return;
    const current = ++revision.current; lock.current = true; setBusy(true); setError(''); setResult(undefined);
    try {
      const value = record(await call({ type: 'memory.recall', ...scope, query: query.trim(), mode }));
      if (!Array.isArray(value.hits) || !Array.isArray(value.stages) || value.mode !== mode) throw new Error(t.receipt);
      if (current === revision.current) setResult(value as unknown as BotMemoryRecallReport);
    } catch (error) { if (current === revision.current) setError(failure(error, t)); }
    finally { if (current === revision.current) { lock.current = false; setBusy(false); } }
  };
  const loadRecords = async () => {
    const current = ++recordsRevision.current; setRecordsLoading(true); setRecordsError('');
    try {
      const value = record(await call({ type: 'memory.recall.records', ...scope, limit: 5 }));
      if (!Array.isArray(value.reports)) throw new Error(t.receipt);
      if (current === recordsRevision.current) setRecords((value.reports as BotMemoryRecallReport[]).slice(0, 5));
    } catch (error) { if (current === recordsRevision.current) setRecordsError(failure(error, t)); }
    finally { if (current === recordsRevision.current) setRecordsLoading(false); }
  };
  const zh = locale === 'zh-CN';
  const examples = mode === 'thread' ? zh ? ['回顾一下我们开发游戏的过程', '上次的约定后来改过几次？']
    : ['Walk me through the development of our game', 'How did our plans change?']
    : mode === 'history' ? zh ? ['下次见面', '周末计划', '电影'] : ['Next meeting', 'Weekend plans', 'Movies']
    : mode === 'semantic' ? zh ? ['最近在读的书', '旅行中难忘的事'] : ['Books we have been reading', 'Memorable trips']
    : zh ? ['我们上次说好什么时候见面？', '之前讨论的周末计划后来改成了什么？'] : ['When did we plan to meet?', 'What did we decide for the weekend?'];
  const modeLabels = zh ? ['模拟聊天中的自动召回', '按意思查找相关日记', '按关键词查找聊天原文', '按时间核对经过和更正']
    : ['Simulate chat recall', 'Find related journal entries', 'Search original messages', 'Review the sequence of events'];
  return <section className="bot-memory-recall">
    <aside className="bot-memory-recall-sidebar">
      <h3>{zh ? '查找方式' : 'Search method'}</h3>
      <div className="bot-memory-methods">
        {(['passive', 'semantic', 'history', 'thread'] as const).map((value, i) =>
          <button key={value} type="button" aria-label={t[value]} aria-pressed={mode === value}
            onClick={() => { if (mode !== value) { invalidate(); setMode(value); } }}>
            <BotIcon name={value === 'passive' ? 'memory' : value === 'semantic' ? 'journal' : value === 'thread' ? 'history' : 'chat'} />
            <span>{t[value]}<small>{modeLabels[i]}</small></span>{mode === value && <BotIcon name="check" />}
          </button>)}
      </div>
    <div className="bot-memory-recall-records"><button type="button" disabled={recordsLoading} onClick={() => void loadRecords()}><BotIcon name="history" />{recordsLoading ? t.loading : t.recent}</button>{recordsError && <span role="alert">{recordsError}</span>}{records && <div>{!records.length ? <small>{t.noRecent}</small> : records.map(item => <button type="button" key={item.requestId} onClick={() => { invalidate(); setQuery(item.query); setMode(item.mode); setResult(item); }}>{stamp(item.createdAt, locale, t.unprovided)}<span>{item.query}</span><small>{t[item.mode]}</small></button>)}</div>}</div>

      <ReferenceImport call={call} scope={scope} locale={locale} />
    </aside>
    <div className="bot-memory-recall-main">
      <form onSubmit={event => { event.preventDefault(); void run(); }} className="bot-memory-recall-query"
        onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault(); void run();
          }
        }}>
        <BotTextField label={t.query} aria-label={t.query} placeholder={mode === 'history' ? t.historyQueryHint : mode === 'thread' ? examples[0] : t.queryHint}
          value={query} maxLength={4000} onChange={event => { invalidate(); setQuery(event.target.value); }} rows={2} showCount />
        <div className="bot-memory-recall-controls">
          <p>{t[`${mode}Hint`]}</p>
          <button className="is-primary" type="submit" disabled={busy || !query.trim()} title="Ctrl + Enter">
            <BotIcon name="search" />{busy ? t.running : t.run}
          </button>
        </div>
      </form>
    <div className="bot-memory-recall-output" aria-busy={busy}>{error && <p className="bot-memory-alert" role="alert">{error}</p>}{busy && <p className="bot-memory-empty" role="status">{t.running}</p>}
      {result && <><header className="bot-memory-result-heading"><h3>{result.mode === 'thread' ? t.thread : t.result} {(presentation === 'ranked' || presentation === 'chronological' || presentation === 'empty') && <span>{result.hits.length}</span>}</h3><span>{t.duration} <b>{memoryRecallDuration(result.totalMs, locale)}</b></span></header>
        <BotMemoryRecallStatus result={result} locale={locale} />
        {result.mode === 'thread' ? <ThreadEvidence result={result} locale={locale} call={call} scope={scope} /> : <>
        {result.notice && <p className="bot-memory-hint bot-memory-result-notice">{result.notice}</p>}
        <BotMemoryRecallDiagnostics stages={result.stages} locale={locale} />
        {presentation === 'empty' && <div className="bot-memory-empty"><strong>{t.noHits}</strong><p>{t.noHitsHint}</p></div>}
        {presentation === 'unavailable' && <p className="bot-memory-hint">{t.unavailableResult}</p>}
        {presentation === 'formatted' && <article className="bot-memory-evidence"><h4>{result.mode === 'history' ? t.historySource : t.formattedSource}</h4><pre>{result.evidence}</pre>{result.evidenceTruncated && <small>{t.excerpt}</small>}</article>}
        <ol className="bot-memory-hits">{result.hits.map((hit, index) => <li key={index} className="bot-memory-hit"><span className="bot-memory-rank" aria-label={t.rank}>{hit.rank ?? t.unprovided}</span><article><header><span>{t.source} · {hit.source || t.unprovided}</span><time>{t.date} · {memoryRecallDate(hit) || t.unprovided}</time></header><p>{hit.text}</p><footer><span>{t.score} <b>{typeof hit.score === 'number' && Number.isFinite(hit.score) ? hit.score : t.unprovided}</b></span></footer>{hit.scores && <details><summary>{t.scores}</summary><dl>{Object.entries(hit.scores).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{printable(value, t.unprovided)}</dd></div>)}</dl></details>}</article></li>)}</ol>
        {presentation !== 'formatted' && result.evidence !== undefined && <details className="bot-memory-evidence"><summary>{t.evidence}</summary><pre>{result.evidence || t.unprovided}</pre>{result.evidenceTruncated && <small>{t.excerpt}</small>}</details>}<details className="bot-memory-evidence"><summary>{t.coverage}</summary><pre>{printable(result.coverage, t.unprovided)}</pre></details>{result.raw !== undefined && <details className="bot-memory-evidence"><summary>{t.raw}</summary><pre>{printable(result.raw, t.unprovided)}</pre></details>}</>}
      </>}
      {!result && !busy && !error && <section className="bot-memory-examples">
        <h4>{zh ? '试试这些问法' : 'Try a sample query'}</h4>
        {examples.map(example => <button key={example} type="button" onClick={() => {
          setQuery(example); document.querySelector<HTMLTextAreaElement>('.bot-memory-recall-query textarea')?.focus();
        }}>{example}<BotIcon name="arrow" /></button>)}
        <p>{zh ? '试查不会向伙伴发消息，也不会写入日记。' : 'Trials do not send a chat message or write a journal entry.'}</p>
      </section>}
    </div>
    </div>
  </section>;
}
