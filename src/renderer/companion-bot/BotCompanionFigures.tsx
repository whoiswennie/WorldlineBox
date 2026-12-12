import { useEffect, useRef, useState } from 'react';
import type { BotCompanion, PublicFigures, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';
import { BotTextField } from './BotTextField';
import './bot-companion-figures.css';

type Props = {
  api: WorldlineBoxBotApi; companion: BotCompanion; zh: boolean;
  onDraftChange(dirty: boolean): void; onSaved?(): void;
};

const maximum = 4;
const profileTextLimit = 800;
const mediaTypes = ['image/png', 'image/jpeg', 'image/webp'];

function newLabel(file: File, figures: PublicFigures['figures'], zh: boolean) {
  const base = file.name.replace(/\.[^.]+$/u, '').trim() || (zh ? '形象' : 'Reference');
  const names = new Set(figures.map(item => item.label.trim()));
  let label = base.slice(0, 40);
  for (let i = 2; names.has(label); i++) label = base.slice(0, 37) + ' ' + i;
  return label;
}

// Send the original once. The service scales images proportionally on first save
// and preserves the bytes for later edits to the labels and profile text.
function fileData(reader: FileReader, file: File, zh: boolean): Promise<string> {
  if (!mediaTypes.includes(file.type)) throw Error(zh ? '请选择 PNG、JPEG 或 WebP 图片。' : 'Choose a PNG, JPEG or WebP image.');
  if (file.size > 2 * 1024 ** 2) throw Error(zh ? '每张形象图不能超过 2 MiB。' : 'Each image must be 2 MiB or smaller.');
  const error = zh ? '无法读取形象图，请重新选择。' : 'Could not read the image. Choose another file.';
  return new Promise((resolve, reject) => {
    reader.onload = () => typeof reader.result === 'string' && file.size ? resolve(reader.result) : reject(Error(error));
    reader.onerror = reader.onabort = () => reject(Error(error));
    reader.readAsDataURL(file);
  });
}

export function BotCompanionFigures({ api, companion, zh, onDraftChange, onSaved }: Props) {
  const id = companion.id;
  const [saved, setSaved] = useState<PublicFigures>(), [draft, setDraft] = useState<PublicFigures>();
  const [notice, setNotice] = useState(''), [error, setError] = useState('');
  const [preview, setPreview] = useState<number>(), [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false), reader = useRef<FileReader | null>(null);
  const file = useRef<HTMLInputElement>(null), replacing = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const title = zh ? '形象设定' : 'Character reference';
  const fallback = zh ? '无法读取形象设定，请重试。' : 'Could not load this profile. Try again.';

  useEffect(() => {
    const request = ++generation.current;
    void api.request({ type: 'companion.figures.get', companionId: id }).then(result => {
      if (generation.current !== request) return;
      if (!result.ok || !result.figures) throw Error(result.error || fallback);
      setSaved(result.figures);
      setDraft(result.figures);
    }).catch(reason => {
      if (generation.current === request) setError(reason instanceof Error ? reason.message : fallback);
    });
    return () => { generation.current = request + 1; reader.current?.abort(); };
  }, [api, id, reload, fallback]);

  const dirty = !!draft && !!saved && (draft.summary !== saved.summary || draft.visual !== saved.visual ||
    draft.figures.length !== saved.figures.length || draft.figures.some((entry, index) =>
      entry.label !== saved.figures[index]?.label || entry.image !== saved.figures[index]?.image));
  useEffect(() => { onDraftChange(dirty || busy); }, [onDraftChange, dirty, busy]);
  const labels = draft?.figures.map(entry => entry.label.trim()) ?? [];
  const validation = labels.some(label => !label)
    ? (zh ? '请填写每张形象图的名称。' : 'Give each image a name.')
    : labels.length !== new Set(labels).size ? (zh ? '每张形象图需要不同的名称。' : 'Use a different name for each image.')
    : draft && companion.profile?.kind === 'existing' && !draft.summary.trim()
      ? (zh ? '请保留作品角色的公开简介。' : 'Keep a public bio for a character from an existing work.') : '';

  function edit(next: PublicFigures) {
    setDraft(next);
    setError('');
    setNotice('');
  }
  function pick(index?: number) {
    replacing.current = index;
    file.current?.click();
  }
  async function add(files: File[]) {
    if (!draft || !files.length || locked.current) return;
    const index = replacing.current;
    const limit = index === undefined ? maximum - draft.figures.length : 1;
    if (files.length > limit) {
      setError(zh ? `本次最多可选 ${limit} 张图片。` : `Select at most ${limit} images.`);
      return;
    }
    locked.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    const request = generation.current;
    const figures = [...draft.figures];
    try {
      for (const source of files) {
        reader.current = new FileReader();
        const image = await fileData(reader.current, source, zh);
        if (generation.current !== request) return;
        if (index === undefined) figures.push({ label: newLabel(source, figures, zh), image });
        else figures[index] = { label: figures[index]!.label, image };
      }
      edit({ ...draft, figures });
    } catch (reason) {
      if (generation.current === request) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      reader.current = null;
      locked.current = false;
      if (generation.current === request) setBusy(false);
    }
  }
  async function save() {
    if (!draft || !dirty || validation || locked.current) return;
    const request = generation.current;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api.request({
        type: 'companion.figures.save', companionId: id, revision: draft.revision,
        summary: draft.summary.trim(), visual: draft.visual.trim(),
        figures: draft.figures.map((entry, index) => ({ ...entry, label: labels[index]! })),
      });
      if (generation.current !== request) return;
      if (!result.ok || !result.figures) throw Error(result.error || (zh ? '保存未确认，请重试。' : 'Save not confirmed. Try again.'));
      setSaved(result.figures);
      setDraft(result.figures);
      setNotice(zh ? '形象设定已保存' : 'Character reference saved');
      onSaved?.();
    } catch (reason) {
      if (generation.current === request) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      locked.current = false;
      if (generation.current === request) setBusy(false);
    }
  }

  return <section className="bot-sheet-page bot-sheet-references bot-figures" aria-label={title}
    aria-busy={busy || (!draft && !error)}>
    <h4>{title}</h4>
    {!draft && !error && <p role="status">{zh ? '正在读取形象设定…' : 'Loading character reference…'}</p>}
    {draft && <>
      <p>{zh ? '其他伙伴可以查看这里的文字和图片。形象设定需单独保存。' :
        'Other companions can see this text and artwork. Save these changes separately.'}</p>
      <div className="bot-figure-fields">
        {([
          ['summary', zh ? '公开简介' : 'Public bio', zh ? '介绍一下身份、性格和兴趣' : 'Describe their background, personality and interests'],
          ['visual', zh ? '外貌描述' : 'Appearance', zh ? '写下发色、衣着或其他辨识特征' : 'Describe hair, clothing or distinguishing features'],
        ] as const).map(([name, label, placeholder]) =>
          <BotTextField key={name} name={name} value={draft[name]} placeholder={placeholder}
            label={<>{label}<small aria-hidden="true">{draft[name].length} / {profileTextLimit}</small></>}
            disabled={busy} maxLength={profileTextLimit} rows={4}
            onChange={e => edit({ ...draft, [name]: e.target.value })} />)}
      </div>
      <div className="bot-figure-heading">
        <h4>{zh ? '参考形象' : 'Reference images'} <small>{draft.figures.length} / {maximum}</small></h4>
        <button type="button" disabled={busy || draft.figures.length >= maximum} onClick={() => pick()}>
          <BotIcon name="plus" />{zh ? '添加形象' : 'Add images'}
        </button>
        <input hidden type="file" ref={file} accept={mediaTypes.join(',')} multiple disabled={busy}
          aria-label={zh ? '选择形象图' : 'Choose reference images'}
          onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            void add(files);
          }} />
      </div>
      <p>{zh ? 'PNG、JPEG 或 WebP，每张不超过 2 MiB。点缩略图查看大图。' :
        'PNG, JPEG or WebP up to 2 MiB each. Select a thumbnail to enlarge it.'}</p>
      {draft.figures.map((figure, i) => {
        const label = figure.label || (zh ? '形象 ' : 'Reference ') + (i + 1);
        return <div key={i} className="bot-figure-row">
          <button className="bot-figure-thumbnail" type="button" aria-expanded={preview === i}
            aria-label={(zh ? '预览 ' : 'Preview ') + label} onClick={() => setPreview(preview === i ? undefined : i)}>
            <img alt="" src={figure.image} decoding="async" loading="lazy" />
          </button>
          <input value={figure.label} disabled={busy} maxLength={40}
            aria-label={(zh ? '形象名称 ' : 'Image name ') + (i + 1)}
            onKeyDown={event => {
              // Enter in an image label must never submit the separate companion rename.
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void save();
              }
            }}
            onChange={event => edit({ ...draft, figures: draft.figures.map((entry, index) =>
              index === i ? { ...entry, label: event.target.value } : entry) })} />
          <button type="button" disabled={busy} aria-label={(zh ? '更换 ' : 'Replace ') + label} onClick={() => pick(i)}>{zh ? '更换' : 'Replace'}</button>
          <button type="button" disabled={busy} aria-label={(zh ? '移除 ' : 'Remove ') + label} onClick={() => {
            setPreview(undefined);
            edit({ ...draft, figures: draft.figures.filter((_, index) => index !== i) });
          }}>{zh ? '移除' : 'Remove'}</button>
          {preview === i && <img className="bot-figure-preview" alt={companion.name + ' · ' + label} src={figure.image} decoding="async" />}
        </div>;
      })}
    </>}
    {(validation || error) && <p className="bot-error" role="alert">{validation || error}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && !draft && <button type="button" onClick={() => { setError(''); setReload(n => n + 1); }}>
      {zh ? '重新读取' : 'Reload'}</button>}
    {draft && <div className="bot-figure-actions">
      {dirty && saved && <button type="button" disabled={busy} onClick={() => { edit(saved); setPreview(undefined); }}>
        {zh ? '放弃修改' : 'Discard changes'}</button>}
      <button type="button" className="bot-editor-primary" disabled={!dirty || !!validation || busy} onClick={() => void save()}>
        {zh ? '保存形象设定' : 'Save character reference'}</button>
    </div>}
  </section>;
}
