import type { WorldlineBoxCaptureToolsApi } from '../../shared/capture-tools';

export function getCaptureToolsApi() {
  return (window as unknown as { worldlinebox?: { captureTools?: WorldlineBoxCaptureToolsApi } }).worldlinebox?.captureTools;
}
