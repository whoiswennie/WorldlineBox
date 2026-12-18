import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { CAPTURE_VIDEO_LIMIT_SECONDS, RECORDING_CHAPTER_MS, type RecordingTranscriptState, type WorldlineBoxCaptureToolsApi } from '../../shared/capture-tools';
import { Button } from '../ui';
import { useCaptureWords } from './messages';
import { recordingClock } from './recording-media';

function milliseconds(value: string) {
  const [hours, minutes, seconds] = value.split(':').map(Number);
  return Math.round((hours! * 3600 + minutes! * 60 + seconds!) * 1000);
}

function captions(text: string) {
  return [...text.matchAll(/^\[(\d\d:\d\d:\d\d\.\d{3}) – (\d\d:\d\d:\d\d\.\d{3})\] (.+)$/gmu)]
    .map(([, from, to, line]) => ({ start: milliseconds(from!), end: milliseconds(to!), label: from!, line }));
}

export function RecordingTranscriptView({ api, id, transcript, player, duration, reveal, onSeek }: {
  api: WorldlineBoxCaptureToolsApi; id: string; transcript: RecordingTranscriptState;
  player: RefObject<HTMLVideoElement | null>; duration: number; reveal(file: string): void; onSeek(ms: number): void;
}) {
  const words = useCaptureWords();
  const [position, setPosition] = useState(0);
  const [page, setPage] = useState<{ chapter: number; text?: string; error?: string }>();
  const list = useRef<HTMLDivElement>(null);
  // AAC padding can make a recording a few milliseconds longer than its
  // last chapter. Once complete, the audio sample count is authoritative.
  const end = transcript.status === 'live' ? Math.max(duration, transcript.processedMs) : transcript.processedMs;
  const count = Math.max(1, Math.ceil(Math.min(end, (CAPTURE_VIDEO_LIMIT_SECONDS + 10) * 1000) / RECORDING_CHAPTER_MS));
  const chapter = Math.min(count - 1, Math.floor(position / RECORDING_CHAPTER_MS));
  const text = page?.chapter === chapter ? page.text : undefined;
  const rows = useMemo(() => captions(text ?? ''), [text]);
  const current = rows.findIndex(row => position >= row.start && position < row.end);
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const update = () => setPosition(Math.round(video.currentTime * 1000));
    update();
    video.addEventListener('timeupdate', update);
    return () => video.removeEventListener('timeupdate', update);
  }, [player]);
  const revision = transcript.processedMs >= (chapter + 1) * RECORDING_CHAPTER_MS ? -1 : transcript.lines;
  useEffect(() => {
    let alive = true;
    void api.request({ type: 'recording.transcript', id, chapter }).then(result => {
      if (alive) setPage(result.ok ? { chapter, text: result.text ?? '' } : { chapter, error: result.error });
    }).catch(() => { if (alive) setPage({ chapter, error: words.failed }); });
    return () => { alive = false; };
  }, [api, id, chapter, revision, words.failed]);
  useEffect(() => {
    if (current >= 0) list.current?.children[current]?.scrollIntoView?.({ block: 'nearest' });
  }, [current, chapter]);
  function seek(ms: number) {
    onSeek(ms);
    setPosition(ms);
  }
  const status = transcript.status === 'live' ? words.transcribing + ' · ' + recordingClock(transcript.processedMs)
    : transcript.status === 'saved' ? words.transcriptReady : transcript.status === 'empty' ? words.transcriptEmpty : words.transcriptFailed;
  return <aside className="capture-transcript" aria-label={words.transcript}>
    <div className="capture-transcript-header">
      <strong>{words.transcript}</strong>
      <select aria-label={words.chapter} value={chapter} onChange={event => seek(Number(event.target.value) * RECORDING_CHAPTER_MS)}>
        {Array.from({ length: count }, (_, i) => <option key={i} value={i}>{words.chapter} {i + 1} · {recordingClock(i * RECORDING_CHAPTER_MS)}</option>)}
      </select>
    </div>
    <div className="capture-transcript-lines" key={chapter} ref={list}>
      {rows.map((row, i) => <button key={row.start} type="button" aria-current={i === current ? 'time' : undefined} onClick={() => seek(row.start)}>
        <time>{row.label}</time>{row.line}
      </button>)}
      {!rows.length && <p>{page?.chapter === chapter && page.error || (text === undefined ? '…' : words.emptyChapter)}</p>}
    </div>
    <div className="capture-transcript-files">
      <span role="status">{status}</span>
      {transcript.textPath && <Button size="sm" variant="quiet" title={words.showText} aria-label={words.showText} onClick={() => reveal(transcript.textPath!)}>TXT</Button>}
      {transcript.subtitlePath && <Button size="sm" variant="quiet" title={words.showSubtitles} aria-label={words.showSubtitles} onClick={() => reveal(transcript.subtitlePath!)}>SRT</Button>}
    </div>
  </aside>;
}
