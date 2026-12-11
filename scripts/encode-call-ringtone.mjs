import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { currentPlatformKey, platformFileNames } from './media-binaries-lib.mjs';

// Use the release's pinned encoder. A deterministic Ogg serial lets the package
// verifier compare a private rendition to a fresh encode of its selected master.
export function encodeCallRingtone(projectRoot, source) {
  const platform = currentPlatformKey();
  const ffmpeg = path.join(projectRoot, 'resources', 'ffmpeg', platform, platformFileNames(platform).ffmpeg);
  return execFileSync(ffmpeg, [
    '-nostdin', '-v', 'error', '-i', source, '-map', '0:a:0', '-map_metadata', '-1',
    '-c:a', 'libopus', '-b:a', '96k', '-fflags', '+bitexact', '-flags:a', '+bitexact',
    '-f', 'ogg', 'pipe:1',
  ], { windowsHide: true, maxBuffer: Infinity });
}
