import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';
import './bot-observation-media-viewer.css';

export interface ObservationMediaItem {
  key: string;
  id: string;
  label: string;
  stamp: string;
}
interface Props {
  api: WorldlineBoxBotApi;
  conversationId: string;
  companionId: string;
  day: string;
  zh: boolean;
  items: ObservationMediaItem[];
  index: number;
  select(key: string): void;
  close(): void;
}

export function BotObservationMediaViewer(props: Props) {
  const modal = useRef<HTMLDialogElement>(null),
    frame = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false),
    [fullscreenError, setFullscreenError] = useState(false);
  const heading = useId();
  useLayoutEffect(() => {
    const dialog = modal.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    dialog.showModal();
    const onChange = () => setFullscreen(!!document.fullscreenElement && dialog.contains(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement && dialog.contains(document.fullscreenElement))
        void document.exitFullscreen().catch(() => {});
      dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  async function toggleFullscreen() {
    setFullscreenError(false);
    try {
      if (fullscreen) await document.exitFullscreen();
      else await frame.current!.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }
  const item = props.items[props.index]!;
  return (
    <dialog
      ref={modal}
      className="obs-viewer"
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        props.close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="obs-viewer-frame" ref={frame}>
        <MediaContent
          key={item.key}
          {...props}
          item={item}
          heading={heading}
          fullscreen={fullscreen}
          fullscreenError={fullscreenError}
          toggleFullscreen={() => void toggleFullscreen()}
        />
      </div>
    </dialog>
  );
}

function MediaContent({
  api,
  conversationId,
  companionId,
  day,
  zh,
  items,
  index,
  item,
  heading,
  select,
  close,
  fullscreen,
  fullscreenError,
  toggleFullscreen,
}: Props & {
  item: ObservationMediaItem;
  heading: string;
  fullscreen: boolean;
  fullscreenError: boolean;
  toggleFullscreen(): void;
}) {
  const [media, setMedia] = useState<{ url: string; video: boolean }>(),
    [error, setError] = useState('');
  const [natural, setNatural] = useState({ width: 0, height: 0 }),
    [area, setArea] = useState({ width: 0, height: 0 });
  const [manualScale, setManualScale] = useState<number | null>(null);
  const surface = useRef<HTMLDivElement>(null),
    closeButton = useRef<HTMLButtonElement>(null);
  const videoRef = useCallback((element: HTMLVideoElement | null) => {
    if (!element || !media?.video) return;
    // React can detach and reattach this same node. Restore the source on every attachment.
    element.src = media.url;
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [media]);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const anchor = useRef<{ x: number; y: number; viewportX: number; viewportY: number } | null>(null);
  const unavailable = zh ? '这份素材已清理或暂不可用。' : 'This media has expired or is unavailable.';
  useEffect(() => {
    let alive = true,
      url: string | undefined;
    void (async () => {
      try {
        const reply = await api.request({
          type: 'presence.learning.media',
          companionId,
          conversationId,
          day,
          id: item.id,
        });
        if (!alive) return;
        const source = reply.presenceMedia;
        if (!reply.ok || !source?.bytes.byteLength || !['image/jpeg', 'video/webm'].includes(source.mimeType))
          throw Error(reply.error || unavailable);
        url = URL.createObjectURL(new Blob([Uint8Array.from(source.bytes)], { type: source.mimeType }));
        setMedia({ url, video: source.mimeType === 'video/webm' });
      } catch (reason) {
        if (alive) setError(reason instanceof Error ? reason.message : unavailable);
      }
    })();
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, conversationId, companionId, day, item.id, unavailable]);
  useLayoutEffect(() => {
    const box = surface.current!;
    const measure = () => {
      const { width, height } = box.getBoundingClientRect();
      setArea({ width, height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  const fit =
    natural.width && area.width && area.height ? Math.min(area.width / natural.width, area.height / natural.height) : 1;
  const scale = manualScale ?? fit;
  const minScale = Math.min(0.1, fit),
    maxScale = Math.max(8, fit);
  function zoom(next: number | null, client?: { clientX: number; clientY: number }) {
    if (!natural.width) return;
    const box = surface.current!;
    const rect = box.getBoundingClientRect();
    const viewportX = client ? client.clientX - rect.left : box.clientWidth / 2;
    const viewportY = client ? client.clientY - rect.top : box.clientHeight / 2;
    const width = natural.width * scale,
      height = natural.height * scale;
    // Preserve the same point under the pointer (or the centre for keyboard zoom).
    anchor.current = {
      x: (box.scrollLeft + viewportX - Math.max(0, (box.clientWidth - width) / 2)) / width,
      y: (box.scrollTop + viewportY - Math.max(0, (box.clientHeight - height) / 2)) / height,
      viewportX,
      viewportY,
    };
    setManualScale(next === null ? null : Math.max(minScale, Math.min(maxScale, next)));
  }
  useLayoutEffect(() => {
    const box = surface.current,
      point = anchor.current;
    if (!box || !point) return;
    box.scrollLeft = point.x * natural.width * scale - point.viewportX;
    box.scrollTop = point.y * natural.height * scale - point.viewportY;
    anchor.current = null;
  }, [manualScale, scale, natural]);
  const onWheel = useEffectEvent((event: WheelEvent) => {
    if ((!event.ctrlKey && !event.metaKey) || !natural.width || !event.deltaY) return;
    event.preventDefault();
    event.stopPropagation();
    zoom(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event);
  });
  useEffect(() => {
    const box = surface.current!;
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, []);
  const canPan =
    !!natural.width &&
    manualScale !== null &&
    (natural.width * scale > area.width + 1 || natural.height * scale > area.height + 1);
  const previous = items[index - 1],
    next = items[index + 1];
  function keyboard(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLVideoElement) return;
    const box = surface.current!;
    switch (e.key) {
      case '+':
      case '=':
        zoom(scale * 1.25);
        break;
      case '-':
        zoom(scale / 1.25);
        break;
      case '0':
        zoom(null);
        break;
      case '1':
        zoom(1);
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (canPan) box.scrollLeft += e.key === 'ArrowLeft' ? -80 : 80;
        else {
          const sibling = e.key === 'ArrowLeft' ? previous : next;
          if (sibling) select(sibling.key);
        }
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        if (!canPan) return;
        box.scrollTop += e.key === 'ArrowUp' ? -80 : 80;
        break;
      case 'PageUp':
      case 'PageDown': {
        const sibling = e.key === 'PageUp' ? previous : next;
        if (sibling) select(sibling.key);
        break;
      }
      default:
        return;
    }
    e.preventDefault();
  }
  const prevLabel = zh ? '上一份素材' : 'Previous media',
    nextLabel = zh ? '下一份素材' : 'Next media';
  const fitLabel = zh ? '适应窗口' : 'Fit to window',
    originalLabel = zh ? '原始尺寸' : 'Actual size';
  const sizes = natural.width
    ? { width: Math.max(1, Math.floor(natural.width * scale)), height: Math.max(1, Math.floor(natural.height * scale)) }
    : undefined;
  const readSize = (width: number, height: number) => {
    if (width && height) setNatural({ width, height });
  };
  const failDecode = () => setError(zh ? '无法解码这份素材。' : 'This media could not be decoded.');
  return (
    <div className="obs-viewer-layout" onKeyDown={keyboard}>
      <div className="obs-viewer-bar">
        <div className="obs-viewer-caption">
          <h3 id={heading}>{item.label}</h3>
          <time>
            {day} · {item.stamp}
          </time>
        </div>
        {items.length > 1 && (
          <div className="obs-viewer-paging">
            <button
              type="button"
              aria-label={prevLabel}
              title={prevLabel + ' (PgUp)'}
              disabled={!previous}
              onClick={() => previous && select(previous.key)}
            >
              <BotIcon name="chevron-left" />
            </button>
            <span>
              {index + 1} / {items.length}
            </span>
            <button
              type="button"
              aria-label={nextLabel}
              title={nextLabel + ' (PgDn)'}
              disabled={!next}
              onClick={() => next && select(next.key)}
            >
              <BotIcon name="chevron-right" />
            </button>
          </div>
        )}
        <button type="button" className="obs-viewer-full" aria-pressed={fullscreen} onClick={toggleFullscreen}>
          <BotIcon name="workbench" />
          {fullscreen ? (zh ? '退出全屏' : 'Exit fullscreen') : zh ? '全屏' : 'Fullscreen'}
        </button>
        <button
          type="button"
          ref={closeButton}
          aria-label={zh ? '关闭素材预览' : 'Close media preview'}
          title="Esc"
          onClick={close}
        >
          <BotIcon name="close" />
        </button>
      </div>
      <div
        className="obs-viewer-surface"
        ref={surface}
        data-fit={manualScale === null}
        data-pan={canPan && !media?.video}
        onPointerDown={(e) => {
          if (
            !canPan ||
            media?.video ||
            e.button !== 0 ||
            e.pointerType === 'touch' ||
            !(e.target instanceof HTMLImageElement)
          )
            return;
          const box = e.currentTarget;
          box.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop };
          e.preventDefault();
        }}
        onPointerMove={(e) => {
          const p = drag.current;
          if (p && p.id === e.pointerId) {
            e.currentTarget.scrollLeft = p.left + p.x - e.clientX;
            e.currentTarget.scrollTop = p.top + p.y - e.clientY;
          }
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        {error || !media ? (
          <p role="status">{error || (zh ? '正在读取素材…' : 'Loading media…')}</p>
        ) : (
          <div className="obs-viewer-canvas">
            {media.video ? (
              <video
                ref={videoRef}
                controls
                controlsList="nodownload"
                disablePictureInPicture
                playsInline
                aria-label={item.label}
                preload="auto"
                style={sizes}
                onError={failDecode}
                onLoadedMetadata={(e) => readSize(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
              />
            ) : (
              <img
                src={media.url}
                alt={item.label}
                draggable={false}
                style={sizes}
                onError={failDecode}
                onDoubleClick={(event) => zoom(manualScale === null ? 1 : null, event)}
                onLoad={(e) => readSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
              />
            )}
          </div>
        )}
      </div>
      <div className="obs-viewer-tools">
        {fullscreenError ? (
          <span role="status">{zh ? '当前窗口无法全屏' : 'Fullscreen unavailable'}</span>
        ) : (
          <span>{natural.width ? natural.width + ' × ' + natural.height : ''}</span>
        )}
        <button
          type="button"
          disabled={!sizes}
          aria-pressed={manualScale === null}
          title={fitLabel + ' (0)'}
          onClick={() => zoom(null)}
        >
          {fitLabel}
        </button>
        <button
          type="button"
          disabled={!sizes}
          aria-pressed={manualScale === 1}
          title={originalLabel + ' (1)'}
          onClick={() => zoom(1)}
        >
          {originalLabel}
        </button>
        <div className="obs-viewer-zoom">
          <button
            type="button"
            aria-label={zh ? '缩小' : 'Zoom out'}
            disabled={!sizes || scale <= minScale}
            onClick={() => zoom(scale / 1.25)}
          >
            −
          </button>
          <output aria-label={zh ? '缩放比例' : 'Zoom'}>{sizes ? Math.round(scale * 100) + '%' : '—'}</output>
          <button
            type="button"
            aria-label={zh ? '放大' : 'Zoom in'}
            disabled={!sizes || scale >= maxScale}
            onClick={() => zoom(scale * 1.25)}
          >
            +
          </button>
        </div>
      </div>
    </div>
  );
}
