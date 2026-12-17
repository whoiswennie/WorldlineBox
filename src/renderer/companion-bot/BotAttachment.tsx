import { useBotCallDocument } from './call-pet';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ContextMenuItem, ContextMenuSection, LocalContextMenu } from '../context-menu';
import type { BotMediaRef, WorldlineBoxBotMediaApi } from '../../shared/companion-bot-media';
import { BOT_MEDIA_AUTOMATIC_IMAGE_LIMITS, botMediaRequestSchema } from '../../shared/companion-bot-media';
import { BotIcon } from './BotIcon';
import { BotMediaPreview } from './BotMediaPreview';
import { formatBotFileSize } from './media-presentation';
import { botAttachmentDetails, type BotAttachmentKind } from './attachment-presentation';
import './bot-attachment.css';
import { BotVoiceMessage } from './BotVoiceMessage';
export { formatBotFileSize } from './media-presentation';

export interface BotAttachmentProps { media: BotMediaRef; api?: WorldlineBoxBotMediaApi; conversationId: string; locale: 'zh-CN' | 'en'; onOpenUrl?(url: string): void; variant?: 'row' | 'tile' | 'list' }
export function AttachmentKindIcon({ kind }: { kind: BotAttachmentKind | 'bundle' }) {
  const paths = { image: 'M3 5h18v14H3zM3 15l5-5 5 5 3-3 5 5M15 9h.01', video: 'M3 5h18v14H3zM10 9l6 3-6 3z',
    audio: 'M9 18V5l12-2v13M9 8l12-2M9 18a3 3 0 1 1-3-3c2 0 3 1 3 3M21 16a3 3 0 1 1-3-3c2 0 3 1 3 3',
    text: 'M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h6', file: 'M5 3h10l4 4v14H5zM14 3v5h5', bundle: 'M3 7V5h6l2 2h10v13H3zM3 10h18' };
  return <svg className="bot-attachment-kind-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind === 'office' || kind === 'pdf' ? 'text' : kind]} /></svg>;
}
export function BotAttachment({ media, api, conversationId, locale, onOpenUrl, variant = 'row' }: BotAttachmentProps) {
  const zh = locale === 'zh-CN', [preview, setPreview] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; x: number; y: number }>();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const { name, kind, canPreview, policy, extension, imageUrl } = botAttachmentDetails(media, !!api);
  const eligibility = policy.previewEligibility;
  const [requestedImage, setRequestedImage] = useState('');
  const [failedImage, setFailedImage] = useState('');
  const [zoomedImage, setZoomedImage] = useState('');
  const surface = useBotCallDocument();
  const player = useRef<HTMLMediaElement | null>(null), [playbackFailed, setPlaybackFailed] = useState(false);
  const assignPlayer=useCallback((element:HTMLMediaElement|null)=>{if(player.current&&player.current!==element)player.current.pause();player.current=element;},[]);
  const voice = variant === 'row' && !!media.voice && media.mimeType === 'audio/wav';
  const inline = variant === 'row' && !voice && media.kind !== 'sticker' && eligibility === 'inline' && ['image', 'audio', 'video'].includes(kind);
  const openPreview = () => { setError(''); player.current?.pause(); setPreview(true); };
  const enlarge = <button type="button" className="bot-attachment-enlarge" onClick={openPreview}>{zh ? '大窗查看' : 'Open viewer'}<BotIcon name="external" /></button>;
  const play = (current: HTMLMediaElement) => { for (const other of surface.querySelectorAll<HTMLMediaElement>('[data-bot-attachment-player]')) if (other !== current) other.pause(); };
  const closePreview = useCallback(() => setPreview(false), []);
  const tile = variant === 'tile', sticker = variant === 'row' && media.kind === 'sticker' && kind === 'image' && eligibility === 'inline';
  const typeLabel = kind === 'image' ? zh ? '图片' : 'Image' : kind === 'video' ? zh ? '视频' : 'Video' : kind === 'audio' ? zh ? '音频' : 'Audio' : extension;
  const thumbnail = canPreview && kind === 'image' && !thumbnailFailed ? media.previewUrl : undefined;
  const automaticStickerUrl = media.size <= 4 * 1024 * 1024 ? imageUrl : thumbnail;
  // A legacy thumbnail also records that the importer successfully inspected the source.
  const safeDimensions = media.width && media.height
    ? media.width * media.height <= BOT_MEDIA_AUTOMATIC_IMAGE_LIMITS.pixels : !!media.previewUrl;
  const loadPicture = canPreview && kind === 'image' && (requestedImage === imageUrl ||
    media.size <= BOT_MEDIA_AUTOMATIC_IMAGE_LIMITS.bytes && safeDimensions);
  const showPicture = loadPicture && failedImage !== imageUrl;
  const showDetailCover = tile && media.kind !== 'sticker' && showPicture;
  const coverUrl = showDetailCover ? imageUrl : thumbnail;
  const zoomed = zoomedImage === imageUrl;
  const perform = async (operation: 'attachment.save' | 'attachment.open' | 'attachment.reveal' | 'attachment.copy') => {
    if (!api || busy) return;
    setBusy(true);
    setError('');
    setCopied(false);
    const request = { type: operation, conversationId, id: media.id };
    const failure = zh ? '操作失败，请重试。' : 'The operation failed. Try again.';
    try {
      const result = await api.request(request);
      if (!result.ok) {
        // A hot-reloaded renderer can be newer than the still-running main process.
        const outdated = result.error === '附件请求格式不正确。' && botMediaRequestSchema.safeParse(request).success;
        setError(outdated ? (zh ? '附件功能已更新，请完全退出并重新打开盒子。' : 'Restart WorldlineBox to load the updated attachment actions.') : result.error ?? failure);
      } else if (operation === 'attachment.copy' && !result.cancelled) setCopied(true);
    } catch { setError(failure); } finally { setBusy(false); }
  };
  const showMenu = (event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) => {
    if ('key' in event && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    // The viewer and menu are React portals. Their events also bubble through this card.
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) || (!canPreview && !api)) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const anchor = event.target.closest<HTMLElement>('button,video,audio') ?? event.currentTarget.querySelector('button') ?? event.currentTarget;
    const rect = anchor.getBoundingClientRect();
    setMenu('clientX' in event ? { anchor, x: event.clientX, y: event.clientY } : { anchor, x: rect.left + 12, y: rect.bottom });
  };
  return <div className={`bot-attachment ${voice ? 'is-voice' : sticker ? 'is-sticker' : tile ? 'bot-attachment-tile' : 'bot-attachment-card'}${inline ? ' has-inline-preview' : ''}`} data-media-kind={kind}
    onContextMenu={showMenu} onKeyDown={showMenu}>
    {voice ? <BotVoiceMessage media={media} conversationId={conversationId} locale={locale} />
      : sticker ? <button className="bot-attachment-image" type="button" title={media.name} aria-label={zh ? `预览 ${media.name}` : `Preview ${media.name}`} onClick={openPreview}>{automaticStickerUrl ? <img alt={media.name} src={automaticStickerUrl} loading="lazy" draggable={false} /> : <span className="bot-sticker-open-original"><AttachmentKindIcon kind="image" /><small>{zh ? '点击查看表情' : 'Open sticker'}</small></span>}</button>
      : <><button className="bot-attachment-main" type="button" title={name} disabled={busy || !canPreview && !api} aria-label={zh ? `${canPreview ? '打开预览' : '系统打开'} ${name}` : `${canPreview ? 'Preview' : 'Open'} ${name}`} onClick={() => canPreview ? openPreview() : void perform('attachment.open')}>
        <span className="bot-attachment-cover">{coverUrl ? <img alt="" src={coverUrl} loading="lazy" decoding="async" onError={() => showDetailCover ? setFailedImage(imageUrl) : setThumbnailFailed(true)} /> : <><AttachmentKindIcon kind={kind} /><small>{kind === 'audio' ? 'AUDIO' : kind === 'video' ? 'VIDEO' : extension}</small></>}</span>
        <span className="bot-attachment-meta"><strong title={name}>{name}</strong><span>{typeLabel} · {formatBotFileSize(media.size)}</span>{eligibility === 'external-only' && <em>{zh ? '超过 200 MiB · 系统打开' : 'Over 200 MiB · System app'}</em>}</span>
        {!tile && <span className="bot-attachment-open-hint">{canPreview ? zh ? '预览' : 'Preview' : zh ? '打开' : 'Open'}<BotIcon name="chevron-right" /></span>}
      </button>{!tile && <footer className="bot-attachment-actions">{api && <><button className="bot-file-save" type="button" disabled={busy} title={zh ? '保存' : 'Save'} aria-label={`${zh ? '保存' : 'Save'} ${name}`} onClick={() => void perform('attachment.save')}><BotIcon name="download" /><span className="bot-attachment-action-label">{zh ? '保存' : 'Save'}</span></button><button className="bot-file-open" type="button" disabled={busy} title={zh ? '系统打开' : 'System app'} aria-label={`${zh ? '系统打开' : 'System app'} ${name}`} onClick={() => void perform('attachment.open')}><BotIcon name="external" /><span className="bot-attachment-action-label">{zh ? '系统打开' : 'System app'}</span></button></>}</footer>}</>}
    {inline && <div className="bot-attachment-inline-preview">
      {kind === 'image' && (showPicture ? <div className="bot-attachment-picture-scroll" data-zoomed={zoomed}>
        <button type="button" className="bot-attachment-inline-picture" aria-label={zh ? `放大查看 ${name}` : `Enlarge ${name}`} onClick={openPreview}>
          <img src={imageUrl} alt={name} width={media.width} height={media.height} loading="lazy" decoding="async" onError={() => setFailedImage(imageUrl)} />
        </button>
      </div> : failedImage === imageUrl
        ? <small role="status">{zh ? '此图片无法显示，可用系统应用打开原文件。' : 'Use your system app to view this image.'}</small>
        : <button className="bot-attachment-load-picture" type="button" onClick={() => setRequestedImage(imageUrl)}>{zh ? '在消息中显示图片' : 'Show image in message'}</button>)}
      {kind === 'video' && !playbackFailed && !preview && <video ref={assignPlayer} data-bot-attachment-player controls playsInline preload="none" src={media.url} aria-label={name} onPlay={event => play(event.currentTarget)} onError={() => setPlaybackFailed(true)} />}
      {kind === 'audio' && !playbackFailed && !preview && <audio ref={assignPlayer} data-bot-attachment-player controls preload="none" src={media.url} aria-label={name} onPlay={event => play(event.currentTarget)} onError={() => setPlaybackFailed(true)} />}
      {playbackFailed && <small role="status">{zh ? '此格式无法直接播放，可用系统应用打开。' : 'Use your system app to play this format.'}</small>}
      {kind === 'audio'
        ? <BotVoiceMessage key={media.id} media={media} conversationId={conversationId} locale={locale} transcriptOnly trailingAction={enlarge} />
        : <div className="bot-attachment-view-actions">{kind === 'image' && showPicture &&
          <button className="bot-attachment-enlarge" type="button" aria-pressed={zoomed} onClick={() => setZoomedImage(zoomed ? '' : imageUrl)}>{zoomed ? zh ? '适应宽度' : 'Fit to view' : zh ? '原始大小' : 'Actual size'}</button>}{enlarge}</div>}
    </div>}
    {menu && <LocalContextMenu position={menu} anchor={menu.anchor} label={name} onClose={() => setMenu(undefined)}
      container={menu.anchor.closest('.bot-attachment-explorer-backdrop')}>
      <div className="context-menu-selection-summary context-menu-subject bot-attachment-menu-name" title={name}>{name}</div>
      <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name="search" />} label={zh ? '在盒子中预览' : 'Preview in WorldlineBox'} disabled={!canPreview}
          disabledReason={eligibility === 'external-only' ? (zh ? '附件超过预览大小限制' : 'File exceeds the preview limit') : (zh ? '此文件暂不支持预览' : 'Preview unavailable')}
          onAction={() => {
            if (voice) menu.anchor.closest('.bot-attachment')?.querySelector('audio')?.pause();
            menu.anchor.focus({ preventScroll: true });
            openPreview();
          }} />
        {api && <ContextMenuItem icon={<BotIcon name="external" />} label={zh ? '用系统默认应用打开' : 'Open with default app'} onAction={() => void perform('attachment.open')} />}
        {api && <ContextMenuItem icon={<BotIcon name="folder" />} label={zh ? '打开所在文件夹' : 'Show in folder'} onAction={() => void perform('attachment.reveal')} />}
      </ContextMenuSection>
      {api && <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name="copy" />} label={zh ? '复制文件' : 'Copy file'} onAction={() => void perform('attachment.copy')} />
        <ContextMenuItem icon={<BotIcon name="download" />} label={zh ? '另存为…' : 'Save as…'} onAction={() => void perform('attachment.save')} />
      </ContextMenuSection>}
    </LocalContextMenu>}
    {copied && !preview && <small className="bot-attachment-copied" role="status"><BotIcon name="check" />{zh ? '已复制文件' : 'File copied'}</small>}
    {error && !preview && <small className="bot-attachment-action-error" role="alert">{error}</small>}
    {preview && kind !== 'file' && <BotMediaPreview media={media} api={api} conversationId={conversationId} locale={locale} kind={kind} imageUrl={imageUrl} onClose={closePreview} onOpenUrl={onOpenUrl} busy={busy} actionError={error} onSave={api ? () => perform('attachment.save') : undefined} onSystemOpen={api ? () => perform('attachment.open') : undefined} />}
  </div>;
}
