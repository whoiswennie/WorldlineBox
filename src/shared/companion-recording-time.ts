/** Position on the recording's own timeline, in minutes, seconds and milliseconds. */
export function desktopCaptureTimestamp(seconds: number) {
  const milliseconds = Math.floor(Math.max(0, seconds) * 1000);
  return `${String(Math.floor(milliseconds / 60000)).padStart(2, '0')}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')}.${String(milliseconds % 1000).padStart(3, '0')}`;
}
