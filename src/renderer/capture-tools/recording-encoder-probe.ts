// Chromium shares the encoder capability cache across capture windows. This
// query opens no media device and creates neither an encoder nor a recording.
void VideoEncoder.isConfigSupported({ codec: 'vp8', width: 128, height: 72, bitrate: 200_000, framerate: 30 })
  .then(() => self.postMessage(true), () => self.postMessage(false));
