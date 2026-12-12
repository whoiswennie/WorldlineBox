import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { BotPresenceLearningDay, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';
import { localDay } from './bot-date';
import { useBotToday } from './use-bot-today';

type Props = {
  api: WorldlineBoxBotApi; companionId: string; conversationId: string; zh: boolean;
  day: string; refresh: number; history: boolean; select(day: string): void; onLatest(day?: string): void;
};

function useMonth(month: string, zh: boolean) {
  return useMemo(() => {
    // Local noon keeps day arithmetic away from clock changes at midnight.
    const date = new Date(month + '-01T12:00:00');
    const title = date.toLocaleDateString(zh ? 'zh-CN' : 'en-GB', { year: 'numeric', month: 'long' });
    const offset = (date.getDay() + 6) % 7;
    date.setMonth(date.getMonth() + 1, 0);
    const count = Math.ceil((offset + date.getDate()) / 7) * 7;
    date.setDate(1 - offset);
    const dates = Array.from({ length: count }, () => {
      const id = localDay(date);
      date.setDate(date.getDate() + 1);
      return id;
    });
    return { title, dates };
  }, [month, zh]);
}

function Calendar({ day, month, setMonth, zh, select, days, dates, title }: Pick<Props, 'day' | 'zh' | 'select'> & {
  month: string; setMonth(value: string): void; days: ReadonlySet<string>; dates: string[]; title: string;
}) {
  const today = localDay(new Date(useBotToday()));
  const move = (step: number) => {
    const date = new Date(month + '-01T12:00:00');
    date.setMonth(date.getMonth() + step);
    setMonth(localDay(date).slice(0, 7));
  };
  return <div className="obs-calendar">
    <div className="obs-month">
      <strong aria-live="polite">{title}</strong>
      <button type="button" onClick={() => select(today)}>{zh ? '今天' : 'Today'}</button>
      <button type="button" disabled={month === '0001-01'} aria-label={zh ? '上个月' : 'Previous month'} onClick={() => move(-1)}><BotIcon name="chevron-left" /></button>
      <button type="button" disabled={month === '9999-12'} aria-label={zh ? '下个月' : 'Next month'} onClick={() => move(1)}><BotIcon name="chevron-right" /></button>
    </div>
    <div className="obs-month-days" role="group" aria-label={title}>
      {(zh ? [...'一二三四五六日'] : ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']).map(name => <span key={name}>{name}</span>)}
      {dates.map(date => {
        const recent = days.has(date);
        const label = date + (recent ? (zh ? ' · 有记录' : ' · Recorded') : '');
        return <button type="button" key={date} title={label} aria-label={label} aria-pressed={date === day}
          aria-current={date === today ? 'date' : undefined} data-outside={!date.startsWith(month)} data-recorded={recent}
          disabled={date.startsWith('0000-') || date.length !== 10}
          onClick={() => select(date)}>{Number(date.slice(-2))}</button>;
      })}
    </div>
  </div>;
}

function daySummary(current: BotPresenceLearningDay, zh: boolean) {
  const scheduled = current.scheduleEvents ?? 0;
  const chat = Math.max(0, (current.messages ?? 0) - scheduled);
  const journals = current.journals ?? 0;
  const summary: string[] = [];
  if (chat) summary.push(zh ? `${chat} 条消息` : `${chat} ${chat === 1 ? 'message' : 'messages'}`);
  if (scheduled) summary.push(zh ? `${scheduled} 次日程` : `${scheduled} scheduled ${scheduled === 1 ? 'run' : 'runs'}`);
  if (journals) summary.push(zh ? `${journals} 篇日记` : `${journals} journal ${journals === 1 ? 'entry' : 'entries'}`);
  if (current.organized) summary.push(zh ? `已出稿 ${current.organized} 批` : `${current.organized} drafted`);
  if (current.pending) summary.push(zh ? `未出稿 ${current.pending} 批` : `${current.pending} undrafted`);
  if (current.indexing) summary.push(zh ? `${current.indexing} 篇待索引` : `${current.indexing} awaiting indexing`);
  if (current.reviewedWithoutDiary) summary.push(zh ? `${current.reviewedWithoutDiary} 批无需写手记` : `${current.reviewedWithoutDiary} needed no journal entry`);
  if (current.skipped) summary.push(zh ? `${current.skipped} 批已跳过` : `${current.skipped} skipped`);
  if (current.dayOrganized) summary.push(zh ? '当日回顾已完成' : 'Daily review complete');
  return summary.join(' · ');
}

export function BotPresenceRecordDays({ api, companionId, conversationId, zh, day, refresh, history, select, onLatest }: Props) {
  const label = useId();
  const scope = JSON.stringify([companionId, conversationId]);
  const [position, setPosition] = useState<{ scope: string; day: string; month: string }>();
  const month = position?.scope === scope && position.day === day ? position.month : day.slice(0, 7);
  const setMonth = (value: string) => setPosition({ scope, day, month: value });
  const { title, dates } = useMonth(month, zh);
  const fromDay = dates.find(value => !value.startsWith('0000-')) ?? day;
  const toDay = dates.findLast(value => value.length === 10) ?? day;
  const [catalog, setCatalog] = useState<{ scope: string; days: BotPresenceLearningDay[] }>();
  const [error, setError] = useState('');
  const initialized = useRef<string | undefined>(undefined);
  const loaded = useEffectEvent((items: BotPresenceLearningDay[]) => {
    setCatalog(previous => {
      // Preserve the selected day's summary when just browsing the calendar.
      const selected = previous?.scope === scope && (day < fromDay || day > toDay)
        ? previous.days.find(row => row.day === day) : undefined;
      const days = items.filter((row, index) => index < 7 || row.day === day || (row.day >= fromDay && row.day <= toDay));
      if (selected && !days.some(row => row.day === day)) days.push(selected);
      return { scope, days };
    });
    setError('');
    if (initialized.current !== scope) {
      initialized.current = scope;
      onLatest(items[0]?.day);
    }
  });
  const onFailure = useEffectEvent(() => {
    setCatalog(undefined);
    if (initialized.current !== scope) onLatest();
  });
  const previous = useRef<{ scope: string; month: string } | undefined>(undefined);
  useEffect(() => {
    if (!history) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const result = await api.request({ type: 'presence.learning.days', companionId, conversationId,
          experiences: true, recent: true, fromDay, toDay });
        if (!result.ok) throw Error(result.error);
        if (active) loaded(result.presenceDays ?? []);
      } catch (reason) {
        if (active) {
          onFailure();
          setError(reason instanceof Error && reason.message ? reason.message : zh ? '无法读取记录日期' : 'Could not load recorded days');
        }
      }
      if (active) timer = setTimeout(() => void read(), 30_000);
    };
    // Coalesce fast month navigation. It must never load the other days' bodies.
    const moving = previous.current?.scope === scope && previous.current.month !== month;
    previous.current = { scope, month };
    if (moving) timer = setTimeout(() => void read(), 150);
    else void read();
    return () => { active = false; clearTimeout(timer); };
  }, [api, companionId, conversationId, refresh, zh, history, scope, month, fromDay, toDay]);

  const days = history && catalog?.scope === scope ? catalog.days : [];
  const current = days.find(item => item.day === day);
  const summary = current && daySummary(current, zh);
  const recent = days.slice(0, 7);
  const selected = current && !recent.includes(current) ? [current, ...recent] : recent;
  const choose = (value: string) => { setPosition(undefined); select(value); };
  return <>
    <Calendar {...{ day, month, setMonth, dates, title, zh }} select={choose} days={new Set(days.map(item => item.day))} />
    {error && <small className="obs-recent-error" role="alert">{error}</small>}
    {!!selected.length && <div className="obs-recent-days">
      <label htmlFor={label}>{zh ? '最近记录日' : 'Recent recorded days'}</label>
      <select id={label} value={current?.day ?? ''} onChange={event => choose(event.target.value)}>
        {!current && <option value="">{zh ? '选择有记录的日期' : 'Choose a recorded day'}</option>}
        {selected.map(item => <option key={item.day} value={item.day}>{item.day}</option>)}
      </select>
      {summary && <small>{summary}</small>}
    </div>}
  </>;
}
