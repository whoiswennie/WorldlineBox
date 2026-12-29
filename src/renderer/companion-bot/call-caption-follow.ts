import type { SpeechProgress } from './useBotSpeech';

// The provider supplies PCM without word timestamps. Keep one utterance and
// map its audio clock to the original text, including UTF-16 range offsets.
export function captionReading(text: string) {
  const ends = new Float64Array(text.length);
  let total = 0, offset = 0;
  for (const char of text) {
    const weight = char === '\n' ? 300 : /[。！？!?；;]/u.test(char) ? 260
      : /[\s*#_\x60~]/u.test(char) ? 0 : /[a-zA-Z]/u.test(char) ? 75 : 175;
    total += weight;
    for (let unit = 0; unit < char.length; unit++) ends[offset++] = total;
  }
  return {
    hold: 1300 + total,
    offsetAt(elapsed: number, hold: number, speech?: SpeechProgress) {
      // Until the last packet arrives, estimate spoken duration from reading
      // time. Never count synthesis latency, starvation or buffered audio.
      const fraction = speech
        ? speech.playedMs / (speech.durationMs || Math.max(1, total * 1.25))
        : (elapsed - 800) / Math.max(1, hold - 1300);
      const target = Math.max(0, fraction) * total;
      let lo = 0, hi = ends.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ends[mid]! < target) lo = mid + 1; else hi = mid;
      }
      return lo;
    },
  };
}

/** Move by rendered lines only. A wheel, drag or navigation key gives the
 * reader control for the rest of this page, even if more audio arrives. */
export function followCaption(node: HTMLElement, offset: () => number) {
  const view = node.ownerDocument.defaultView, text = node.firstChild;
  if (!view || !text?.textContent || view.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const range = node.ownerDocument.createRange();
  const lineHeight = parseFloat(view.getComputedStyle(node).lineHeight);
  if (!(lineHeight > 0)) return;
  let previous = -1, target = 0;
  const follow = () => {
    const index = offset();
    if (index <= previous) return;
    previous = index;
    range.setStart(text, index);
    range.setEnd(text, index + 1);
    const rect = range.getBoundingClientRect();
    if (!rect.height) return;
    const center = rect.top + rect.height / 2 - node.getBoundingClientRect().top + node.scrollTop;
    const line = Math.floor(center / lineHeight);
    const above = Math.max(0, Math.floor((node.clientHeight / lineHeight - 1) / 2));
    const next = Math.min(node.scrollHeight - node.clientHeight, (line - above) * lineHeight);
    if (next <= target) return;
    target = next;
    node.scrollTo({ top: target, behavior: 'smooth' });
  };
  follow();
  const timer = view.setInterval(follow, 120);
  const stop = () => view.clearInterval(timer);
  const key = (event: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', ' '].includes(event.key)) stop();
  };
  node.addEventListener('wheel', stop, { passive: true });
  node.addEventListener('pointerdown', stop);
  node.addEventListener('keydown', key);
  return () => {
    stop();
    node.removeEventListener('wheel', stop);
    node.removeEventListener('pointerdown', stop);
    node.removeEventListener('keydown', key);
  };
}
