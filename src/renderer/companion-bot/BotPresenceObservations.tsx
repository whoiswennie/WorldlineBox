import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  BotPresenceObservation,
  BotPresenceObservationBatch,
  BotPresenceObservationFilter,
  BotPresenceObservationPage,
  BotPresenceTranscriptRow,
  BotResponse,
  WorldlineBoxBotApi,
} from '../../shared/companion-bot';
import { desktopCaptureTimestamp } from '../../shared/companion-recording-time';
import { ExperienceLabel, ExperienceNote, ExperienceText, ExperienceTools } from './BotExperienceTools';
import { BotExperiencePlan } from './BotExperiencePlan';
import { BotIcon } from './BotIcon';
import { BotObservationMediaViewer, type ObservationMediaItem } from './BotObservationMediaViewer';
import { BotObservationEditor } from './BotObservationEditor';
import { BotPresenceJournals } from './BotPresenceJournals';
import { BotPresenceRecordDays } from './BotPresenceRecordDays';
import { botTime, localDay } from './bot-date';
import { BotTime } from './BotTime';
import { useBotToday } from './use-bot-today';
import './bot-desktop-capture.css';
import './bot-observation-workspace.css';

type View = 'observations' | 'transcripts' | 'journals';
interface Scope {
  api: WorldlineBoxBotApi;
  conversationId: string;
  companionId: string;
  zh: boolean;
}
const pageSize = 24;
const batchStates: Record<BotPresenceObservationBatch['stage'], [string, string]> = {
  collecting: ['等待时段整理', 'Awaiting scheduled review'],
  preprocessing: ['等待本机处理录像和音轨', 'Waiting for local video and audio processing'],
  queued: ['等待后台整理', 'Queued for organization'],
  'waiting-for-idle': ['刚有过交流，待伙伴空闲后整理', 'Waiting for a quiet interval after recent conversation'],
  retrying: ['等待再次整理', 'Waiting to retry'],
  organizing: ['正在整理这一批记录', 'Organizing this batch'],
  indexing: ['手记已出稿，等待写入记忆索引', 'Draft written, awaiting the memory index'],
  learned: ['手记已写入记忆', 'Journal indexed'],
  reviewed: ['已审阅，无需写手记', 'Reviewed, no journal entry needed'],
  invalid: ['两次手记均未通过内容检查，已停止自动重试', 'Both drafts failed validation. Automatic retries stopped.'],
  discarded: ['此批已跳过', 'Batch skipped'],
};
const trackStates: Record<NonNullable<BotPresenceObservation['processing']>, [string, string]> = {
  ready: ['已转写', 'Transcribed'],
  pending: ['正在等待本机转写', 'Awaiting local transcription'],
  silent: ['音轨中未识别到对白', 'No speech detected in the audio track'],
  'no-audio': ['录像没有音轨', 'The recording has no audio track'],
  unavailable: ['本机语音识别不可用', 'Local speech recognition is unavailable'],
  failed: ['此段转写失败', 'Transcription failed for this recording'],
  expired: ['原始转写稿已自动清理', 'The source transcript has been cleared'],
  writing: ['正在保存录像', 'Saving recording'],
  transcribing: ['正在本机转写', 'Transcribing locally'],
  retrying: ['转写等待重试', 'Transcription will retry'],
};
const kinds: Record<BotPresenceObservation['kind'], [string, string]> = {
  screen: ['屏幕截图', 'Screenshot'],
  motion: ['录像拼图', 'Recording frames'],
  clip: ['原始录像', 'Original recording'],
  audio: ['电脑声音', 'System audio'],
  message: ['私聊消息', 'Chat message'],
  journal: ['手记', 'Journal'],
};
const rowIcons = { screen: 'screen', motion: 'image', clip: 'video', audio: 'volume', message: 'quote', journal:'journal' } as const;
const views = [
  ['observations', 'list', '观察明细', 'Observations'], ['transcripts', 'dictation', '录像音轨转写', 'Audio transcripts'],
  ['journals', 'journal', '手记与回顾', 'Journals and reviews'],
] as const;
const mediaStates: Record<NonNullable<BotPresenceObservation['fileState']>, [string, string]> = {
  writing: ['正在保存', 'Saving'],
  available: ['可查看', 'Available'],
  cleared: ['原始素材已清理', 'Original media cleared'],
  unavailable: ['素材暂不可用', 'Media unavailable'],
};

