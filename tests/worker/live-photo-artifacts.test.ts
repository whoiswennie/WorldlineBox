import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { loadSharp } from '../../src/shared/load-sharp';
import { LibraryService } from '../../src/worker/library-service';
import { importNoConflict } from './import-no-conflict';

const temporaryRoots: string[] = [];
afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'worldlinebox-thumbnail-'));
  temporaryRoots.push(root);
  return root;
}

async function createJpegBytes(width: number, height: number): Promise<Buffer> {
  const sharp = (loadSharp() as unknown) as (input: unknown) => {
    jpeg(): { toBuffer(): Promise<Buffer> };
  };
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 220, g: 120, b: 40 },
    },
  }).jpeg().toBuffer();
}

describe('motion photo (live photo) extraction', () => {
  async function createMotionPhotoJpeg(destPath: string): Promise<void> {
    // A real sharp-rendered JPEG plus a synthesized ISO-BMFF trailer after
    // the FF D9 EOI — the exact layout of Android/OEM motion photos.
    const jpeg = await createJpegBytes(640, 480);
    const ftyp = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x1c]),
      Buffer.from('ftypisom', 'ascii'),
      Buffer.from([0x00, 0x00, 0x02, 0x00]),
      Buffer.from('isomiso2avc1mp41', 'ascii'),
      Buffer.alloc(4),
    ]);
    const mdatSize = 8 + 1024;
    const mdat = Buffer.concat([
      (() => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(mdatSize, 0);
        head.write('mdat', 4, 'ascii');
        return head;
      })(),
      Buffer.alloc(1024),
    ]);
    mkdirSync(path.dirname(destPath), { recursive: true });
    writeFileSync(destPath, Buffer.concat([jpeg, ftyp, mdat]));
  }

  it('extracts the appended video into a ready video_poster artifact and tags the thumbnail', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'LivePhoto', selectedParentPath: root });
    const sourcePath = path.join(root, 'live.jpg');
    await createMotionPhotoJpeg(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(asset.mediaType).toBe('image');
    // Source-direct cards bypass the thumbnail queue on small images.
    expect(asset.thumbnailArtifactId).toBeNull();
    expect(asset.isLivePhoto).toBe(true);
    // A source-direct JPEG still owns its motion clip even without a thumbnail.
    const originalClip = service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster');
    expect(originalClip?.status).toBe('ready');
    expect(service.regenerateThumbnails({ libraryId: created.libraryId, mode: 'all' }).queued).toBe(0);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')?.artifactId)
      .toBe(originalClip?.artifactId);
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'viewer').liveArtifactId).toBeTruthy();
    expect(service.filteredFolderCounts({
      libraryId: created.libraryId,
      filters: [{ field: 'format', values: ['live'], exclude: false }],
    }).all).toBe(1);

    const thumb = await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    expect(thumb?.artifactId).toBeTruthy();
    const thumbRow = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(thumbRow?.status).toBe('ready');
    expect(thumbRow?.generatorVersion).toContain('motion=live');

    const liveRow = service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster');
    expect(liveRow?.status).toBe('ready');
    expect(liveRow?.mimeType).toBe('video/mp4');
    expect(liveRow?.generatorVersion).toContain('motion-live@1');
    const absolute = service.getArtifactAbsolutePath(created.libraryId, liveRow!.artifactId, 'preview');
    const served = readFileSync(absolute);
    expect(served.length).toBeGreaterThan(1000);
    expect(served.subarray(4, 8).toString('ascii')).toBe('ftyp');

    // Card summaries carry the flag without extra file reads.
    const summary = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(summary.isLivePhoto).toBe(true);

    // The viewer preview keeps the source image route but exposes the clip.
    const preview = service.getPreviewArtifact(created.libraryId, asset.assetId, 'viewer');
    expect(preview.mediaType).toBe('image');
    expect(preview.status).toBe('ready');
    expect(preview.liveArtifactId).toBe(liveRow!.artifactId);

    // Reconciliation sweeps must keep the live clip: an image revision's
    // video_poster belongs to the motion-live@ generator family, not the
    // ffmpeg video-poster family for videos.
    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')?.status).toBe('ready');
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'viewer').liveArtifactId)
      .toBe(liveRow!.artifactId);

    // Regenerating the same revision replaces both artifacts without tripping
    // the revision_artifacts identity uniqueness constraints.
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    const regeneratedLive = service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster');
    expect(regeneratedLive?.status).toBe('ready');
    expect(regeneratedLive?.artifactId).not.toBe(liveRow!.artifactId);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail')?.generatorVersion)
      .toContain('motion=live');

    service.closeAll();
  });

  it('leaves ordinary JPEGs without a video_poster artifact', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'PlainJpeg', selectedParentPath: root });
    const sourcePath = path.join(root, 'plain.jpg');
    writeFileSync(sourcePath, await createJpegBytes(640, 480));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    const thumbRow = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(thumbRow?.generatorVersion).not.toContain('motion=live');
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')).toBeNull();

    const summary = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(summary.isLivePhoto ?? false).toBe(false);
    service.closeAll();
  });

  it('invalidates the extracted video when the asset content changes', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'LiveReplace', selectedParentPath: root });
    const sourcePath = path.join(root, 'live.jpg');
    await createMotionPhotoJpeg(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')?.status).toBe('ready');

    // Replace content with a plain JPEG: re-importing the changed bytes
    // creates a new revision whose image artifacts exclude video_poster.
    writeFileSync(sourcePath, await createJpegBytes(640, 480));
    importNoConflict(service, created.libraryId, sourcePath);
    const assetAfter = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: assetAfter.assetId });
    expect(service.getCurrentArtifact(created.libraryId, assetAfter.assetId, 'video_poster')).toBeNull();
    service.closeAll();
  });
});
