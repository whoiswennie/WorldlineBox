import { ipcRenderer } from 'electron';
import { CAPTURE_TOOLS_ANSWER_PROGRESS, captureAnswerProgressSchema, type CaptureAnswerProgress } from '../../shared/capture-answer';
import { CAPTURE_TOOLS_COMPANION_RECORDING } from '../../shared/capture-tools';
import { CAPTURE_TOOLS_REQUEST, CAPTURE_TOOLS_CHANGED, CAPTURE_TOOLS_STOP_RECORDING, captureToolsRequestSchema, captureToolsResponseSchema, captureToolsStateSchema, type CaptureToolsRequest, type CaptureToolsState, type WorldlineBoxCaptureToolsApi } from '../../shared/capture-tools';

export const captureTools: WorldlineBoxCaptureToolsApi = Object.freeze({
  async request(request: CaptureToolsRequest) {
    const input = captureToolsRequestSchema.parse(request);
    const parsed = captureToolsResponseSchema.safeParse(await ipcRenderer.invoke(CAPTURE_TOOLS_REQUEST, input));
    return parsed.success ? parsed.data : { ok: false as const, error: '屏幕工具返回了无效数据。' };
  },
  onChanged(listener: (state: CaptureToolsState) => void) {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = captureToolsStateSchema.safeParse(input); if (parsed.success) listener(parsed.data);
    };
    ipcRenderer.on(CAPTURE_TOOLS_CHANGED, handler);
    return () => ipcRenderer.removeListener(CAPTURE_TOOLS_CHANGED, handler);
  },
  onCompanionRecording(listener:(action:'record'|'pause'|'resume',id:string)=>void) {
    const handle = (_event:unknown,action:'record'|'pause'|'resume',id:string)=>listener(action,id);
    ipcRenderer.on(CAPTURE_TOOLS_COMPANION_RECORDING,handle);
    return ()=>ipcRenderer.removeListener(CAPTURE_TOOLS_COMPANION_RECORDING,handle);
  },
  onStopRecording(listener: () => void) {
    const handler = () => listener(); ipcRenderer.on(CAPTURE_TOOLS_STOP_RECORDING, handler);
    return () => ipcRenderer.removeListener(CAPTURE_TOOLS_STOP_RECORDING, handler);
  },
  onAnswerProgress(listener: (update: CaptureAnswerProgress) => void) {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = captureAnswerProgressSchema.safeParse(input); if (parsed.success) listener(parsed.data);
    };
    ipcRenderer.on(CAPTURE_TOOLS_ANSWER_PROGRESS, handler);
    return () => ipcRenderer.removeListener(CAPTURE_TOOLS_ANSWER_PROGRESS, handler);
  },
});
