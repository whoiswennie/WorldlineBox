import { ipcRenderer } from 'electron';
import { DSH_APPROVAL_CHANGED_CHANNEL, DSH_APPROVAL_CHANNEL, dshApprovalSchema, type DshApproval } from '../../shared/dsh-approval';
import { DSH_LAUNCHER_CHANNEL, DSH_LAUNCHER_CHANGED_CHANNEL, DSH_TERMINAL_OUTPUT_CHANNEL, dshLauncherResponseSchema, dshLauncherStateSchema, dshTerminalOutputSchema, type DshTerminalOutput, type DshLauncherRequest, type DshLauncherState, type WorldlineBoxDshLauncherApi } from '../../shared/dsh-launcher';

export const dshLauncher: WorldlineBoxDshLauncherApi = Object.freeze({
  onApproval(listener: (request: DshApproval | null) => void) {
    let changed = false;
    const receive = (value: unknown) => {
      const parsed = dshApprovalSchema.nullable().safeParse(value);
      if (parsed.success) listener(parsed.data);
    };
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => { changed = true; receive(value); };
    ipcRenderer.on(DSH_APPROVAL_CHANGED_CHANNEL, handler);
    // The app may mount after the request. A newer notification always wins.
    void ipcRenderer.invoke(DSH_APPROVAL_CHANNEL).then(value => { if (!changed) receive(value); }, () => undefined);
    return () => { changed = true; ipcRenderer.removeListener(DSH_APPROVAL_CHANGED_CHANNEL, handler); };
  },
  async respondApproval(requestId: string, approved: boolean) {
    return await ipcRenderer.invoke(DSH_APPROVAL_CHANNEL, { requestId, approved }) === true;
  },
  async request(input: DshLauncherRequest) {
    const result = dshLauncherResponseSchema.safeParse(await ipcRenderer.invoke(DSH_LAUNCHER_CHANNEL, input));
    return result.success ? result.data : { ok: false as const, error: 'Invalid DSH launcher response.' };
  },
  onChanged(listener: (state: DshLauncherState) => void) {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = dshLauncherStateSchema.safeParse(value);
      if (parsed.success) listener(parsed.data);
    };
    ipcRenderer.on(DSH_LAUNCHER_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(DSH_LAUNCHER_CHANGED_CHANNEL, handler);
  },
  onTerminalOutput(listener: (output: DshTerminalOutput) => void) {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => { const parsed = dshTerminalOutputSchema.safeParse(value); if (parsed.success) listener(parsed.data); };
    ipcRenderer.on(DSH_TERMINAL_OUTPUT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(DSH_TERMINAL_OUTPUT_CHANNEL, handler);
  },
});
