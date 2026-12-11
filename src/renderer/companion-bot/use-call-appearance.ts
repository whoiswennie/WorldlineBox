import { useEffect, useRef, useState } from 'react';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import { readBotCallPreferences, saveBotCallPreferences, type BotCallPreferences } from './call-preferences';

export function useCallAppearance(companionId: string, api?: WorldlineBoxBotApi, active = true) {
  const [preferences, setPreferences] = useState(() => readBotCallPreferences(companionId));
  const bridge = builtinBotCompanion(companionId) ? undefined : api;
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
    const legacy = readBotCallPreferences(companionId);
    const result = await bridge?.request({ type:'companion.appearance', companionId, patch }).catch(() => ({ ok:false }));
    if (result && !result.ok) return false;
    const cached = saveBotCallPreferences(companionId, patch);
    if (token === revision.current) setPreferences(current => ({ ...legacy, ...current, ...patch }));
    return !!result?.ok || cached;
  }
  return { preferences, update };
}