// Keep both the keyboard-friendly compact selector and the desktop list bounded,
// even for days containing hundreds of short sessions.
function Intervals({ batches, batch, zh, clock, select }: {
  batches: BotPresenceObservationBatch[]; batch: string; zh: boolean; clock(at: number): string; select(id: string): void;
}) {
  const [index, setIndex] = useState<number>();
  const pages = Math.max(1, Math.ceil(batches.length / pageSize));
  const page = Math.min(pages - 1, index ?? Math.floor(Math.max(0, batches.findIndex(item => item.id === batch)) / pageSize));
  const rows = batches.slice(page * pageSize, (page + 1) * pageSize).map(item => ({
    ...item, range: clock(item.from).slice(0, 5) + ' – ' + clock(item.to).slice(0, 5),
    status: batchStates[item.stage][zh ? 0 : 1],
  }));
  const label = zh ? '观察时段' : 'Observation intervals';
  const all = zh ? '全天' : 'All day';
  return <div className="obs-intervals">
    <div className="obs-section-label">{label}<span>{batches.length}</span></div>
    <select value={batch} aria-label={label} onChange={e => select(e.target.value)}>
      <option value="">{all}</option>
      {batch && !rows.some(item => item.id === batch) && <option value={batch} disabled>{zh ? '选择时段' : 'Choose an interval'}</option>}
      {rows.map(item => <option key={item.id} value={item.id}>{item.range} · {item.status}</option>)}
    </select>
    <div className="obs-interval-list" key={page}>
      <button type="button" aria-pressed={!batch} onClick={() => select('')}><BotIcon name="list" />{all}</button>
      {rows.map(item => <button key={item.id} type="button" aria-pressed={batch === item.id}
        title={item.range + ' · ' + item.status} onClick={() => select(item.id)}>
        <i data-stage={item.stage} /><strong>{item.range}</strong><small>{item.status}</small>
      </button>)}
    </div>
    {pages > 1 && <div className="obs-interval-pages">
      <button type="button" disabled={!page} aria-label={zh ? '较新时段' : 'Newer intervals'} onClick={() => setIndex(page - 1)}><BotIcon name="chevron-left" /></button>
      <span>{page + 1} / {pages}</span>
      <button type="button" disabled={page + 1 >= pages} aria-label={zh ? '较早时段' : 'Older intervals'} onClick={() => setIndex(page + 1)}><BotIcon name="chevron-right" /></button>
    </div>}
  </div>;
}

function ReviewInterval({ api, conversationId, companionId, day, batch, zh, changed }: Scope & {
  day: string; batch: BotPresenceObservationBatch; changed(): void;
}) {
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const submitting = useRef(false);
  async function review() {
    if (submitting.current || !batch.canReview) return;
    submitting.current = true;
    setBusy(true); setMessage('');
    try {
      const reply = await api.request({ type: 'presence.learning.review', conversationId, companionId, day, batchId: batch.id });
      if (!reply.ok) throw Error(reply.error);
      setQueued(true);
      changed();
    } catch (error) {
      setMessage(error instanceof Error && error.message ? error.message : zh ? '暂时无法提交整理' : 'Could not queue the review');
      submitting.current = false;
      changed();
    } finally { setBusy(false); }
  }
  if (!batch.canReview && !queued && !message) return null;
  return <div className="obs-review-action">
    {batch.canReview && !queued && <button type="button" disabled={busy} onClick={() => void review()}>
      <BotIcon name="journal" />{busy ? (zh ? '正在提交' : 'Submitting') : (zh ? '整理这个时段' : 'Review this interval')}
    </button>}
    {queued && ['collecting', 'queued', 'preprocessing'].includes(batch.stage) &&
      <small role="status">{zh ? '已排入后台整理' : 'Queued for background review'}</small>}
    {message && <small role="alert">{message}</small>}
  </div>;
}

function TranscriptTimes({
  row,
  clock,
}: {
  row: Pick<BotPresenceTranscriptRow, 'startSeconds' | 'endSeconds' | 'from' | 'to'>;
  clock(at: number): string;
}) {
  return (
    <div className="bot-transcript-time">
      {row.startSeconds !== null && row.endSeconds !== null && (
        <strong>
          {desktopCaptureTimestamp(row.startSeconds)} – {desktopCaptureTimestamp(row.endSeconds)}
        </strong>
      )}
      <span>
        {clock(row.from)} – {clock(row.to)}
      </span>
    </div>
  );
}

