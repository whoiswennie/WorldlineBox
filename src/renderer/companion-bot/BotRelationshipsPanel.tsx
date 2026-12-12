import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import {
  relationshipKindNames, relationshipStanceNames, type BotRelationship, type BotRelationships,
} from '../../shared/companion-relationships';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { botTime, exactLocalTime } from './bot-date';
import './bot-relationships.css';

type Props = {
  api: WorldlineBoxBotApi;
  companion: BotCompanion;
  companions: readonly BotCompanion[];
  locale: 'zh-CN' | 'en';
};

type Operation = { undo: number; path: string } | { cursors: number[] };

export function BotRelationshipsPanel({api, companion, companions, locale}: Props) {
  const zh = locale === 'zh-CN', companionId = companion.id;
  const [page, setPage] = useState<BotRelationships>();
  const [cursors, setCursors] = useState<number[]>([]);
  const [confirm, setConfirm] = useState<number>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const requests = useRef({latest: 0});
  const history = useRef<HTMLElement>(null);
  const scrollToHistory = useRef(false);

  useLayoutEffect(() => {
    if (scrollToHistory.current) history.current?.scrollIntoView({block:'start'});
    scrollToHistory.current = false;
  }, [page]);

  // A live change supersedes any in-flight history page, including a previous template.
  const load = useCallback(async (op?: Operation) => {
    const request = ++requests.current.latest;
    const next = op && 'cursors' in op ? op.cursors : [];
    try {
      const result = await api.request(op && 'undo' in op
        ? { type: 'companion.relationships.undo', companionId, path: op.path, record: op.undo }
        : { type: 'companion.relationships.list', companionId, before: next.at(-1) });
      if (requests.current.latest !== request) return;
      if (!result.ok || !result.relationships)
        throw Error(result.error || (zh ? '未能更新社会关系。' : 'Unable to update relationships.'));
      scrollToHistory.current = !!op && 'cursors' in op;
      setPage(result.relationships);
      setCursors(next);
      setError('');
    } catch (e) {
      if (requests.current.latest !== request) return;
      setPage(undefined);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (requests.current.latest === request) {
        setConfirm(undefined);
        setBusy(false);
      }
    }
  }, [api, companionId, zh]);

  useEffect(() => {
    const active = requests.current;
    const initial = active.latest;
    queueMicrotask(() => { if (active.latest === initial) void load(); });
    const off = api.onEvent(event => {
      if (event.type !== 'growth-changed' && event.type !== 'data-cleared') return;
      if (event.companionId === companionId || event.companionId === '*' || (event.type === 'data-cleared' && event.deleted))
        void load();
    });
    return () => { ++active.latest; off(); };
  }, [api, companionId, load]);

  function run(op?: Operation) {
    setBusy(true);
    void load(op);
  }

  const people = new Map(companions.map(person => [person.id, person]));
  const display = (row: BotRelationship) => {
    if (row.targetId !== 'user') return people.get(row.targetId)?.name ?? row.targetName;
    const name = page?.userName || row.targetName;
    return !name || /^(我|用户|me|you)$/iu.test(name) ? zh ? '你' : 'You' : zh ? name + '（你）' : name + ' (you)';
  };
  const kind = relationshipKindNames[locale], stance = relationshipStanceNames[locale];
  function undo(row: BotRelationship) {
    if (!page || !row.head || row.undone) return;
    return confirm === row.id ? (
      <div className="bot-relationship-confirm">
        <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" disabled={busy} onClick={() => run({undo: row.id, path: page.path})}>
          {zh ? '确认撤销' : 'Confirm undo'}
        </button>
      </div>
    ) : (
      <button type="button" className="bot-relationship-undo" disabled={busy} onClick={() => setConfirm(row.id)}
        aria-label={zh ? '撤销与' + display(row) + '的上次变化' : 'Undo last change with ' + display(row)}>
        {zh ? '撤销' : 'Undo'}
      </button>
    );
  }

  const title = zh ? '社会关系' : 'Relationships';
  return (
    <section className="bot-relationships" aria-label={title} aria-busy={busy}>
      <header className="bot-sheet-heading">
        <h3>{title}</h3>
        {page && <small>{zh ? '当前模板' : 'Current template'} · {page.templateName}</small>}
      </header>
      {error && <p className="bot-error" role="alert">
        {error} <button type="button" disabled={busy} onClick={() => run()}>{zh ? '重试' : 'Retry'}</button>
      </p>}
      {!page && busy && <p role="status">{zh ? '正在读取关系…' : 'Loading relationships…'}</p>}
      {page && <>
        <div className="bot-relationship-group">
          <BotIcon name="folder" />
          <div>
            <h4>{zh ? '你设置的分组' : 'Your contact group'}</h4>
            <p>{zh ? '可在通讯录中调整，伙伴能看到自己的分组。' : 'You can change this in the Directory. Each companion can see their own group.'}</p>
          </div>
          <strong>{page.group?.name ?? (zh ? '未分组' : 'Ungrouped')}</strong>
        </div>
        <section className="bot-relationship-current">
          <h4>{zh ? companion.name + '眼中的关系' : companion.name + '’s perspective'}</h4>
          {page.current.length ? <>
            <p>{zh ? '每位伙伴都有自己的看法，双方的感受可能不同。'
              : 'Each companion forms their own view of a relationship. The other person may feel differently.'}</p>
            <ul>
              {page.current.map(row => (
                <li key={row.targetId}>
                  {row.targetId === 'user'
                    ? <span className="bot-avatar" aria-hidden="true"><BotIcon name="profile" /></span>
                    : <BotAvatar companion={people.get(row.targetId)} name={display(row)} />}
                  <div className="bot-relationship-person">
                    <strong>{display(row)}</strong>
                    <span>{kind[row.kind]}</span>
                    <span>{stance[row.stance]}</span>
                  </div>
                  {row.initial ? <small>{zh ? '初始设定' : 'Initial setting'}</small> : undo(row)}
                </li>
              ))}
            </ul>
          </> : <p>{page.history.length
            ? zh ? '当前没有生效的关系，之前的变化可在下方查看。' : 'No active relationships. See earlier changes below.'
            : zh ? '还没有记录关系变化。相处中形成的看法会显示在这里，与通讯录分组分开保存。'
              : 'No changes yet. Companions develop their own views through interaction, independently of your groups.'}</p>}
        </section>
        {(page.history.length > 0 || cursors.length > 0) && <section className="bot-relationship-history" ref={history}>
          <h4>{zh ? '变化记录' : 'Changes'}</h4>
          <ol>
            {page.history.map(row => (
              <li key={row.id}>
                <div>
                  <strong>{display(row)}</strong>
                  {row.act === 'release' ? (zh ? '放下「' + kind[row.kind] + '」关系' : 'Let go of the ' + kind[row.kind] + ' label')
                    : kind[row.kind] + ' · ' + stance[row.stance]}
                  <small>
                    <time dateTime={row.time} title={exactLocalTime(new Date(row.time))}>{botTime(new Date(row.time), zh)}</time>
                    {row.roomTitle && ' · ' + row.roomTitle}
                  </small>
                </div>
                {row.undone ? <small>{zh ? '已撤销' : 'Undone'}</small> : row.act === 'release' && undo(row)}
              </li>
            ))}
          </ol>
          {(cursors.length > 0 || page.before !== undefined) &&
            <nav aria-label={zh ? '变化记录翻页' : 'Change history pages'}>
              <button type="button" disabled={busy || !cursors.length} onClick={() => run({cursors: cursors.slice(0,-1)})}>{zh ? '上一页' : 'Previous'}</button>
              <span>{zh ? '第 ' + (cursors.length+1) + ' 页' : 'Page ' + (cursors.length+1)}</span>
              <button type="button" disabled={busy || page.before === undefined}
                onClick={() => page.before !== undefined && run({cursors: [...cursors, page.before]})}>{zh ? '下一页' : 'Next'}</button>
            </nav>}
        </section>}
      </>}
    </section>
  );
}
