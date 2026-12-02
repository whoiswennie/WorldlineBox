import { BrowserWindow } from 'electron';
import type * as Koffi from 'koffi';

function loadWindowApi() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const user32 = (require('koffi') as typeof Koffi).load('user32.dll');
    return {
      foreground: user32.func('uintptr_t __stdcall GetForegroundWindow()'),
      getWindow: user32.func('uintptr_t __stdcall GetWindow(uintptr_t window, uint32_t command)'),
      style: user32.func('int32_t __stdcall GetWindowLongW(uintptr_t window, int index)'),
      show: user32.func('int __stdcall ShowWindow(uintptr_t window, int command)'),
      position: user32.func('int __stdcall SetWindowPos(uintptr_t window, intptr_t after, int x, int y, int width, int height, uint32_t flags)'),
    };
  } catch { return undefined; }
}

// Start only after the renderer has supplied the first non-empty hit region.
export function maintainCallPetVisibility(pet: BrowserWindow, owner: BrowserWindow) {
  const api = loadWindowApi();
  const handle = pet.getNativeWindowHandle();
  const hwnd = handle.length >= 8 ? handle.readBigUInt64LE() : handle.readUInt32LE();
  let previousForeground: bigint | number | undefined;
  let previousAbove: bigint | number | undefined;
  let needsRaise = true;
  const mark = () => { needsRaise = true; };
  const check = () => {
    if (pet.isDestroyed() || owner.isDestroyed() || !pet.isEnabled()) return;
    const focused = BrowserWindow.getFocusedWindow();
    // Let our own pickers and screen capture tools finish in front of the pet.
    if (focused && focused !== pet && focused !== owner) { mark(); return; }
    const foreground = api?.foreground();
    const hidden = !pet.isVisible();
    const topmost = api ? !!(api.style(hwnd, -20) & 0x8) : pet.isAlwaysOnTop(); // GWL_EXSTYLE, WS_EX_TOPMOST
    // A non-activating overlay can move ahead of the pet without changing focus.
    const above = api?.getWindow(hwnd, 3); // GW_HWNDPREV
    const restacked = !!above && above !== previousAbove;
    previousAbove = above;
    if (!needsRaise && !hidden && topmost && !restacked && previousForeground === foreground) return;
    previousForeground = foreground;
    needsRaise = false;
    if (hidden) {
      if (api && pet.isMinimized()) api.show(hwnd, 4); // SW_SHOWNOACTIVATE
      else pet.showInactive();
    }
    if (!pet.isAlwaysOnTop()) pet.setAlwaysOnTop(true, 'screen-saver');
    // Electron can still report always-on-top after Windows demotes the HWND.
    // NOSIZE | NOMOVE | NOACTIVATE | NOOWNERZORDER preserves keyboard focus.
    if (!api?.position(hwnd, -1, 0, 0, 0, 0, 0x213)) pet.moveTop();
    previousAbove = api?.getWindow(hwnd, 3);
  };
  pet.on('blur', mark);
  pet.on('focus', mark);
  owner.on('minimize', mark);
  owner.on('restore', mark);
  pet.showInactive();
  check();
  const timer = setInterval(check, 750);
  timer.unref();
  pet.once('closed', () => {
    clearInterval(timer);
    owner.off('minimize', mark);
    owner.off('restore', mark);
  });
}
