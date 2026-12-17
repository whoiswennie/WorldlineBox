import { useEffect, useRef, useState } from 'react';
import type { BrowserPageContext } from '../../shared/browser-page-context';
import type { BotAppId } from '../../shared/companion-apps';
import type { BotRequest, BotResponse, BotSnapshot } from '../../shared/companion-bot';

const emptyApps: BotAppId[] = [];

export function useBotChatApps(conversationId: string, runtime: BotSnapshot['chatRuntime'],
  request: (input: BotRequest) => Promise<BotResponse>, refresh: () => Promise<unknown>, locale: 'zh-CN' | 'en') {
  const [loginRoom, setLoginRoom] = useState<string>();
  const videoCheck = useRef(0);
  useEffect(() => () => { videoCheck.current++; }, [conversationId]);
  const [attachingBrowser, setAttachingBrowser] = useState(false);
  const browserAttachmentPending = useRef(false);
  const topicId = runtime?.topic?.id;
  const update = async (input: Extract<BotRequest, { type: 'app.connect' | 'app.browser' | 'app.browser.clear' | 'app.detach' }>) => {
    const videoAction = 'appId' in input && input.appId === 'video';
    const check = videoAction ? ++videoCheck.current : undefined;
    if (videoAction) setLoginRoom(undefined);
    const result = await request(input);
    if (!result.ok) throw Error(result.error ?? (locale === 'zh-CN' ? '应用操作失败。' : 'Could not update the app.'));
    // Only an explicit enable with a confirmed guest account may offer sign-in.
    if (input.type === 'app.connect' && check === videoCheck.current && result.app?.id === 'video' && result.app.login === 'guest') {
      setLoginRoom(conversationId);
    }
    await refresh();
  };
  return {
    apps: runtime?.apps ?? emptyApps,
    browserContext: runtime?.browserContext,
    attachingBrowser,
    browserAttachmentPending,
    onBrowserActivityChange(active: boolean) {
      browserAttachmentPending.current = active;
      setAttachingBrowser(active);
    },
    loginPrompt: loginRoom === conversationId,
    dismissLogin: () => setLoginRoom(undefined),
    connect: (appId: BotAppId) => update({ type: 'app.connect', conversationId, topicId, appId }),
    clearBrowserContext: () => update({ type: 'app.browser.clear', conversationId, topicId }),
    attachBrowser: (context: BrowserPageContext) => update({ type: 'app.browser', conversationId, topicId, referenceId: context.referenceId }),
    detach: (appId: BotAppId) => update({ type: 'app.detach', conversationId, topicId, appId }),
  };
}
