import type { BotExperiencePlan as Plan, BotMaintenanceOpportunity } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';
import { BotTime } from './BotTime';
import { VCP_DREAM_SCHEDULE as schedule } from '../../shared/companion-bot-maintenance';

export function BotExperiencePlan({ plan, now, zh }: { plan: Plan; now: number; zh: boolean }) {
  const { journal, desktop, dream, organize } = plan;
  const review =
    desktop.review &&
    (!plan.review ||
      desktop.review.state === 'running' ||
      (plan.review.state !== 'running' && desktop.review.at < plan.review.at))
      ? desktop.review
      : plan.review;
  const t = (cn: string, en: string) => (zh ? cn : en);
  const due = (at: number | undefined) =>
    at && at > now ? (
      <>
        <BotTime at={at} now={now} zh={zh} />
        {t(' 起', ' or later')}
      </>
    ) : (
      t('等待空闲', 'When idle')
    );
  const maintenance = (job: BotMaintenanceOpportunity, kind: 'dream' | 'organize') => {
    const at = job.at ? Date.parse(job.at) : undefined;
    switch (job.state) {
      case 'disabled':
        return t('已关闭', 'Off');
      case 'empty':
        return kind === 'dream' ? t('等待新日记', 'Awaiting entries') : t('暂无到期日记', 'Nothing due');
      case 'blocked':
        return t('需要检查', 'Needs review');
      case 'running':
        return t('进行中', 'In progress');
      case 'retry':
        return at && at > now ? (
          <>
            <BotTime at={at} now={now} zh={zh} />
            {t(' 重试', ' retry')}
          </>
        ) : (
          t('等待重试', 'Retry pending')
        );
      case 'queued':
        return at && at > now ? due(at) : t('已排队', 'Queued');
      case 'scheduled':
        return due(at);
    }
  };
  const journalTime = () => {
    if (journal.status === 'writing') return t('正在确认入库', 'Checking index');
    if (journal.status === 'running') return t('正在写手记', 'Writing');
    if (journal.status === 'failed') return t('需要检查', 'Needs review');
    if (journal.status === 'indexed') return t('已入库', 'Indexed');
    if (journal.status === 'skipped') return t('上批已跳过', 'Last batch skipped');
    if (journal.status === 'idle') return t('等待新经历', 'Awaiting activity');
    if (journal.reason === 'disabled') return t('已暂停', 'Paused');
    if (journal.reason === 'model') return t('等待模型', 'Waiting for model');
    return due(journal.nextAt);
  };
  const reason = () => {
    switch (journal.reason) {
      case 'model':
        return t('模型暂不可用，配置就绪后会再检查。', 'Waiting for the model configuration.');
      case 'disabled':
        return t('伙伴或闲时整理已关闭。', 'Companion or idle work is disabled.');
      case 'interrupted':
        return t('上次整理中断，进度已保留。', 'Interrupted work will resume.');
      case 'memory':
        return t('正在等待记忆服务确认。', 'Awaiting a memory receipt.');
      case 'invalid':
        return t('上次未得到有效正文，将重试。', 'No valid draft yet. Will retry.');
      case 'busy':
        return t('有其他任务，空闲后继续。', 'Waiting for other work to finish.');
      case 'error':
        return t('上次写入未完成，将重试。', 'Last attempt incomplete. Will retry.');
      case 'legacy':
        return t('早期任务缺少可核对的来源。', 'Older work lacks verifiable sources.');
    }
  };
  const count = journal.batches + desktop.pending;
  const waits = {
    silence: t('等上次交流结束满 30 分钟，再检查这批经历。', 'Checking 30 minutes after the last exchange.'),
    spacing: t(
      '本会话今天已写过手记，两批新经历通常间隔 6 小时。',
      'A note was saved today. New batches in this chat normally wait six hours.',
    ),
    midnight: t(
      '本会话今天已写过手记，过零点就可以检查新经历。',
      'This chat already has a note today. New activity can be checked at midnight.',
    ),
    backlog: t('已有到期的经历，空闲时按批处理。', 'Overdue activity will be processed in batches when idle.'),
  };
  const reviewTime =
    review &&
    (journal.reason === 'disabled' || review.state === 'paused'
      ? t('已暂停', 'Paused')
      : review.state === 'running'
        ? t('正在回顾', 'Reviewing')
        : review.state === 'retry'
          ? t('等待重试', 'Retry pending')
          : due(review.at));
  const description = reason();
  return (
    <section className="exp-plan" aria-label={t('整理进度', 'Background progress')}>
      <div className="exp-plan-heading">
        <BotIcon name="clock" />
        <strong>{t('整理进度', 'Background progress')}</strong>
        {count > 0 && <span>{t(`待处理 ${count} 批`, `${count} batches pending`)}</span>}
      </div>
      <dl>
        <div>
          <dt>{t('日常手记', 'Chat notes')}</dt>
          <dd>{journalTime()}</dd>
        </div>
        {desktop.pending > 0 && (
          <div>
            <dt>{t('陪伴手记', 'Desktop')}</dt>
            <dd>
              {desktop.indexing
                ? t('正在确认入库', 'Checking index')
                : desktop.running
                  ? t('正在整理', 'Processing')
                  : due(desktop.nextAt)}
            </dd>
          </div>
        )}
        {review && (
          <div>
            <dt>{t('一日回顾', 'Daily review')}</dt>
            <dd>{reviewTime}</dd>
          </div>
        )}
        <div>
          <dt>{t('做梦', 'Dream')}</dt>
          <dd>{maintenance(dream, 'dream')}</dd>
        </div>
        <div>
          <dt>{t('整理旧日记', 'Organize')}</dt>
          <dd>{maintenance(organize, 'organize')}</dd>
        </div>
      </dl>
      {journal.waitingFor && <p>{waits[journal.waitingFor]}</p>}
      {review && (
        <p>
          {t('回顾范围为 ', 'Reviewing ')}
          <BotTime at={review.day + 'T12:00:00'} now={now} zh={zh} dayOnly />
          {t('同一会话内的记录。', ' within the same conversation.')}
        </p>
      )}
      {organize.state === 'scheduled' && organize.settlingDays !== undefined && (
        <p className="exp-settling">
          {t(
            `日记入库满 ${organize.settlingDays} 天后才检查重复内容。写日记和做梦不用等。`,
            `Duplicate checks start after ${organize.settlingDays} days. Writing and dreams can happen sooner.`,
          )}
        </p>
      )}
      {description && <small>{description}</small>}
      {journal.retries > 0 && <small>{t(`${journal.retries} 批等待重试`, `${journal.retries} awaiting retry`)}</small>}
      {desktop.invalid > 0 && (
        <small>{t(`${desktop.invalid} 个陪伴时段需重新审阅`, `${desktop.invalid} intervals need review`)}</small>
      )}
      {journal.failed > 0 && (
        <small>{t(`${journal.failed} 批旧任务未能恢复`, `${journal.failed} older batches could not resume`)}</small>
      )}
      <details>
        <summary>{t('时间和结果怎么看', 'Timing and results')}</summary>
        <p>
          {t(
            '“起”表示所有会话中最早可以检查的时间。聊天会让后台任务顺延，重启后会接着处理。',
            'Times are the earliest checks across chats. Foreground work takes priority. Pending tasks resume after restart.',
          )}
        </p>
        {journal.nextDay && (
          <p>
            {t('下一批经历来自 ', 'Next activity from ')}
            <BotTime at={journal.nextDay + 'T12:00:00'} now={now} zh={zh} dayOnly />
            {t('。', '.')}
          </p>
        )}
        <p>
          {t(
            '伙伴可以随时主动写日记。聊天、日程和桌面陪伴也会产生手记。已记下的内容不重复写。',
            'Companions can write directly. Chat, schedules and desktop activity can also become notes. Recorded turns are skipped.',
          )}
        </p>
        <p>
          {t(
            '跨日后，同一会话的多篇记录有新联系时才写一日回顾。在「日记」阅读原文。',
            'After midnight, multiple entries in the same chat can lead to a daily review if they reveal a new connection. Read it in Journal.',
          )}
        </p>
        {dream.lastSuccessAt && (
          <p>
            {t('上次入梦完成于 ', 'Last dream completed ')}
            <BotTime at={dream.lastSuccessAt} now={now} zh={zh} />
            {t(
              `。自动梦境至少间隔 ${schedule.frequencyHours} 小时。`,
              `. Automatic dreams are at least ${schedule.frequencyHours} hours apart.`,
            )}
          </p>
        )}
        <p>
          {t(
            `有新日记或修改才会安排梦境。凌晨 1 点到 6 点每 ${schedule.checkMinutes} 分钟检查，每次有 ${schedule.probability * 100}% 的入梦机会。白天也可以在空闲时做梦。`,
            `New or updated entries enable dreams. From 01:00 to 06:00 there is a ${schedule.probability * 100}% chance every ${schedule.checkMinutes} minutes. Idle dreams can also happen during the day.`,
          )}
        </p>
        <p>
          {t(
            '在「整理与梦境」查看梦境叙事和旧日记的整理报告。整理可提出合并、补充或归档建议。',
            'Open Organize & dreams for dream narratives, reports and proposed merges, updates or archives.',
          )}
        </p>
        {organize.settlingDays !== undefined && (
          <p>
            {t(
              '同一小时到期的旧日记合在一起检查，时间向后取整到整点。',
              'Old entries due in the same hour are checked together. Times round up to the hour.',
            )}
          </p>
        )}
        {journal.lastAt && (
          <p>
            {t('最近更新 ', 'Last update ')}
            <BotTime at={journal.lastAt} now={now} zh={zh} />
          </p>
        )}
      </details>
    </section>
  );
}
