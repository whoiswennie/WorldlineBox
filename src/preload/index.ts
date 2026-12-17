import { contextBridge, ipcRenderer } from 'electron';
import { STARTUP_RENDERER_STATE_CHANNEL, type StartupRendererState } from '../shared/startup-lifecycle';

import { appUpdate } from './bridge/app-update';
import { dshLauncher } from './bridge/dsh-launcher';
import { browser } from './bridge/browser';
import { captureTools } from './bridge/capture-tools';
import { CAPTURE_TOOLS_ARGUMENT } from '../shared/capture-tools';
import { network } from './bridge/application-network';
import { llm } from './bridge/llm';
import { music } from './bridge/music';
import { companionBot } from './bridge/companion-bot';
import { CALL_PET_ANCHOR_CHANGED, CALL_PET_CLOSED, CALL_PET_COMMAND, CALL_PET_READY, isCallPetWindowName, type CallPetAnchor, type CallPetApi, type CallPetCommand } from '../shared/companion-call-window';
import { companionBotMedia } from './bridge/companion-bot-media';
import { localSpeech } from './bridge/local-speech';
import { automation } from './bridge/automation';
import {
  armE2eBrowseSessionDelay,
  library,
  type E2eBrowseSessionDelayTarget,
} from './bridge/library';
import { mcp } from './bridge/mcp';
import { mobileAccess, computerLink } from './bridge/mobile-access';
import { COMPANION_GATEWAY_CHANNEL, type GatewayRequest } from '../shared/companion-gateway';
import { online } from './bridge/network';
import { plugins } from './bridge/plugins';
import { shell } from './bridge/shell';
import { shortcuts } from './bridge/shortcuts';
import { startup } from './bridge/startup';
import { getE2eRequestCount } from './transport';
import type { RendererRequest } from '../shared/protocol/requests';

const e2eEnabled = process.env.WORLDLINEBOX_E2E === '1';
const companionCallPet: CallPetApi = Object.freeze({
  supported: process.platform === 'win32',
  command(command: CallPetCommand) { ipcRenderer.send(CALL_PET_COMMAND, command); },
  onReady(listener: (name: string) => void) {
    const handle = (_event: Electron.IpcRendererEvent, name: unknown) => {
      if (isCallPetWindowName(name)) listener(name);
    };
    ipcRenderer.on(CALL_PET_READY, handle);
    return () => ipcRenderer.off(CALL_PET_READY, handle);
  },
  onClosed(listener: (name: string) => void) {
    const handle = (_event: Electron.IpcRendererEvent, name: unknown) => {
      if (isCallPetWindowName(name)) listener(name);
    };
    ipcRenderer.on(CALL_PET_CLOSED, handle);
    return () => ipcRenderer.off(CALL_PET_CLOSED, handle);
  },
  onAnchorChanged(listener: (name: string, anchor: CallPetAnchor, revision: number) => void) {
    const handle = (_event: Electron.IpcRendererEvent, name: unknown, anchor: CallPetAnchor, revision: number) => {
      if (isCallPetWindowName(name)) listener(name, anchor, revision);
    };
    ipcRenderer.on(CALL_PET_ANCHOR_CHANGED, handle);
    return () => ipcRenderer.off(CALL_PET_ANCHOR_CHANGED, handle);
  },
});

if (!process.argv.includes(CAPTURE_TOOLS_ARGUMENT)) {
  contextBridge.exposeInMainWorld('worldlineboxStartup', Object.freeze({
    notify(state: StartupRendererState): void {
      if (state === 'ready' || state === 'failed') ipcRenderer.send(STARTUP_RENDERER_STATE_CHANNEL, state);
    },
  }));
}

if (e2eEnabled) {
  // Preload globalThis is the isolated world. contextIsolation keeps that
  // assignment invisible to the renderer, so a non-zh-CN host follows the OS
  // language and Chinese E2E selectors time out. Copy the pin into the main
  // world before the page resolves system locale.
  const e2eLocale = process.env.WORLDLINEBOX_E2E_LOCALE === 'en' ? 'en' : 'zh-CN';
  contextBridge.executeInMainWorld({
    func: (locale: string) => {
      (globalThis as { __WORLDLINEBOX_E2E_LOCALE__?: string }).__WORLDLINEBOX_E2E_LOCALE__ =
        locale;
    },
    args: [e2eLocale],
  });
}

const e2eDiagnostics = Object.freeze({
  useNativeAssetDrag: process.env.WORLDLINEBOX_E2E_NATIVE_ASSET_DRAG === '1',
  getRequestCount(type: RendererRequest['type']): number {
    return getE2eRequestCount(type);
  },
  delayNextBrowseSession(
    target: E2eBrowseSessionDelayTarget,
    delayMs: number,
  ): void {
    if (
      !e2eEnabled ||
      !Number.isInteger(delayMs) ||
      delayMs < 0 ||
      delayMs > 5_000 ||
      (target.folderId === undefined) ===
        (target.smartCollectionId === undefined)
    ) {
      throw new Error('Invalid E2E browse-session delay.');
    }
    armE2eBrowseSessionDelay(target, delayMs);
  },
});

contextBridge.exposeInMainWorld(
  'worldlinebox',
  process.argv.includes(CAPTURE_TOOLS_ARGUMENT) ? Object.freeze({ captureTools }) : Object.freeze({
    library,
    shell,
    shortcuts,
    startup,
    appUpdate,
    dshLauncher,
    browser,
    captureTools,
    network,
    llm,
    music,
    companionBot,
    companionCallPet,
    companionBotMedia,
    localSpeech,
    automation,
    mcp,
    mobileAccess,
    computerLink,
    companionGateway: Object.freeze({ request: (input: GatewayRequest) => ipcRenderer.invoke(COMPANION_GATEWAY_CHANNEL, input) }),
    online,
    plugins,
    ...(e2eEnabled ? { e2e: e2eDiagnostics } : {}),
  }),
);
