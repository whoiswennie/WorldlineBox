import { botTime, exactLocalTime, localDay, nearbyDay } from './bot-date';
import { useBotToday } from './use-bot-today';

type Props = {
  at: number | string | undefined;
  zh: boolean;
  now?: number;
  dayOnly?: boolean;
  seconds?: boolean;
  missing?: string;
};

export function BotTime({ at, zh, now, dayOnly, seconds, missing = '—' }: Props) {
  const today = useBotToday();
  if (at === undefined || at === '') return missing;
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return missing;
  return <time dateTime={date.toISOString()} title={exactLocalTime(date)}>
    {dayOnly ? nearbyDay(date, zh, now ?? today) ?? localDay(date) : botTime(date, zh, now ?? today, seconds)}
  </time>;
}
