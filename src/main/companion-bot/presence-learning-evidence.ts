import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { z } from 'zod';
import type { BotDshTool } from './dsh-brain';
import type { PresenceLearningClaim, PresenceLearningStore } from './presence-learning-store';
import type { PresencePreprocessing } from './presence-preprocessing';
import { presenceDetail } from './presence-images';

const cropSchema = z.strictObject({ x:z.number().min(0).lt(1), y:z.number().min(0).lt(1), width:z.number().positive().max(1), height:z.number().positive().max(1) })
  .refine(r => r.x+r.width <= 1.000001 && r.y+r.height <= 1.000001, '区域超出了原图边界。');

const argsSchema = z.strictObject({
  operation: z.enum(['list', 'read', 'groups']), groupId: z.string().min(1).max(200).optional(), from: z.number().int().optional(), to: z.number().int().optional(),
  role: z.enum(['screen','video','motion','message','audio']).optional(), speechOnly: z.boolean().optional(), userEditedOnly: z.boolean().optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(64).optional(), ids: z.array(z.string().min(1).max(200)).min(1).max(64).optional(),
  textOffset: z.number().int().nonnegative().optional(),
  crop: cropSchema.optional(),
});

export const presenceEvidenceTools: BotDshTool[] = [{
  name: 'presence_records',
  description: '查阅当前时段的画面、私聊原话和录像音轨逐句转写。groups 分页看预整理目录，list 按时间或类型分页，read 按分组或记录编号阅读。audio 是电脑播放的声音，说话者未知。',
  parameters: {
    type: 'object', required: ['operation'], additionalProperties: false, properties: {
      operation: { type: 'string', enum: ['list','read','groups'] }, groupId: { type: 'string', description: 'read 时选取此预整理小组' },
      from: { type: 'integer', description: '开始时间（Unix 毫秒）' }, to: { type: 'integer', description: '结束时间（Unix 毫秒）' },
      role: { type: 'string', enum: ['screen','video','motion','message','audio'] },
      speechOnly: { type: 'boolean', description: '只查有转写正文的音轨片段' },
      userEditedOnly: { type: 'boolean', description: '在时段内 list 或 read 用户批注过的资料、带录像批注的片段及用户校正过的转写，可按时间翻页。' },
      ids: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string' }, description: '按此顺序阅读；设置 offset 可继续' },
      offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 64 },
      textOffset: { type: 'integer', minimum: 0, description: '阅读长消息的下一段文字' },
      crop: { type:'object', description:'read 单个画面编号时放大原图中的区域：从左上角算起，各项为整张图的比例；可放大拼图中的一帧或小字。', required:['x','y','width','height'],
        additionalProperties:false, properties:{x:{type:'number',minimum:0,exclusiveMaximum:1},y:{type:'number',minimum:0,exclusiveMaximum:1},
          width:{type:'number',exclusiveMinimum:0,maximum:1},height:{type:'number',exclusiveMinimum:0,maximum:1}} },
    },
  },
}];

type Source = NonNullable<ReturnType<PresenceLearningStore['resolveEvidence']>>;

function audioEntry(record: Source, textOffset: number, textLength: number) {
  const content = record.content ?? '';
  return { id: record.id, recordingId: record.recordingId!, recordedAt: record.recordedAt!,
    from: record.from, to: record.to, startSeconds: record.startSeconds ?? null, endSeconds: record.endSeconds ?? null,
    source: 'computer-playback', speaker: 'unidentified', status: record.status!, ...(record.corrected ? {userCorrected:true}:{}),
    text: record.status === 'ready' && content ? content.slice(textOffset, textOffset + textLength) : null,
    nextTextOffset: content.length > textOffset + textLength ? textOffset + textLength : undefined };
}

