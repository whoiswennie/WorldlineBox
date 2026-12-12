import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import type * as FilePromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { LivePresenceTranscripts } from '../../src/main/companion-bot/live-presence-transcripts';
import { PresenceMediaDecodeError, type PresenceAudioTranscript } from '../../src/main/companion-bot/presence-video';
import { BotStore } from '../../src/main/companion-bot/store';

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof FilePromises>();
  return { ...original, rm: vi.fn(original.rm) };
});

it('retries brief locks on the original recording without transcribing it again', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'live-locked-')), store = new BotStore(':memory:');
  const recognize = vi.fn(async (): Promise<PresenceAudioTranscript> => ({ status: 'silent', durationSeconds: 1, segments: [] }));
  const queue = new LivePresenceTranscripts(store, root, recognize);
  try {
    const locked = Object.assign(Error('sharing violation'), { code: 'EBUSY' });
    vi.mocked(rm).mockRejectedValueOnce(locked).mockRejectedValueOnce(locked);
    const at = Date.now(), id = await queue.accept('alice', 'private', Uint8Array.of(1), at - 1000, at);
    expect(await queue.wait(id, AbortSignal.timeout(3000))).toMatchObject({ status: 'silent' });
    expect(recognize).toHaveBeenCalledOnce();
    expect((await readdir(root, { recursive: true })).some(file => file.endsWith('.webm'))).toBe(false);
    expect(store.taskTransaction(sql => sql.prepare('SELECT raw FROM bot_presence_live_transcripts WHERE id=?').get(id))).toEqual({ raw: 0 });
  } finally { await queue.close(); store.close(); vi.mocked(rm).mockReset(); await rm(root, { recursive: true, force: true }); }
});

it('never clears a recording through a redirected owner directory and resumes pending cleanup on restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(),'live-redirected-')), store = new BotStore(path.join(root,'bot.sqlite'));
  const media = path.join(root, 'media'), own = path.join(media, createHash('sha256').update('alice').digest('hex'));
  const saved = path.join(root, 'saved'), external = path.join(root, 'external');
  let queue = new LivePresenceTranscripts(store, media);
  try {
    const at = Date.now(), id = await queue.accept('alice', 'room', Uint8Array.of(1), at-1000, at);
    const file = id + '.webm', sentinel = path.join(external, file);
    await mkdir(external);
    await writeFile(sentinel, 'external recording');
    await rename(own, saved);
    await symlink(external, own, 'junction');
    await expect(queue.clear('alice', 'room')).rejects.toThrow('链接');
    expect(await readFile(sentinel, 'utf8')).toBe('external recording');
    expect(queue.list('alice','room').transcripts).toEqual([]);
    await queue.close();
    await unlink(own);
    await rename(saved, own);
    queue = new LivePresenceTranscripts(store, media);
    await vi.waitFor(() => expect(store.taskTransaction(sql => sql.prepare('SELECT id FROM bot_presence_live_transcripts').get())).toBeUndefined());
    await expect(readFile(path.join(own,file))).rejects.toMatchObject({code:'ENOENT'});
    expect(await readFile(sentinel, 'utf8')).toBe('external recording');
  } finally { await queue.close(); store.close(); await rm(root, {recursive:true,force:true}); }
});

it('retains offline input across restart, terminally marks bad media, and expires scoped transcripts and raw files', async () => {
  const root = await mkdtemp(path.join(tmpdir(),'live-queue-')), file = path.join(root,'bot.sqlite'), media = path.join(root,'media');
  let store = new BotStore(file);
  let queue = new LivePresenceTranscripts(store,media,async () => { throw Error('ASR offline'); });
  const from = Date.now()-1000, to = from+500, input = Uint8Array.of(1,2,3);
  try {
    const id = await queue.accept('alice','a',input,from,to);
    await vi.waitFor(() => expect(queue.list('alice','a').transcripts[0]?.status).toBe('retrying'));
    expect((await readdir(media,{recursive:true})).some(file => file.endsWith('.webm'))).toBe(true);
    await queue.close(); store.close(); store = new BotStore(file);
    // Make the persisted retry due, as it would be on a subsequent launch.
    store.taskTransaction(sql => sql.prepare('UPDATE bot_presence_live_transcripts SET next_due=0 WHERE id=?').run(id));
    const recognize = vi.fn(async (bytes: Uint8Array): Promise<PresenceAudioTranscript> => {
      if (bytes[0] === 0) throw new PresenceMediaDecodeError('invalid-media');
      return { status:'ready',durationSeconds:.5,segments:[{startSeconds:.1,endSeconds:.4,text:'原话'}] };
    });
    queue = new LivePresenceTranscripts(store,media,recognize);
    await queue.accept('bob','b',Uint8Array.of(0),from,to);
    await vi.waitFor(() => expect(queue.list('bob','b').transcripts[0]?.status).toBe('invalid'));
    expect(queue.list('alice','a').transcripts[0]?.segments[0]?.text).toBe('原话');
    expect(await queue.accept('alice','a',input,from,to)).toBe(id);
    expect(recognize).toHaveBeenCalledTimes(2);
    await queue.clear('bob','b'); expect(queue.list('alice','a').transcripts).toHaveLength(1);
    await queue.close(); store.close(); store = new BotStore(file);
    store.taskTransaction(sql => sql.prepare('UPDATE bot_presence_live_transcripts SET ended=0 WHERE id=?').run(id));
    queue = new LivePresenceTranscripts(store,media,recognize);
    await vi.waitFor(() => expect(store.taskTransaction(sql => sql.prepare('SELECT id FROM bot_presence_live_transcripts').get())).toBeUndefined());
    expect((await readdir(media,{recursive:true})).filter(file => file.endsWith('.webm'))).toEqual([]);
  } finally { await queue.close(); store.close(); await rm(root,{recursive:true,force:true}); }
});

it('clears an in-flight recognition without resurrecting the result, while a cancelled heartbeat leaves the queue running', async () => {
  const root = await mkdtemp(path.join(tmpdir(),'live-clear-')), store = new BotStore(path.join(root,'bot.sqlite'));
  let resolve!: (result: PresenceAudioTranscript) => void;
  const recognize = vi.fn(() => new Promise<PresenceAudioTranscript>(done => { resolve = done; }));
  const queue = new LivePresenceTranscripts(store,path.join(root,'media'),recognize);
  try {
    const at = Date.now(), id = await queue.accept('a','room',Uint8Array.of(2),at-250,at);
    const abort = new AbortController(), wait = queue.wait(id,abort.signal);
    abort.abort(); expect(await wait).toBeUndefined();
    await vi.waitFor(() => expect(recognize).toHaveBeenCalledOnce());
    await queue.clear('a','room'); resolve({status:'silent',durationSeconds:.25,segments:[]});
    await queue.close();
    expect(queue.list('a','room').transcripts).toEqual([]);
    expect(store.taskTransaction(sql => sql.prepare('SELECT id FROM bot_presence_live_transcripts').get())).toBeUndefined();
  } finally { resolve?.({status:'silent',durationSeconds:.25,segments:[]}); await queue.close(); store.close(); await rm(root,{recursive:true,force:true}); }
});
