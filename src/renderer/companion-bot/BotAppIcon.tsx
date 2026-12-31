import type { BotAppId } from '../../shared/companion-apps';
import { BotIcon } from './BotIcon';

export function BotAppIcon({ app }: { app: BotAppId | 'desktop' | 'history' }) {
  return <span aria-hidden="true" className="bot-os-icon" data-icon={app}>
    {app === 'video' ? <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round">
      <path d="m9 4 4 4m10-4-4 4m-9 18v1.5m12-1.5v1.5"/>
      <rect x="3" y="8.5" width="26" height="17" rx="5"/>
      <path d="M11 15v4m10-4v4"/>
    </svg> : app === 'music' ? <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round">
      <path d="M23 6.5C30 11 30 23 21 27s-20-4-17-14q1-4 6-7M22.5 3.4c-6-3-9 2-7 7l2 6c2.2 7-7 8-7 2 0-7 12-9 12-1 0 3-1 4-2 5"/>
    </svg> : app === 'browser' ? <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="16" cy="16" r="13"/><circle cx="16" cy="16" r="10.5" strokeDasharray="1 2" opacity=".62"/>
      <path d="m24 7-6 11-10 7 6-11z" fill="white"/><path d="m24 7-6 11-4-4z" stroke="#ff766d" fill="#ff766d"/>
    </svg> : app === 'asset-manager' ? <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
      <rect x="4" y="8" width="24" height="19" rx="4"/><path d="M9 4h14M5 23l6-6 4 4 6-6 7 8"/>
      <circle cx="12" cy="13" r="1" fill="currentColor"/>
    </svg> : <BotIcon name={app === 'desktop' ? 'apps' : app} />}
  </span>;
}
