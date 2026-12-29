import { useLayoutEffect, useRef, useState } from 'react';

export function useMemoryRows(index: number, rowHeight: number, rows: unknown) {
  const viewport = useRef<HTMLDivElement>(null);
  const [window, setWindow] = useState({ first: 0, length: 18 });
  useLayoutEffect(() => {
    const el = viewport.current!;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const first = Math.max(0, Math.floor(el.scrollTop / rowHeight) - 6);
      const length = Math.ceil(el.clientHeight / rowHeight) + 12;
      setWindow(prev => prev.first === first && prev.length === length ? prev : { first, length });
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(queue);
    observer.observe(el);
    el.addEventListener('scroll', queue, { passive: true });
    measure();
    return () => { el.removeEventListener('scroll', queue); observer.disconnect(); cancelAnimationFrame(frame); };
  }, [rowHeight]);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const top = index * rowHeight;
    if (index < 0) el.scrollTop = 0;
    else if (top < el.scrollTop || top + rowHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - (el.clientHeight - rowHeight) / 2);
    }
  }, [index, rows, rowHeight]);
  return { viewport, window };
}