export function BotPresenceObservations({
  api,
  conversationId,
  companionId,
  initialDay,
  initialView = 'observations',
  companionName,
  showMain = false,
  embedded = false,
  zh,
  onClose,
  onJournalChange,
}: Scope & { initialDay?: string; initialView?: View; companionName?: string; showMain?: boolean; embedded?: boolean; onClose?(): void; onJournalChange?(id: string, deleted: boolean): void }) {
  const title = useId(),
    dialog = useRef<HTMLDialogElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    raise = useRef(showMain && !embedded),
    records = useRef<HTMLElement>(null);
  const [journalRail, setJournalRail] = useState<HTMLDivElement | null>(null);
  const [dateReady, setDateReady] = useState(!embedded || !!initialDay);
  const [day, setDay] = useState(initialDay ?? localDay),
    [view, setView] = useState(initialView);
  const [batch, setBatch] = useState(''),
    [offsets, setOffsets] = useState<{offset:number;after?:BotPresenceObservationPage['nextPosition']}[]>([{offset:0}]),
    [refresh, setRefresh] = useState(0);
  const {offset, after} = offsets.at(-1)!;
  const [groupOffsets, setGroupOffsets] = useState([0]);
  const groupOffset = groupOffsets.at(-1)!;
  const [selection, setSelection] = useState<{ scope: string; key: string }>();
  const [lastCheck, setNow] = useState(Date.now);
  const now = Math.max(lastCheck, useBotToday());
  const [failure, setFailure] = useState<{ key: string; text: string }>();
  const [result, setResult] = useState<{ source: string; scope: string; key: string; groupOffset: number; reply: BotResponse }>();
  const [filter, setFilter] = useState<BotPresenceObservationFilter>();
  const [channel,setChannel] = useState<BotPresenceObservation['conversationKind']>();
  const [ascending,setAscending] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const source = JSON.stringify([conversationId, companionId, day, view]);
  const scope = JSON.stringify([source, batch]);
  const preview = selection?.scope === scope ? selection.key : '';
  const setPreview = (key: string) => setSelection(key ? {scope, key} : undefined);
  const key = JSON.stringify([scope, filter, channel, ascending, offset, after]);
  const error = failure?.key === key ? failure.text : '';
  const firstPage = () => {
    setOffsets([{offset:0}]);
    setPreview('');
  };
  const selectBatch = (id: string) => {
    setBatch(id);
    setChannel(undefined);
    setFilter(undefined);
    setGroupOffsets([0]);
    firstPage();
  };
  const closeAfterErase = useEffectEvent(() => {
    if (!embedded) { onClose?.(); return; }
    setDateReady(false);
    setHistoryRevision(n => n + 1);
    setDay(localDay());
    setView('observations');
    selectBatch('');
    setRefresh(n => n + 1);
  });
  const viewingMedia = useEffectEvent(() => !!preview);
  const revalidateMedia = useEffectEvent((page: BotPresenceObservationPage, at: number) => {
    if (!selection) return;
    const valid = selection.scope === scope && (preview.startsWith('group:')
      ? page.groups?.some(group => group.representativeIds.some(id => preview === 'group:' + group.id + ':' + id))
      : page.items.some(row => row.id === preview && row.fileState === 'available' && (row.availableUntil ?? Infinity) > at));
    if (!valid) setSelection(undefined);
  });
  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    modal.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => modal.close();
  }, [embedded]);
  useEffect(() => {
    let alive = true, reading = false, rerun = false;
    let timer: ReturnType<typeof setTimeout>, changeTimer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if (!alive) return;
      if (reading) { rerun = true; return; }
      clearTimeout(timer);
      reading = true;
      let refreshIn = 30_000;
      try {
        const params = { conversationId, companionId, day, offset, limit: pageSize };
        const show = raise.current;
        raise.current = false;
        const response = await api.request(
          view === 'observations'
            ? {
                type: 'presence.learning.observations',
                ...params,
                groupOffset,
                ...(embedded && after && !batch && {after}),
                ...(embedded && { experiences:true, ...(channel && {conversationKind:channel}), order: ascending?'asc' as const:'desc' as const }),
                ...(batch && { batchId: batch }),
                ...(filter && { filter }),
                ...(show && { show }),
              }
            : { type: 'presence.learning.transcripts', ...params },
        );
        if (!alive) return;
        if (!response.ok || !(view === 'observations' ? response.presenceObservations : response.presenceTranscripts))
          throw Error(response.error || (zh ? '观察记录读取失败。' : 'Could not load observation records.'));
        const at = Date.now();
        if (response.presenceObservations) {
          revalidateMedia(response.presenceObservations, at);
          const plan=response.presenceObservations.plan;
          if (plan) {
            for (const due of [plan.journal.nextAt,plan.desktop.nextAt,Date.parse(plan.dream.at??''),Date.parse(plan.organize.at??'')]) {
              if (due && due>at) refreshIn=Math.min(refreshIn,Math.max(3000,due-at+1000));
            }
          }
          for (const interval of response.presenceObservations.batches) {
            if (interval.stage === 'waiting-for-idle' && interval.eligibleAt && interval.eligibleAt > at)
              refreshIn = Math.min(refreshIn, interval.eligibleAt - at);
          }
        }
        setNow(at);
        setResult({ source, scope, key, groupOffset, reply: response });
        setFailure(undefined);
      } catch (reason) {
        if (alive) {
          setResult(undefined);
          setSelection(undefined);
          setFailure({ key, text: reason instanceof Error ? reason.message : String(reason) });
        }
      }
      reading = false;
      if (alive) timer = setTimeout(() => void read(), rerun ? 0 : refreshIn);
      rerun = false;
    };
    if (dateReady && view !== 'journals') void read();
    const off = api.onEvent((event) => {
      if (event.type === 'changed' && (!event.conversationId || event.conversationId === conversationId) && viewingMedia() && !changeTimer) {
        changeTimer = setTimeout(() => { changeTimer = undefined; void read(); }, 250);
      }
      if (event.type === 'data-cleared' && (event.companionId === '*' || event.companionId === companionId)) {
        alive = false;
        clearTimeout(timer);
        clearTimeout(changeTimer);
        setResult(undefined);
        setSelection(undefined);
        closeAfterErase();
      }
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(changeTimer);
      off();
    };
  }, [api, key, source, scope, conversationId, companionId, day, offset, after, groupOffset, batch, filter, channel, ascending, embedded, view, refresh, zh, dateReady]);
  useEffect(() => {
    if (records.current) records.current.scrollTop = 0;
  }, [key]);
  const reply = result?.key === key ? result.reply : undefined;
  const groupPageReady = result?.groupOffset === groupOffset;
  const list = reply?.presenceObservations,
    transcripts = reply?.presenceTranscripts,
    next = (list ?? transcripts)?.nextOffset;
  const overview = result?.scope === scope ? result.reply.presenceObservations : undefined;
  const intervals = result?.source === source ? result.reply.presenceObservations?.batches : undefined;
  const editable = useMemo(() => new Set(intervals?.filter(item => item.editable).map(item => item.id)), [intervals]);
  const fileState = (row: BotPresenceObservation) =>
    row.fileState === 'available' && row.availableUntil !== undefined && row.availableUntil <= now
      ? 'cleared' : row.fileState;
  const nextExpiry = list?.items.reduce<number | undefined>((first, item) => {
    const at = item.fileState === 'available' ? item.availableUntil : undefined;
    return at !== undefined && at > now && (first === undefined || at < first) ? at : first;
  }, undefined);
  useEffect(() => {
    if (nextExpiry === undefined || !list) return;
    const timer = setTimeout(() => {
      const at = Date.now();
      setNow(at);
      revalidateMedia(list, at);
    }, Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [list, nextExpiry]);
  const totals = overview?.totals;
  const language = zh ? 0 : 1;
  const format = useMemo(() => new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }), [zh]);
  const precise = useMemo(() => new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
  }), [zh]);
  const clock = (at: number) => format.format(at),
    exact = (at: number) => precise.format(at);
  const stamp = (from: number, to: number) => clock(from) + (from === to ? '' : ' – ' + clock(to));
  const group = preview.startsWith('group:') && groupPageReady
    ? list?.groups?.find(g => preview.startsWith('group:' + g.id + ':')) : undefined;
  const mediaItems: ObservationMediaItem[] = !preview ? [] : group
    ? group.representativeIds.map((id, i) => ({
        key: 'group:' + group.id + ':' + id, id,
        label: (zh ? '代表画面 ' : 'Representative frame ') + (i + 1), stamp: stamp(group.from, group.to),
      }))
    : (list?.items ?? []).filter(row => fileState(row) === 'available' && ['clip', 'screen', 'motion'].includes(row.kind))
        .map(row => ({ key: row.id, id: row.id, label: kinds[row.kind][language], stamp: stamp(row.from, row.to) }));
  const mediaIndex = mediaItems.findIndex(item => item.key === preview);
  const switchView = (to: View) => {
    if (to === view) return;
    setView(to);
    firstPage();
  };
  const applyFilter = (kind?: BotPresenceObservationFilter, category?:BotPresenceObservation['conversationKind']) => {
    setFilter(kind); setChannel(category); firstPage();
  };
  const activeBatch =
    overview?.batches.find((item) => item.id === batch) ??
    (!batch && (!embedded || !totals?.messages)
      ? overview?.batches.reduce<BotPresenceObservationBatch | undefined>(
          (latest, item) => (!latest || item.to > latest.to ? item : latest),
          undefined,
        )
      : undefined);
  const dateLabel = new Date(day + 'T12:00:00').toLocaleDateString(zh ? 'zh-CN' : 'en-GB', { weekday: 'short' });
  const changeDay = (value: string) => { if (value) { setDateReady(true); setDay(value); selectBatch(''); } };
  const moveDay = (step: number) => {
    const date = new Date(day + 'T12:00:00');
    date.setDate(date.getDate() + step);
    if (date.getFullYear() > 0 && date.getFullYear() <= 9999) changeDay(localDay(date));
  };
  const dateControls = <div className="obs-date">
          <input aria-label={zh ? '记录日期' : 'Recording date'} type="date" value={day} min="0001-01-01" max="9999-12-31"
            onChange={event => { if (event.target.validity.valid) changeDay(event.target.value); }} />
          <h2 ref={heading} tabIndex={-1} id={title} aria-label={(zh ? '日常经历 ' : 'Experiences ') + day}>{dateLabel}</h2>
          <button type="button" aria-label={zh ? '前一天' : 'Previous day'} onClick={() => moveDay(-1)}><BotIcon name="chevron-left" /></button>
          <button type="button" aria-label={zh ? '后一天' : 'Next day'} onClick={() => moveDay(1)}><BotIcon name="chevron-right" /></button>
        </div>;
  const contents = <div className="obs-layout">
      <aside className="obs-rail">
        {!embedded && <div className="obs-brand"><BotIcon name="journal" />
          <div><strong>{zh ? '陪伴资料工作台' : 'Companion workspace'}</strong>{companionName && <small>{companionName}</small>}</div></div>}
        <BotPresenceRecordDays key={JSON.stringify([companionId, conversationId, historyRevision])}
          {...{ api, companionId, conversationId, zh, day, refresh }} history={embedded} select={changeDay}
          onLatest={latest => {
            if (!dateReady) changeDay(latest ?? day);
          }} />
        {embedded && view==='observations' && overview?.plan && <BotExperiencePlan plan={overview.plan} now={now} zh={zh} />}
        {view === 'observations' && (!embedded || batch || !!intervals?.length) && <Intervals key={source} batches={intervals ?? []} {...{batch, zh, clock}} select={selectBatch} />}
        {view === 'journals' && <div className="obs-journal-rail" ref={setJournalRail} />}
      </aside>
      <header className="obs-heading">
        {embedded ? <>
          {dateControls}
          <ExperienceTools {...{zh,view,totals,filter,channel,batch}} apply={applyFilter} show={switchView} />
        </> : <nav className="obs-nav" aria-label={zh ? '查看内容' : 'View'}>{views.map(([name, icon, cn, en]) =>
          <button type="button" key={name} aria-pressed={view === name} onClick={() => switchView(name)}>
            <BotIcon name={icon} /><span>{zh ? cn : en}</span></button>)}</nav>}
        {!embedded && <button type="button" aria-label={view === 'transcripts' ? (zh ? '关闭转写稿' : 'Close transcripts') : (zh ? '关闭观察记录' : 'Close observation records')} onClick={onClose}>
          <BotIcon name="close" /></button>}
      </header>
      {!embedded && <div className="obs-overview">
        {dateControls}
        {totals && (
          <div className="obs-metrics" role="group" aria-label={zh ? '按素材类型筛选' : 'Filter by source'}>
            {([
              ['visual', 'image', zh ? '画面' : 'Frames', totals.screens + totals.motion, zh ? `${totals.screens} 张截图 · ${totals.motion} 张拼图` : `${totals.screens} screenshots · ${totals.motion} sheets`],
              ['clip', 'video', zh ? '录像' : 'Recordings', totals.clips, totals.processingClips ? (zh ? `${totals.processingClips} 段录像待处理` : `${totals.processingClips} awaiting processing`) : (zh ? '原始短片' : 'Source clips')],
              ['audio', 'dictation', zh ? '音轨转写' : 'Transcripts', totals.utterances, zh ? '带时间戳的语句' : 'Timestamped utterances'],
              ['message', 'quote', zh ? '私聊消息' : 'Chat messages', totals.messages, zh ? '本时段的对话' : 'Observed messages'],
            ] as const).map(([kind, icon, label, count, detail]) =>
              <button type="button" title={detail} key={kind} data-kind={kind} aria-pressed={filter === kind} onClick={() => applyFilter(filter === kind ? undefined : kind)}>
                <span className="obs-metric-label"><BotIcon name={icon} />{label}</span><strong>{count.toLocaleString(zh ? 'zh-CN' : 'en-GB')}</strong><small className="obs-metric-detail">{detail}</small>
              </button>)}
          </div>
        )}
      </div>}
      {view === 'journals' && dateReady ? <BotPresenceJournals key={source} rail={journalRail}
        {...{ api, conversationId, companionId, day, zh, onJournalChange }} openSources={id => {
          selectBatch(id && /^[0-9a-f-]{36}$/iu.test(id) ? id : ''); switchView('observations');
        }} /> : <section ref={records} className="bot-observation-list" aria-busy={!reply && !error}>
        {error ? (
          <p role="alert">{error}</p>
        ) : !reply && !overview ? (
          <p>{zh ? '正在读取…' : 'Loading…'}</p>
        ) : view === 'observations' ? (
          <>
            <div className="obs-review">
            {activeBatch && (
              <div className="bot-observation-batch" data-stage={activeBatch.stage}>
                <span className="obs-state-symbol"><BotIcon name={activeBatch.stage === 'learned' || activeBatch.stage === 'reviewed' ? 'check' : 'clock'} /></span>
                <strong>
                  {batch ? (zh ? '所选时段' : 'Selected interval') : zh ? '最近时段' : 'Latest interval'} ·{' '}
                  {clock(activeBatch.from)} – {clock(activeBatch.to)}
                </strong>
                <div>
                  {batchStates[activeBatch.stage][language]}
                  {activeBatch.eligibleAt !== undefined && (
                    <span>
                      {' '}
                      ·{' '}
                      {activeBatch.stage === 'indexing'
                        ? zh
                          ? '最早可再次写入索引于 '
                          : 'Index retry available from '
                        : zh
                          ? '最早可整理于 '
                          : 'Eligible for review from '}
                      <BotTime at={activeBatch.eligibleAt} zh={zh} now={now} seconds={activeBatch.stage === 'waiting-for-idle'} />
                    </span>
                  )}
                </div>
                {activeBatch.stage === 'learned' && <button type="button" onClick={() => switchView('journals')}>{zh ? '查看已入记忆的手记' : 'View indexed journals'}</button>}
                <ReviewInterval key={JSON.stringify([conversationId,companionId,day,activeBatch.id,activeBatch.stage === 'invalid'])}
                  {...{api, conversationId, companionId, day, zh}} batch={activeBatch} changed={() => setRefresh(n => n + 1)} />
                {activeBatch.editable === false && !['learned', 'reviewed', 'discarded', 'invalid'].includes(activeBatch.stage) &&
                  <small>{zh ? '这批资料已交给伙伴整理，成稿后可编辑手记。' : 'This batch is in review. The indexed journal can be edited.'}</small>}
              </div>
            )}
            {!!overview?.batches.length && (!embedded || !!batch) && <details
              className="bot-observation-groups"
              onToggle={(event) => {
                if (!event.currentTarget.open && preview.startsWith('group:')) setPreview('');
              }}
            >
              <summary><span><BotIcon name="assets" />{zh ? '预整理' : 'Preliminary review'}</span><BotIcon name="chevron-down" /></summary>
              {!groupPageReady ? (
                <p>{zh ? '正在读取…' : 'Loading…'}</p>
              ) : list?.groups?.length ? (
                <ul>
                  {list.groups.map((group) => (
                    <li key={group.id}>
                      <strong>
                        {clock(group.from)} – {clock(group.to)}
                      </strong>
                      <div>
                        {zh
                          ? `${group.screens} 张截图 · ${group.clips} 段录像 · ${group.messages} 条私聊 · ${group.utterances} 段原话`
                          : `${group.screens} screenshots · ${group.clips} clips · ${group.messages} messages · ${group.utterances} utterances`}
                      </div>
                      {group.duplicates > 0 && (
                        <small>
                          {zh ? `归并了 ${group.duplicates} 次重复画面` : `${group.duplicates} repeated views grouped`}
                        </small>
                      )}
                      {group.excerpts?.slice(0, 2).map((line) => (
                        <blockquote key={line.id}>
                          <small>
                            {clock(line.at)} ·{' '}
                            {line.kind === 'audio' ? (zh ? '电脑音轨' : 'System audio') : zh ? '私聊' : 'Chat'}
                          </small>
                          <p>{line.text}</p>
                        </blockquote>
                      ))}
                      <div className="bot-observation-group-actions">
                        {batch !== group.batchId && (
                          <button type="button" onClick={() => selectBatch(group.batchId)}>
                            {zh ? '查看所属批次' : 'View this batch'}
                          </button>
                        )}
                        {group.representativeIds.map((id, index) => {
                          const selected = preview === 'group:' + group.id + ':' + id;
                          return (
                            <button
                              type="button"
                              key={id}
                              aria-haspopup="dialog"
                              aria-expanded={selected}
                              onClick={() => setPreview(selected ? '' : 'group:' + group.id + ':' + id)}
                            >
                              {(zh ? '代表画面 ' : 'Representative frame ') + (index + 1)}
                            </button>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{zh ? '当前时段尚未形成预整理组。' : 'No preliminary groups for this interval yet.'}</p>
              )}
              {(groupOffset > 0 || list?.nextGroupOffset !== undefined) && (
                <div className="bot-observation-group-pages">
                  <button
                    type="button"
                    disabled={!groupOffset || !groupPageReady}
                    onClick={() => {
                      if (preview.startsWith('group:')) setPreview('');
                      setGroupOffsets((history) => history.slice(0, -1));
                    }}
                  >
                    {zh ? '上一页预整理' : 'Previous groups'}
                  </button>
                  <span>{zh ? `第 ${groupOffsets.length} 页` : `Page ${groupOffsets.length}`}</span>
                  <button
                    type="button"
                    disabled={list?.nextGroupOffset === undefined || !groupPageReady}
                    onClick={() => {
                      if (preview.startsWith('group:')) setPreview('');
                      if (list?.nextGroupOffset !== undefined)
                        setGroupOffsets((history) => [...history, list.nextGroupOffset!]);
                    }}
                  >
                    {zh ? '下一页预整理' : 'Next groups'}
                  </button>
                </div>
              )}
            </details>}
            </div>
            <div className="obs-list-heading"><h3>{zh ? '记录时间线' : 'Observation timeline'}</h3>
              {filter && <button type="button" onClick={() => applyFilter()}>{zh ? '清除筛选' : 'Clear filter'}<BotIcon name="close" /></button>}
              {embedded && !batch ? <button type="button" className="exp-order" data-order={ascending?'asc':'desc'} onClick={()=>{ setAscending(!ascending); firstPage(); }}>
                {ascending ? zh?'最早在前':'Oldest first' : zh?'最新在前':'Newest first'}<BotIcon name="arrow" /></button>
                : <small>{zh ? '最新在前' : 'Newest first'}</small>}</div>
            {!list && <p role="status">{zh ? '正在读取…' : 'Loading…'}</p>}
            {list && !list.items.length && <div className="obs-empty" role="status">
              <span><BotIcon name={filter ? 'list' : 'journal'} /></span>
              <h4>{filter ? (zh ? '没有这类素材' : 'No matching records') : embedded && !batch ? (zh ? '这一天还没有记录' : 'No experiences on this day') : (zh ? '此时段还没有可查看的观察明细。' : 'No observations to show for this interval.')}</h4>
              {filter ? <button type="button" onClick={() => applyFilter()}>{zh ? '查看全部素材' : 'Show all sources'}</button> :
                embedded && !batch ? <p>{zh ? '聊天、日程执行结果和桌面陪伴都会记录在这里。' : 'Conversations, schedule results and desktop observations appear here.'}</p> :
                <p>{zh ? '换一天查看以往记录。可在悬浮球或桌宠中开启陪伴，应用运行时会自动整理新资料。' : 'Choose another date to see earlier records. Start companion mode from the floating avatar or desktop pet. New observations are reviewed automatically while the app runs.'}</p>}
            </div>}
            {list?.items.map((row) => {
              const state = fileState(row);
              const experience = embedded && (row.kind==='journal' || row.kind==='message');
              return <article key={JSON.stringify([row.kind,row.id,row.batchId])} className="bot-observation-item obs-record" data-kind={row.kind} data-source={row.conversationKind}>
                <time className="obs-record-time" dateTime={new Date(row.from).toISOString()} title={stamp(row.from, row.to)}>
                  {clock(row.from)}
                </time>
                <div className="obs-record-body">
                  <div className="bot-observation-label">
                    {experience ? <ExperienceLabel {...{row,zh}} /> : <><BotIcon name={rowIcons[row.kind]} />
                    <strong>{kinds[row.kind][language]}</strong>
                    {row.sender && <b>{row.sender}</b>}</>}
                    {row.from !== row.to && row.startSeconds == null && <small>{zh ? '至 ' : 'to '}{clock(row.to)}</small>}
                    {row.observations !== undefined && row.observations > 1 &&
                      <small>{zh ? `观察 ${row.observations} 次` : `${row.observations} samples`}</small>}
                <div className="bot-observation-media">
                  <small>
                    {[
                      row.processing && !(row.kind === 'audio' && row.processing === 'ready') && trackStates[row.processing][language],
                      state && state !== 'available' && mediaStates[state][language],
                      row.kind === 'clip' && state === 'available' && row.availableUntil !== undefined &&
                        (zh ? '原片自动清理于 ' : 'Original clears at ') + botTime(new Date(row.availableUntil), zh, now),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  {state === 'available' && (
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={preview === row.id}
                      onClick={() => setPreview(preview === row.id ? '' : row.id)}
                    >
                      {preview === row.id
                        ? zh
                          ? '收起素材'
                          : 'Hide media'
                        : (zh ? '查看' : 'View ') + kinds[row.kind][language]}
                    </button>
                  )}
                </div>
                </div>
                {row.text && (experience ? <ExperienceText text={row.text} zh={zh} /> : <p>{row.text}</p>)}
                {row.kind==='journal' && <ExperienceNote {...{api,row,companionId,conversationId,zh}} />}
                {row.startSeconds != null && row.endSeconds != null && (
                  <TranscriptTimes
                    row={{ ...row, startSeconds: row.startSeconds, endSeconds: row.endSeconds }}
                    clock={exact}
                  />
                )}
                <BotObservationEditor key={JSON.stringify([day,row.batchId,row.id])} {...{ api, conversationId, companionId, day, row, zh }}
                  editable={editable.has(row.batchId)}
                  changed={() => { setRefresh(n => n + 1); setPreview(''); }} />
                </div>
              </article>;
            })}
          </>
        ) : (
          <>
            {!transcripts?.items.length && <div className="obs-empty" role="status">
              <span><BotIcon name="dictation" /></span>
              <h4>{zh ? '此页没有可查看的录像音轨记录。' : 'No recording transcripts on this page.'}</h4>
              <p>{zh ? '录像保存后会在本机转写，每句原话都带有片内时间。' : 'Saved recordings are transcribed locally, with timestamps for each utterance.'}</p>
            </div>}
            {transcripts?.items.map((row, index) => (
              <div key={row.id} className="obs-transcript-line">
                {transcripts.items[index - 1]?.recordingId !== row.recordingId && (
                  <h3>
                    {zh ? '录像开始于 ' : 'Recording started at '}
                    {exact(row.recordedAt)}
                  </h3>
                )}
                {row.status === 'ready' && row.text ? (
                  <>
                    <TranscriptTimes row={row} clock={exact} />
                    {row.corrected && <small>{zh ? '已校正' : 'Corrected'}</small>}
                    {row.excluded && <small>{zh ? '已排除学习' : 'Excluded from learning'}</small>}
                    <p>{row.text}</p>
                  </>
                ) : (
                  <p>
                    {row.status === 'ready'
                      ? zh
                        ? '本日没有这段录像的语句。'
                        : 'No utterance from this recording began on this date.'
                      : trackStates[row.status][language]}
                  </p>
                )}
              </div>
            ))}
          </>
        )}
      </section>}
      {view !== 'journals' && <footer>
        <button type="button" onClick={() => setRefresh((n) => n + 1)}>
          {zh ? '刷新' : 'Refresh'}
        </button>
        <button
          type="button"
          disabled={!offset}
          onClick={() => {
            setOffsets((history) => history.slice(0, -1));
            setPreview('');
          }}
        >
          {zh ? '上一页' : 'Previous'}
        </button>
        <span>{zh ? '第 ' + offsets.length + ' 页' : 'Page ' + offsets.length}</span>
        <button
          type="button"
          disabled={next === undefined}
          onClick={() => {
            if (next !== undefined) {
              setOffsets((history) => [...history, {offset:next, after:list?.nextPosition}]);
              setPreview('');
            }
          }}
        >
          {zh ? '下一页' : 'Next'}
        </button>
      </footer>}
      {mediaIndex >= 0 && <BotObservationMediaViewer key={scope} {...{api,conversationId,companionId,day,zh}}
        items={mediaItems} index={mediaIndex} select={setPreview} close={()=>setPreview('')}/>}
    </div>;
  if (embedded) return <section className="bot-presence-archive bot-observations is-embedded" data-view={view}
    aria-label={zh ? '日常经历' : 'Experiences'}>{contents}</section>;
  return createPortal(<dialog ref={dialog} className="bot-presence-archive bot-observations" data-view={view} aria-labelledby={title}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose?.(); }}>
    {contents}
  </dialog>, document.body);
}
