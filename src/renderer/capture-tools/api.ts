import type { VisualQuestion } from './CaptureAnswerOverlay';
import type { WorldlineBoxCaptureToolsApi } from '../../shared/capture-tools';

export function getCaptureToolsApi() {
  return (window as unknown as { worldlinebox?: { captureTools?: WorldlineBoxCaptureToolsApi } }).worldlinebox?.captureTools;
}

export async function askVisual(api:WorldlineBoxCaptureToolsApi, source:{dataUrl:string}|{recordingId:string;durationMs:number},
  {messages,signal,onUpdate}:VisualQuestion, failure:string) {
  const id = crypto.randomUUID();
  let sequence = 0;
  const abort = () => { void api.request({type:'ask.cancel',id}).catch(() => undefined); };
  signal.throwIfAborted();
  signal.addEventListener('abort',abort,{once:true});
  const unsubscribe = api.onAnswerProgress?.(update => {
    if (signal.aborted || update.id !== id || update.sequence <= sequence) return;
    sequence = update.sequence;
    onUpdate?.({text:update.text,reasoning:''});
  });
  try {
    const result = await api.request('dataUrl' in source ? {type:'screenshot.ask',id,messages,...source}
      : {type:'recording.ask',id,messages,...source});
    signal.throwIfAborted();
    if (!result.ok) throw Error(result.error);
    if (!result.text) throw Error(failure);
    return result.text;
  } finally { unsubscribe?.(); signal.removeEventListener('abort',abort); }
}