export function previewPresenceAudio(journal: PresenceLearningStore, claim: PresenceLearningClaim,
  segments: ReturnType<PresenceLearningStore['timeline']>['segments']) {
  const samples = new Map<string, ReturnType<typeof audioEntry>>();
  for (const segment of segments) {
    if (!segment.audio) continue;
    const { items } = journal.evidencePage(claim, { from: segment.from, to: segment.to, role: 'audio', speechOnly: segment.speech > 0, limit: 2 });
    for (const item of items) {
      const record = journal.resolveEvidence(claim, item.id);
      if (record?.role === 'audio') samples.set(item.id, audioEntry(record, 0, 240));
    }
  }
  return [...samples.values()];
}

async function renderSources(sources: Source[], signal: AbortSignal, overview: boolean, crop?: z.infer<typeof cropSchema>) {
  const frames: { id: string; from: number; to: number; role: string; recordingId?: string }[] = [];
  const tiles: Buffer[] = [];
  const single = sources.length === 1;
  const width = single ? 1024 : overview ? 240 : 400, height = single ? 768 : overview ? 135 : 225;
  for (const source of sources) {
    signal.throwIfAborted();
    if (!source.path || source.role === 'video') continue;
    let bytes: Buffer;
    try { bytes = await readFile(source.path, { signal }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    try {
      const tile = single && !overview ? await presenceDetail(bytes,crop) : await sharp(bytes).resize({ width, height, fit: single ? 'inside' : 'contain', withoutEnlargement: single,
        background: '#202020' }).jpeg({ quality: single ? 80 : 70 }).toBuffer();
      tiles.push(tile);
      frames.push({ id: source.id, from: source.from, to: source.to, role: source.role, recordingId: source.recordingId ?? undefined });
    } catch (error) {
      if (!/unsupported image|VipsJpeg|jpegload|corrupt|premature|truncated|empty input/i.test(String(error))) throw error;
    }
  }
  signal.throwIfAborted();
  if (!tiles.length) return { images: [], frames };
  let sheet = tiles[0]!;
  if (!single) {
    const columns = Math.ceil(Math.sqrt(tiles.length));
    sheet = await sharp({ create: { width: columns * width, height: Math.ceil(tiles.length / columns) * height, channels: 3, background: '#202020' } })
      .composite(tiles.map((input, i) => ({ input, left: i % columns * width, top: Math.floor(i / columns) * height })))
      .jpeg({ quality: 76 }).toBuffer();
  }
  const name = frames[0]!.id + (single ? '' : '-sheet') + '.jpg', columns = Math.ceil(Math.sqrt(tiles.length));
  return { images: [{ name, data: sheet.toString('base64') }],
    frames: frames.map((frame, i) => ({ ...frame, image: name, row: Math.floor(i / columns) + 1, column: i % columns + 1 })) };
}

/** A thumbnail overview is navigation. Every surviving record remains separately readable. */
export async function previewPresenceEvidence(journal: PresenceLearningStore, claim: PresenceLearningClaim, signal: AbortSignal) {
  if (claim.kind === 'day') return { frames: [], images: [] };
  const { segments, mediaCount } = journal.timeline(claim);
  if (!mediaCount) return { frames: [], images: [] };
  const sources: Source[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    signal.throwIfAborted();
    const role = segment.motion ? 'motion' : 'screen';
    const record = journal.evidencePage(claim, { from: segment.from, to: segment.to, role, limit: 1 }).items[0];
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    const read = journal.resolveEvidence(claim, record.id);
    if (read) sources.push(read);
  }
  const overview = await renderSources(sources, signal, true);
  if (overview.images.length) return overview;
  // A removed or corrupt overview candidate does not invalidate the rest of the window.
  let offset: number | undefined = 0;
  do {
    const page = journal.evidencePage(claim, { offset, limit: 32 });
    for (const item of page.items) {
      signal.throwIfAborted();
      if (seen.has(item.id) || !['screen','motion'].includes(item.role)) continue;
      const source = journal.resolveEvidence(claim, item.id);
      if (source) {
        const alternative = await renderSources([source], signal, true);
        if (alternative.images.length) return alternative;
      }
    }
    offset = page.nextOffset;
  } while (offset !== undefined);
  return overview;
}

export async function openPresenceEvidenceTool(journal: PresenceLearningStore, claim: PresenceLearningClaim, name: string, args: unknown,
  signal: AbortSignal, includeImages = true, preprocessing?: PresencePreprocessing) {
  signal.throwIfAborted();
  if (name !== 'presence_records' || claim.kind !== 'batch') throw Error('当前手记没有这个素材工具。');
  const input = argsSchema.parse(args);
  if (input.crop && (input.operation !== 'read' || input.ids?.length !== 1)) throw Error('请通过一个画面编号选择原图区域。');
  if (input.groupId && (input.operation !== 'read' || input.ids)) throw Error('请用 read 选择一个分组或一组记录编号。');
  if (input.userEditedOnly && (input.operation === 'groups' || input.groupId || input.ids))
    throw Error('请用 list 或 read 按时间查阅用户标注的资料。');
  if (input.operation === 'groups') {
    const limit = Math.min(input.limit ?? 12, 12), offset = input.offset ?? 0;
    const groups = preprocessing?.index(claim, offset, limit + 1) ?? [];
    return { groups: groups.slice(0, limit), nextOffset: groups.length > limit ? offset + limit : undefined,
      sourceMessageIds: [], sourceEventIds: [], observationImages: [] };
  }
  if (input.operation === 'list') {
    const page = journal.evidencePage(claim, input);
    return { ...page, sourceMessageIds: page.items.filter(record => record.role === 'message').map(record => record.id),
      sourceEventIds: page.items.flatMap(record => record.recordingId ? [record.recordingId, record.id] : []), observationImages: [] };
  }
  // Detailed photos occupy more context than catalog entries; the caller can keep paging.
  const limit = Math.min(input.limit ?? 8, 12), offset = input.offset ?? 0;
  const ids = input.groupId ? preprocessing?.members(claim, input.groupId) ?? [] : input.ids;
  const selection = ids ? { items: ids.slice(offset, offset + limit).map(id => ({ id })),
    nextOffset: ids.length > offset + limit ? offset + limit : undefined } : journal.evidencePage(claim, { ...input, limit });
  const photos: Source[] = [], messages = [], audio = [];
  const annotations = new Map<string,{ id:string; text:string; source:'user-annotation' }>();
  for (const { id } of selection.items) {
    const record = journal.resolveEvidence(claim, id);
    if (!record) continue;
    if (record.annotation) annotations.set(record.id,{ id:record.id,text:record.annotation,source:'user-annotation' });
    if (record.recordingId && record.recordingAnnotation) annotations.set(record.recordingId,
      { id:record.recordingId,text:record.recordingAnnotation,source:'user-annotation' });
    if (record.role === 'message') {
      const start = input.textOffset ?? 0;
      const content = (record.content ?? '').slice(start, start + 2000);
      messages.push({ id, at: record.from, sender: record.sender, content, nextTextOffset: start + content.length < (record.content ?? '').length ? start + content.length : undefined });
    } else if (record.role === 'audio') audio.push(audioEntry(record, input.textOffset ?? 0, 2000));
    else if (includeImages) photos.push(record);
  }
  const { images, frames } = await renderSources(photos, signal, false, input.crop);
  signal.throwIfAborted();
  const sourceMessageIds=messages.map(m=>m.id);
  return { frames, messages, audio,userAnnotations:[...annotations.values()],sourceMessageIds,
    sourceEventIds: [...new Set([...audio.flatMap(row => [row.recordingId, row.id]), ...frames.flatMap(row => row.recordingId ? [row.id,row.recordingId] : [row.id]),
      ...[...annotations.keys()].filter(id=>!sourceMessageIds.includes(id))])], observationImages: images,
    frameOrder: 'row-major', nextOffset: selection.nextOffset };
}
