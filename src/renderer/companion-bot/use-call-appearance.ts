import { useEffect, useRef, useState } from 'react';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import { readBotCallPreferences, saveBotCallPreferences, type BotCallPreferences } from './call-preferences';

export function useCallAppearance(companionId: string, api?: WorldlineBoxBotApi, active = true) {
  const [preferences, setPreferences] = useState(() => readBotCallPreferences(companionId));
  const bridge = api;
  const revision = useRef(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    async function refresh() {
      const token = ++revision.current, legacy = readBotCallPreferences(companionId);
      const result = await bridge?.request({ type:'companion.appearance', companionId }).catch(() => undefined);
      if (live && token === revision.current) setPreferences({ ...legacy, ...result?.appearance });
    }
    void refresh();
    const off = bridge?.onEvent?.(event => { if (event.type === 'appearance-changed' && event.companionId === companionId) void refresh(); });
    return () => { live = false; off?.(); };
  }, [active, bridge, companionId]);
  async function update(patch: Partial<BotCallPreferences>) {
    const token = ++revision.current;
    // Controlled inputs need their new value during this event. A later
    // update or a broadcast from the shared store supersedes this response.
    setPreferences(current => ({ ...current, ...patch }));
    const result = await bridge?.request({ type:'companion.appearance', companionId, patch }).catch(() => ({ ok:false }));
    const cached = (!result || result.ok) && saveBotCallPreferences(companionId, patch);
    const saved = !!result?.ok || cached;
    if (!saved && token === revision.current) setPreferences(preferences);
    return saved;
  }
  return { preferences, update };
}
