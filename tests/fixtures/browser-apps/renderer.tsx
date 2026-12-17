import { useEffect, useState } from 'react';
import { BrowserTabStrip } from '../../../src/renderer/browser/BrowserTabStrip';
import { browserZh } from '../../../src/renderer/browser/messages';
import '../../../src/renderer/browser/browser.css';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../../src/renderer/i18n';
import { BotWorkspace } from '../../../src/renderer/companion-bot/BotWorkspace';
import { botUiSharedLauncher } from '../bot-ui-shared-launcher';
import type { WorldlineBoxBotApi } from '../../../src/shared/companion-bot';
import type { BrowserState, WorldlineBoxBrowserApi } from '../../../src/shared/browser';
import '../../../src/renderer/styles.css';
import '../../../src/renderer/ui/tokens.css';
import '../../../src/renderer/ui/ui.css';

const bridge = Reflect.get(window, 'browserAppsFixture') as { browser: WorldlineBoxBrowserApi; bot: WorldlineBoxBotApi };
function Fixture() {
  const [state, setState] = useState<BrowserState>();
  useEffect(() => bridge.browser.onChanged(setState), []);
  return <div style={{ display: 'grid', gridTemplateRows: '40px minmax(0, 1fr)', height: '100%' }}>
    <BrowserTabStrip tabs={state?.tabs ?? []} activeId={state?.activeTabId} activities={state?.companions?.activities}
      focuses={state?.companions?.focuses} showCompanionAvatars={state?.preferences.showCompanionAvatars}
      b={key => String(browserZh[key as keyof typeof browserZh] ?? key)} run={input => bridge.browser.request(input)} />
    <BotWorkspace api={bridge.bot} browserApi={bridge.browser} launcherApi={botUiSharedLauncher()} onOpenSettings={() => undefined} />
  </div>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider initialPreference="zh-CN"><Fixture /></LocaleProvider>);
