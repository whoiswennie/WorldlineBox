import { useEffect, useId, useRef, useState } from 'react';
import type { BotMessage } from '../../shared/companion-bot';
import { BotAppWorkbenches, type WorkbenchControls } from './BotAppWorkbench';
import { BotVideoCard, type VideoSurface } from './BotVideoCard';
import type { VideoShare } from '../../shared/bilibili';
import type { MusicShare } from '../../shared/music';
import type { WorldlineBoxBotMediaApi } from '../../shared/companion-bot-media';
import { BrowserMarkdown } from '../browser/BrowserMarkdown';
import { AttachmentKindIcon, BotAttachment } from './BotAttachment';
import { BotAttachmentBundle } from './BotAttachmentBundle';
import { botAttachmentCategoryLabel, botAttachmentDetails, botAttachmentSummary, type BotAttachmentCategory } from './attachment-presentation';
import { formatBotFileSize } from './media-presentation';
import './bot-message-body.css';
import { BotExecutionDetails, type BotExecutionAnswer, type BotExecutionContinue } from './BotExecutionDetails';
import {botReplyPresentation} from '../../shared/companion-bot-reply';
import { BotBrowserContextCard } from './BotBrowserContext';
import { BotMusicShareCard } from '../music/BotMusicShareCard';

const ignoreLink = () => undefined;
interface Props { workbench?: WorkbenchControls; statusInTimeline?:boolean; message: BotMessage; streamedText?: string; statusText: string; locale: 'zh-CN' | 'en'; surface?: 'chat' | 'call'; apps?: BotMessage['apps']; musicEnabled?: boolean; videoPlayback?: VideoSurface; mediaApi?: WorldlineBoxBotMediaApi; onOpenUrl?(url: string): void; onOpenBrowserContext?(id: string): void; questionAvailable?: boolean; onOpenQuestion?(id: string): void; onAnswer?: BotExecutionAnswer; onContinue?: BotExecutionContinue }
export function BotMessageBody(props: Props) {
  const workbench = props.workbench && props.message.appSteps?.length ? props.workbench : undefined;
  const original=props.message,pending=['queued','running'].includes(original.status),assistant=original.senderId!=='user';
  const presentation=assistant&&original.parts?.length?botReplyPresentation(original.parts,original.attachments):undefined;
  const message={...original,execution:undefined,parts:undefined,...presentation};
  const execution = original.execution?.question && props.questionAvailable === false
    ? {...original.execution, question:undefined} : original.execution;
  return <>
    {execution&&!props.statusInTimeline&&(pending||!!execution.followup||!!execution.continuation||!!execution.interruption)&&<div className="bot-message-progress" key={original.id}><BotExecutionDetails execution={execution} questionInChat={original.turnEvents?.some(e => e.kind === 'question' && e.id === execution.question?.id)} locale={props.locale} questionSender={original.senderName} onOpenQuestion={props.onOpenQuestion} onOpenUrl={props.onOpenUrl} onAnswer={props.onAnswer} onContinue={props.onContinue}/></div>}
    {workbench && <BotAppWorkbenches {...workbench} message={original} locale={props.locale} apps={props.apps ?? []}
      videoPlayback={props.videoPlayback} musicEnabled={!!props.musicEnabled} onOpenUrl={props.onOpenUrl ?? ignoreLink}
      onOpenBrowserContext={props.onOpenBrowserContext} />}
    <MessageBody key={`${message.conversationId}:${message.id}`} {...props} statusText={props.statusInTimeline || execution?.interruption || execution?.continuation || execution?.followup ? '' : props.statusText} message={message}
      videoCards={workbench && original.appSteps?.some(step => step.app === 'video') ? [] : original.parts?.flatMap(part => part.video ? [part.video] : []) ?? []}
      musicCards={workbench && original.appSteps?.some(step => step.app === 'music') ? [] : original.parts?.flatMap(part => part.music ? [part.music] : []) ?? []} />
  </>;
}
function MessageBody({ message, streamedText, statusText, locale, surface = 'chat', musicEnabled = false, apps = [], musicCards, videoCards, videoPlayback, mediaApi, onOpenBrowserContext, onOpenUrl = ignoreLink }: Props & { musicCards: MusicShare[]; videoCards: VideoShare[] }) {
  const zh = locale === 'zh-CN', pending = ['queued', 'running'].includes(message.status), [expanded, setExpanded] = useState(false), id = useId(), contents = useRef<HTMLDivElement>(null);
  const hasText = !!message.content.trim() || pending && !!streamedText || ['failed', 'cancelled'].includes(message.status) && !!statusText;
  const text = (pending && streamedText) || message.content || statusText;
  const attachments = message.attachments ?? [];
  const stickers = attachments.filter(media => media.kind === 'sticker' && botAttachmentDetails(media).policy.previewEligibility === 'inline');
  const voices = attachments.filter(media => !!media.voice && media.mimeType === 'audio/wav');
  const files = attachments.filter(media => !stickers.includes(media) && !voices.includes(media));
  const collapsible = files.length > 1, summary = botAttachmentSummary(files);
  const common = { api: mediaApi, conversationId: message.conversationId, locale, onOpenUrl };
  useEffect(() => {
    if (!expanded || !contents.current) return;
    const bubble = contents.current.closest('.bot-message-bubble'), transcript = contents.current.closest('.bot-transcript');
    const target = bubble && transcript && bubble.getBoundingClientRect().height <= transcript.clientHeight ? bubble : contents.current;
    target.scrollIntoView?.({ block: 'nearest' });
  }, [expanded]);
  if (!hasText && !attachments.length && !musicCards.length && !videoCards.length) return null;
  return <div className={`bot-message-bubble${files.length ? ' has-file-summary' : ''}${expanded ? ' is-expanded-files' : ''}${expanded && files.length >= 3 ? ' is-expanded-bundle' : ''}${!hasText && !musicCards.length && !videoCards.length && !files.length ? ' is-inline-media-only' : ''}${!hasText && !musicCards.length && !videoCards.length && files.length === 1 && !stickers.length ? ' is-single-file-only' : ''}`}>
    {hasText && <div className="bot-message-text">{message.senderId === 'user' ? message.content || statusText : <BrowserMarkdown text={text} pending={pending} open={onOpenUrl} linkAppearance="chat" locale={locale} />}</div>}
    {message.browserContext && <BotBrowserContextCard context={message.browserContext} locale={locale} onOpen={apps.includes('browser') && onOpenBrowserContext ? () => onOpenBrowserContext(message.browserContext!.tabId) : undefined} />}
    {!!stickers.length && <div className="bot-message-attachments bot-message-inline-stickers">{stickers.map((media,index) => <BotAttachment key={media.id+':'+index} media={media} {...common} />)}</div>}
    {voices.map(media => <BotAttachment key={media.id} media={media} {...common} />)}
    {files.length === 1 && <div className="bot-message-single-file"><BotAttachment media={files[0]!} {...common} /></div>}
    {collapsible && <div className="bot-message-file-section">
      <button className="bot-message-file-toggle" type="button" aria-expanded={expanded} aria-controls={id} aria-label={zh ? `${expanded ? '收起' : '展开'} ${files.length} 个附件` : `${expanded ? 'Collapse' : 'Expand'} ${files.length} attachments`} onClick={() => setExpanded(value => !value)}>
        <span className="bot-message-file-icon"><AttachmentKindIcon kind={files.length > 1 ? 'bundle' : botAttachmentDetails(files[0]!).kind} /></span>
        <span className="bot-message-file-summary"><strong title={files.length === 1 ? botAttachmentDetails(files[0]!).name : undefined}>{files.length === 1 ? botAttachmentDetails(files[0]!).name : zh ? `${files.length} 个附件` : `${files.length} attachments`}</strong><small>{files.length === 1 ? `${botAttachmentCategoryLabel(botAttachmentDetails(files[0]!).category, zh)} · ` : (Object.keys(summary.counts) as BotAttachmentCategory[]).filter(kind => summary.counts[kind]).map(kind => `${botAttachmentCategoryLabel(kind, zh)} ${summary.counts[kind]}`).join(' · ') + ' · '}{formatBotFileSize(summary.bytes)}</small></span>
        <span className="bot-message-file-affordance">{expanded ? zh ? '收起' : 'Collapse' : zh ? '展开' : 'Expand'}<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={expanded ? 'M5 12l5-5 5 5' : 'M5 8l5 5 5-5'} /></svg></span>
      </button>
      <div className="bot-message-attachments bot-message-expanded-files" id={id} ref={contents} hidden={!expanded}>{expanded && <BotAttachmentBundle media={files} {...common} />}</div>
    </div>}
    {videoCards.map(card => !apps.includes('video') ? <div className="bot-disabled-media" key={card.id}><strong>{card.title}</strong><small>{zh ? '视频应用已关闭，在聊天应用中启用后可播放。' : 'Enable the video app in this chat to play.'}</small></div> : <BotVideoCard key={card.id} card={card} playback={videoPlayback} zh={zh} openUrl={onOpenUrl} />)}
    {musicCards.map(card => !apps.includes('music') ? <div className="bot-disabled-media" key={card.id}><strong>{card.title}</strong><small>{zh ? '音乐应用已关闭，在聊天应用中启用后可播放。' : 'Enable the music app in this chat to play.'}</small></div> : <BotMusicShareCard key={card.id} card={card} conversationId={message.conversationId} locale={locale} surface={surface} enabled={musicEnabled} />)}
  </div>;
}
