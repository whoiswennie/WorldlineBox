import { useEffect, useEffectEvent, useId, useState } from 'react';
import type { BotPresenceLearningDay, WorldlineBoxBotApi } from '../../shared/companion-bot';

type Props = {
  api: WorldlineBoxBotApi; companionId: string; conversationId: string; zh: boolean;
  day: string; refresh: number; select(day: string): void; onLatest(day: string): void;
};

export function BotPresenceRecordDays({ api, companionId, conversationId, zh, day, refresh, select, onLatest }: Props) {
  const label = useId();
  const [days, setDays] = useState<BotPresenceLearningDay[]>();
  const [error, setError] = useState('');
  const loaded = useEffectEvent((items: BotPresenceLearningDay[]) => {
    setDays(items);
    setError('');
    if (items[0]) onLatest(items[0].day);
  });
  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const result = await api.request({ type: 'presence.learning.days', companionId, conversationId });
        if (!result.ok) throw Error(result.error);
        if (active) loaded(result.presenceDays ?? []);
      } catch (reason) {
        if (active) {
          setDays(undefined);
          setError(reason instanceof Error && reason.message ? reason.message : zh ? '无法读取记录日期' : 'Could not load recorded days');
        }
      }
      if (active) timer = setTimeout(() => void read(), 30_000);
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [api, companionId, conversationId, refresh, zh]);
  const current = days?.find(item => item.day === day);
  if (error) return <small className="obs-recent-error" role="alert">{error}</small>;
  if (!days?.length) return null;
  return <div className="obs-recent-days">
    <label htmlFor={label}>{zh ? '最近记录日' : 'Recent recorded days'}</label>
    <select id={label} value={current?.day ?? ''} onChange={event => select(event.target.value)}>
      {!current && <option value="">{zh ? '选择有记录的日期' : 'Choose a recorded day'}</option>}
      {days.map(item => <option key={item.day} value={item.day}>{item.day}</option>)}
    </select>
    {current && <small>
      {zh ? `已出稿 ${current.organized} 批，未出稿 ${current.pending} 批` : `${current.organized} drafted, ${current.pending} undrafted`}
      {current.indexing > 0 && (zh ? ` · ${current.indexing} 篇待索引` : ` · ${current.indexing} awaiting indexing`)}
      {!!current.reviewedWithoutDiary && (zh ? ` · ${current.reviewedWithoutDiary} 批无需写手记` : ` · ${current.reviewedWithoutDiary} needed no journal entry`)}
      {current.skipped > 0 && (zh ? ` · ${current.skipped} 批已跳过` : ` · ${current.skipped} skipped`)}
      {current.dayOrganized && (zh ? ' · 当日回顾已完成' : ' · Daily review complete')}
    </small>}
  </div>;
}
