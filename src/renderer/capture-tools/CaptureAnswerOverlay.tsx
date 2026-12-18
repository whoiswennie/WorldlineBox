import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Icon, type IconName } from '../Icons';
import { useLocale } from '../i18n';
import { screenshotMessages } from '../browser/screenshot/messages';
import type { ScreenshotAIState, ScreenshotAsk, ScreenshotMessage } from '../browser/screenshot/types';
import { DeferredCaptureAnswer } from './DeferredCaptureAnswer';
import './capture-answer-overlay.css';

export type VisualQuestion = Omit<ScreenshotAsk, 'dataUrl'>;
type Props = {
  ai:ScreenshotAIState; open:boolean; hide():void; ask(input:VisualQuestion):Promise<string>;
  initialTask?:'ocr'|'translate'|'screenshot'|'recording'; style?:CSSProperties;
  panel?:RefObject<HTMLElement|null>; controller?:RefObject<AbortController|undefined>;
  onOpenLink?(url:string):void; onCopy?(text:string):Promise<void>;
};

function Action({label,icon,disabled,click}:{label:string;icon:IconName;disabled?:boolean;click():void}) {
  return <button type="button" title={label} aria-label={label} disabled={disabled} onClick={click}><Icon name={icon} size={16} /></button>;
}

export function CaptureAnswerOverlay({ai,open,hide,ask,initialTask,style,panel,controller,onOpenLink,onCopy}:Props) {
  const {locale} = useLocale(), zh = locale === 'zh-CN', words = screenshotMessages[locale];
  const video = initialTask === 'recording';
  const localPanel = useRef<HTMLElement>(null), localController = useRef<AbortController>(undefined);
  const surface = panel ?? localPanel, pending = controller ?? localController;
  const input = useRef<HTMLTextAreaElement>(null), answer = useRef<HTMLDivElement>(null);
  const ocr = zh ? '请提取这张截图中的全部文字，保留原有段落与表格结构。' : 'Extract all text in this screenshot, preserving paragraphs and table structure.';
  const translate = zh ? '请将这张截图中的文字翻译为中文，保留原文的段落顺序。' : 'Translate the text in this screenshot into English, preserving paragraph order.';
  const summary = video ? zh ? '请按时间顺序总结录屏中的主要操作和结果。' : 'Summarize the main actions and results in time order.'
    : zh ? '请简要总结这张截图的重点。' : 'Summarize the key points in this screenshot.';
  const [prompt,setPrompt] = useState(initialTask === 'ocr' ? ocr : initialTask === 'translate' ? translate : '');
  const [messages,setMessages] = useState<ScreenshotMessage[]>([]);
  const [question,setQuestion] = useState(''), [stream,setStream] = useState('');
  const [error,setError] = useState(''), [copied,setCopied] = useState(false);
  const [page,setPage] = useState(0), [waiting,setWaiting] = useState(false);
  const [position,setPosition] = useState<{left:number;bottom:number}>();
  const drag = useRef<{dx:number;dy:number} | null>(null);
  const count = messages.length / 2, asking = !!question;
  const text = asking ? stream : messages[page*2+1]?.content;
  const disabled = !ai.configured ? words.chatUnavailable : ai.visionSupported === false ? ai.reason || words.chatNoVision : '';
  const placeholder = video ? zh ? '关于这段录屏，想问什么？' : 'Ask about this recording' : words.chatPrompt;
  useEffect(() => () => { pending.current?.abort(); pending.current = undefined; }, [pending]);
  useEffect(() => {
    if (!asking || stream) return;
    const timer = window.setTimeout(() => setWaiting(true), 1250);
    return () => window.clearTimeout(timer);
  }, [asking,stream]);
  useLayoutEffect(() => {
    const node = input.current;
    if (!node || !open || asking) return;
    node.style.height = 'auto';
    node.style.height = Math.min(128, Math.max(22,node.scrollHeight))+'px';
    node.style.overflowY = node.scrollHeight > 128 ? 'auto' : 'hidden';
  }, [prompt,open,asking,count]);
  useEffect(() => { if (open && !asking) input.current?.focus({preventScroll:true}); }, [open,asking]);
  useLayoutEffect(() => {
    const node = surface.current;
    if (!open || !node || !position) return;
    const observer = new ResizeObserver(() => {
      const max = Math.max(12, window.innerHeight-node.offsetHeight-12);
      setPosition(current => current && current.bottom > max ? {...current,bottom:max} : current);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [surface,open,position]);
  useEffect(() => {
    const reset = () => setPosition(undefined);
    window.addEventListener('resize',reset);
    return () => window.removeEventListener('resize',reset);
  }, []);
  useLayoutEffect(() => {
    if (answer.current) answer.current.scrollTop = 0;
  }, [page,question]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false),1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  function stop() {
    pending.current?.abort(); pending.current = undefined;
    setPrompt(question); setQuestion(''); setStream('');
  }
  async function send() {
    const value = prompt.trim();
    if (!value || disabled || pending.current) return;
    if (value.length > 4000 || count >= 20) { setError(count >= 20 ? words.questionLimit : words.questionTooLong); return; }
    const active = new AbortController(), next:ScreenshotMessage[] = [...messages,{role:'user',content:value}];
    pending.current = active;
    setQuestion(value); setCopied(false); setPrompt(''); setError(''); setWaiting(false); setStream('');
    try {
      const response = (await ask({messages:next,signal:active.signal,onUpdate:({text}) => {
        if (pending.current === active && !active.signal.aborted) setStream(text);
      }})).trim();
      if (active.signal.aborted) return;
      if (!response) throw Error(words.emptyAnswer);
      setMessages([...next,{role:'assistant',content:response}]); setPage(count);
    } catch (cause) {
      if (!active.signal.aborted) { setError(cause instanceof Error ? cause.message : String(cause)); setPrompt(value); }
    } finally {
      if (pending.current === active) { pending.current = undefined; setQuestion(''); setStream(''); }
    }
  }
  async function copy() {
    if (!text) return;
    try {
      if (onCopy) await onCopy(text); else await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch { setError(zh ? '复制失败，请选中文字后复制。' : 'Copy failed. Select the text to copy it.'); }
  }
  function shortcut(icon:IconName,label:string,value:string) {
    return <button type="button" disabled={!!disabled} onClick={() => { setPrompt(value); input.current?.focus(); }}><Icon name={icon} size={14} />{label}</button>;
  }
  if (!open) return null;
  const hint = video ? zh ? '发送时仅提交录屏的抽样画面，不含音频。' : 'Only sampled frames are sent, without audio.' : words.chatHint;
  const status = waiting ? zh ? '思考中' : 'Thinking' : video ? zh ? '正在提取画面' : 'Sampling frames' : zh ? '正在读取画面' : 'Reading image';
  return <aside ref={surface} className={'capture-answer-overlay '+(video ? 'is-recording' : 'desktop-screenshot-chat')}
    data-screenshot-ui aria-label={video ? zh ? '录屏问答' : 'Recording Q&A' : words.chat}
    style={position ? {left:position.left,bottom:position.bottom,transform:'none'} : style}>
    {text && <div className="capture-answer-output">
      <div className="screenshot-chat-messages" ref={answer} aria-live="polite" aria-busy={asking}>
        <article className={'is-assistant'+(asking ? ' is-streaming' : '')}>
          <DeferredCaptureAnswer text={text} onOpenLink={onOpenLink} />
        </article>
      </div>
    </div>}
    <form className="screenshot-chat-composer" data-compact={asking || count>0} data-asking={asking} onSubmit={event => { event.preventDefault(); void send(); }}>
      <div className="capture-answer-row">
        <span className="capture-answer-grip" title={(zh ? '拖动问答位置' : 'Drag to move')+' · '+ai.model+'\n'+hint}
          onPointerDown={event => {
            if (event.button !== 0 || !surface.current) return;
            const bounds = surface.current.getBoundingClientRect();
            drag.current = {dx:event.clientX-bounds.left,dy:bounds.bottom-event.clientY};
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onLostPointerCapture={() => { drag.current = null; }}
          onPointerMove={event => {
            const node = surface.current;
            if (!node || !drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            setPosition({left:Math.max(12,Math.min(window.innerWidth-node.offsetWidth-12,event.clientX-drag.current.dx)),
              bottom:Math.max(12,Math.min(window.innerHeight-node.offsetHeight-12,window.innerHeight-event.clientY-drag.current.dy))});
          }}><Icon name="sparkles" size={19} /></span>
        {asking && <div className="capture-answer-wait" role="status"><i/><i/><i/><span>{stream ? zh ? '正在回答' : 'Writing' : status}</span></div>}
        <textarea ref={input} aria-label={placeholder} hidden={asking} placeholder={count ? zh ? '继续追问…' : 'Ask a follow-up…' : placeholder} value={prompt} disabled={asking || !!disabled}
          rows={1} maxLength={4000} onChange={event => setPrompt(event.target.value)}
          onKeyDown={event => { if (event.key==='Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        {asking ? <Action label={words.stop} icon="stop" click={stop} /> :
          <button type="submit" className="is-primary" aria-label={words.ask} title={words.ask} disabled={!prompt.trim() || !!disabled}><Icon name="send" size={16}/></button>}
      </div>
      {(disabled || error) && <p role="alert">{disabled || error}</p>}
      <div className="capture-answer-actions">
        {!asking && !count && <>
          {!video && shortcut('scan-text',zh ? '提取文字' : 'Extract text',ocr)}
          {!video && shortcut('languages',zh ? '翻译文字' : 'Translate text',translate)}
          {shortcut('sparkles',video ? zh ? '总结录屏' : 'Summarize recording' : zh ? '总结' : 'Summarize',summary)}
        </>}
        {!asking && count > 0 && <>
          {count > 1 && <>
            <Action label={zh ? '上一条回答' : 'Previous answer'} icon="chevron-left" disabled={!page} click={() => { setPage(page-1); setCopied(false); }} />
            <small>{page+1} / {count}</small>
            <Action label={zh ? '下一条回答' : 'Next answer'} icon="chevron-right" disabled={page===count-1} click={() => { setPage(page+1); setCopied(false); }} />
          </>}
          <Action label={copied ? words.copied : zh ? '复制回答' : 'Copy answer'} icon={copied?'check':'copy'} click={() => void copy()} />
          <Action label={words.clearChat} icon="trash" click={() => { setMessages([]); setPage(0); setError(''); }} />
        </>}
        {!asking && !count && <span className="capture-answer-context" title={hint}>{video ? zh ? '抽帧 · 无音频' : 'Frames only' : ai.model}</span>}
        <Action label={zh ? '收起问答' : 'Hide Q&A'} icon="close" click={hide}/>
      </div>
    </form>
  </aside>;
}
