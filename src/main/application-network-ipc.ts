import { ipcMain, type BrowserWindow } from 'electron';
import { APPLICATION_NETWORK_CHANGED, APPLICATION_NETWORK_REQUEST,
  type ApplicationNetworkResponse } from '../shared/application-network';
import { applicationNetworkState, onApplicationNetworkDiagnostics } from './application-network';
import { runApplicationNetworkRequest } from './application-network-request';
import type { LauncherNetwork } from './dsh/launcher-network';

/** A global policy API with no dependency on DSH service activation. */
export function registerApplicationNetworkIpc(getWindow: () => BrowserWindow | null | undefined, network: LauncherNetwork): () => void {
  const publish = () => {
    const owner = getWindow();
    if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed()) {
      try { owner.webContents.send(APPLICATION_NETWORK_CHANGED, applicationNetworkState(network)); }
      catch { /* A closing Renderer must not turn an applied policy into a failed save. */ }
    }
  };
  const stopPolicy = network.subscribe(publish);
  const stopDiagnostics = onApplicationNetworkDiagnostics(publish);
  ipcMain.handle(APPLICATION_NETWORK_REQUEST, async (event, input: unknown): Promise<ApplicationNetworkResponse> => {
    const owner = getWindow();
    if (!owner || owner.isDestroyed() || owner.webContents.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame)
      return { ok: false, error: '无权访问全局网络设置。' };
    return runApplicationNetworkRequest(network, input);
  });
  return () => { stopPolicy(); stopDiagnostics(); ipcMain.removeHandler(APPLICATION_NETWORK_REQUEST); };
}
