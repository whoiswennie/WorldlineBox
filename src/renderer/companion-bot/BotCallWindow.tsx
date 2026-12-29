import { useCallAppearance } from './use-call-appearance';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import startupLogo from '../../../assets/icons/startup-logo.png';
import type { BotCompanion, BotMessage, BotRequest, BotResponse, BotSnapshot, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { BotPresenceResume, WorldlineBoxBotMediaApi } from '../../shared/companion-bot-media';
import type { BotMediaRef } from '../../shared/companion-bot-media';
import type { WorldlineBoxBrowserApi } from '../../shared/browser';
import type { BotCallModel, BotCallStage } from '../../shared/companion-call';
import { callBeatKey } from '../../shared/companion-call-captions';
import { DEFAULT_BOT_COMPANION_ID } from '../../shared/builtin-bot-companions';
import { BotAvatar, botAssetUrl } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { BotErrorNotice } from './BotErrorNotice';
import { BotExecutionDetails } from './BotExecutionDetails';
import { BotLive2DStage, type BotLive2DControls } from './BotLive2DStage';
import { BOT_CALL_TIMEOUT_MS, botCallClock } from './call-presentation';
import type { BotPushToTalkTarget } from './useBotPushToTalk';
import { BotCallDialogue, isLiveCallReply, type AvatarMessageStatus, type BotCallPlayback, type BotCallTurn } from './BotCallDialogue';
import { BotComposer, BotSpeechMuteButton, useBotInputActivity } from './BotComposer';
import { BotAppAttachments, BotApps } from './BotApps';
import { useBotChatApps } from './useBotChatApps';
import { BotTopicBar } from './BotTopicBar';
import { isBotFilePaste } from './clipboard-paste';
import { BOT_CALL_PAN_LIMIT, BOT_CALL_ZOOM, defaultBotCallFraming, readBotCallFraming, saveBotCallFraming, usesAutomaticBotCallFraming, type BotCallFraming } from './call-preferences';
import { BotCallDocument, BotMeetingObservations, BotMeetingPresence, BotMeetingSession, useCallPet } from './call-pet';
import { BotPresenceObservations } from './BotPresenceObservations';
import './bot-call.css';

const emptyMessages: readonly BotMessage[] = [];
function settleCallReplies(turn: BotCallTurn | undefined, messages: readonly BotMessage[], checked: readonly string[] = []) {
  const receipt = turn?.receipt;
  if (!turn || !receipt?.pending.length) return turn;
  const pending = receipt.pending.filter(id => {
    const reply = messages.find(message => message.id === id);
    return reply ? reply.status === 'queued' || reply.status === 'running' : !checked.includes(id);
  });
  return pending.length === receipt.pending.length ? turn : { ...turn, receipt: { ...receipt, pending } };
}

const fallbackRingtone = 'ringtone.wav';
function applyOnStageFrame(render:()=>void) {
  const frame=requestAnimationFrame(render);
  return ()=>cancelAnimationFrame(frame);
}
const poseFields = [
  ['headX', '左右转头', 'Turn head', -1, 1, 0], ['headY', '抬头低头', 'Tilt head', -1, 1, 0], ['headZ', '歪头', 'Lean head', -1, 1, 0],
  ['bodyX', '身体左右', 'Body', -1, 1, 0], ['gazeX', '视线左右', 'Look sideways', -1, 1, 0], ['gazeY', '视线上下', 'Look up/down', -1, 1, 0],
  ['mouthOpen', '张嘴', 'Mouth open', 0, 1, 0], ['mouthSmile', '嘴角', 'Smile', -1, 1, 0], ['eyeOpen', '睁眼', 'Eyes open', 0, 1.2, 1],
] as const;
export function BotCallWindow({ conversationId: directId, sessionId, resume, desktopCompanion, onDesktopError, companion, api, mediaApi, browserApi, locale, onHangup, onOpenUrl, onOpenBrowserContext, draft, setDraft, chatInteracting, speechMuted, onSpeechMute, pushToTalkTargetRef, pushToTalkStatus, pushToTalkBusy }: {
  conversationId: string; sessionId?: string; resume?: BotPresenceResume; companion: BotCompanion; api: WorldlineBoxBotApi;
  desktopCompanion?: boolean;
  onDesktopError?(message: string): void;
  mediaApi?: WorldlineBoxBotMediaApi; browserApi?: WorldlineBoxBrowserApi; locale: 'zh-CN' | 'en'; onHangup(): void; onOpenUrl(url: string): void; onOpenBrowserContext?(id: string): void;
  draft: string; setDraft(text: string): void;
  chatInteracting?: boolean;
  speechMuted: boolean; onSpeechMute(muted: boolean): void;
  pushToTalkTargetRef?: RefObject<(() => BotPushToTalkTarget | undefined) | undefined>;
  pushToTalkStatus?: ReactNode;
  pushToTalkBusy?: boolean;
}) {
  const standalone = !!desktopCompanion || !!resume;
  // Only application startup may restore a previous character. A manual
  // launch always starts with the floating avatar and its input collapsed.
  const initialPetMode = resume?.petMode ?? 'compact';
  const zh = locale === 'zh-CN', [phase, setPhase] = useState<'opening' | 'ringing' | 'connected'>(standalone ? 'opening' : 'ringing'), [openedAt] = useState(Date.now), [connectedAt, setConnectedAt] = useState(0), [now, setNow] = useState(Date.now);
  const [muted, setMuted] = useState(false), [audioBlocked, setAudioBlocked] = useState(false), audio = useRef<HTMLAudioElement>(undefined);
  const [rememberedEnergy, setRememberedEnergy] = useState(resume?.energy);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const ringtoneRetry = useRef<() => void>(undefined);
  const { preferences: { scene, gazeEnabled, idleEnabled, expression:preferredExpression, motion:preferredMotion, bodyShape:preferredShape, pose:preferredPose, framing:preferredFrame }, update: updateAppearance } = useCallAppearance(companion.id, api);
  const [voiceInputActive, setVoiceInputActive] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(!standalone && !!draft), [hudMenu, setHudMenu] = useState(false);
  const [shortcuts, setShortcuts] = useState<HTMLDivElement | null>(null);
  const shortcutsId = useId();
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [messageStatus, setMessageStatus] = useState<AvatarMessageStatus>('empty');
  const recordMessageStatus = useCallback((status: AvatarMessageStatus) => {
    setMessageStatus(status);
    if (status === 'empty') setMessagesOpen(false);
  }, []);
  const showControls = useCallback(() => { setHudMenu(false); setMessagesOpen(false); setSettingsOpen(true); }, []);
  const rememberedPresence = useMemo(() => ({
    energy: rememberedEnergy, setEnergy: setRememberedEnergy, settingsOpen, setSettingsOpen, shortcuts,
    showControls: composerExpanded ? undefined : showControls,
  }), [rememberedEnergy, settingsOpen, composerExpanded, shortcuts, showControls]);
  const [control, setControl] = useState<BotLive2DControls>(), [modelError, setModelError] = useState(''), [interactions, setInteractions] = useState(false);
  const [expression, setExpression] = useState(''), [motion, setMotion] = useState(''), [notice, setNotice] = useState('');
  const [observationRoom,setObservationRoom] = useState<string>();
  const [framing, setFraming] = useState(() => defaultBotCallFraming());
  const { scale, x: frameX, y: frameY, fullBody } = framing;
  const [topicPanelOpen, setTopicPanelOpen] = useState(false);
  const desktop = useCallPet(standalone ? onHangup : undefined);
  const [compactPetMode, setCompactPetMode] = useState(initialPetMode === 'compact');
  const [compactMeetingMode, setCompactMeetingMode] = useState(false);
  const [petStatusRow, setPetStatusRow] = useState<HTMLDivElement | null>(null);
  const [petCaptureControls, setPetCaptureControls] = useState<HTMLDivElement | null>(null);
  const onTopicPanelOpen = useCallback((open: boolean) => {
    setTopicPanelOpen(open);
    if (open) setHudMenu(false);
  }, []);
  const [pose, setPose] = useState<Record<string, number>>({});
  const [bodyShape, setBodyShape] = useState(0);
  const [meeting, setMeeting] = useState<{ id: string; model?: BotCallModel; stage?: BotCallStage; baseline: Set<string>; activeAtConnect: Set<string> }>();
  const hasLiveModel = !!meeting?.model && !modelError;
  const compactPet = desktop.pet && (compactPetMode || !hasLiveModel);
  const compactMeeting = !desktop.pet && compactMeetingMode;
  const hideLiveModel = compactPet || compactMeeting;
  const showPortrait = !desktop.pet && (compactMeeting || !hasLiveModel);
  const expandLabel = standalone ? (zh ? '展开桌宠输入' : 'Expand desktop input') : (zh ? '展开会面输入' : 'Expand meeting input');
  const shortcutsLabel = zh ? '桌面快捷操作' : 'Desktop shortcuts';
  const messagesLabel = zh ? '查看消息' : 'View messages';
  const newMessage = compactPet && messageStatus === 'new' ? (zh ? '有新消息' : 'New message') : undefined;
  const switchLabel = compactPet ? zh ? '切换为桌宠' : 'Show character' : zh ? '切换为悬浮球' : 'Show floating avatar';
  const [snapshot, setSnapshot] = useState<BotSnapshot>();
  const [turn, setTurn] = useState<BotCallTurn>();
  const pendingReplyIds = useRef<readonly string[]>([]);
  const [stage, setStage] = useState({ generation: 0, ignored: new Set<string>(), interrupted: false });
  const stageState = useRef(stage);
  const playback = useRef<BotCallPlayback>({ replies: [], pending: [] });
  const [presenting, setPresenting] = useState(false);
  const [typing, setTyping] = useState(false);
  const presented = useRef(new Map<string, { id: string; sequence: number }>());
  const interrupting = useRef<Promise<BotResponse>>(undefined);
  const [connecting, setConnecting] = useState(false), [sendError, setSendError] = useState('');
  const stopReplySpeech = useRef<() => void>(undefined);
  const [files, setFiles] = useState<BotMediaRef[]>([]), [importing, setImporting] = useState(false), [sending, setSending] = useState(false);
  const live = useRef(false), sendLock = useRef(false), importLock = useRef(false);
  const publicationCursor = useRef<number>(undefined);
  const refreshing = useRef(false), refreshAgain = useRef(false);
  const latestDraft = useRef(draft);
  useLayoutEffect(() => { latestDraft.current = draft; }, [draft]);
  const attempts = useRef(new Map<'composer' | 'voice', Extract<BotRequest, { type: 'message.send' }>>());
  const textAttempt = useRef<string>(undefined);
  const box = useRef<HTMLElement>(null), dock = useRef<HTMLDivElement>(null);
  const conversationId = meeting?.id ?? '';
  const inputActivity = useBotInputActivity(api, conversationId);
  const messages = snapshot?.messages ?? emptyMessages;
  useLayoutEffect(() => { pendingReplyIds.current = turn?.receipt?.pending ?? []; }, [turn]);
  const latestMessages = useRef(messages);
  useLayoutEffect(() => { latestMessages.current = messages; }, [messages]);
  const runtime = snapshot?.chatRuntime, topicId = runtime?.topic?.id;
  const recordPresentation = useCallback((messageId: string, segmentId: string, sequence: number) => {
    if ((presented.current.get(messageId)?.sequence ?? -1) < sequence) presented.current.set(messageId, { id: segmentId, sequence });
  }, []);
  const recordPlayback = useCallback((state: BotCallPlayback) => { playback.current = state; setPresenting(state.pending.length > 0); }, []);
  const updateStage = useCallback((value: typeof stage) => { stageState.current = value; setStage(value); }, []);
  const dismissReplies = useCallback((ids: readonly string[]) => {
    const current = stageState.current;
    const fresh = ids.filter(id => !current.ignored.has(id));
    if (fresh.length) updateStage({ generation: current.generation + 1, ignored: new Set([...current.ignored, ...fresh]), interrupted: false });
  }, [updateStage]);
  const remaining = Math.max(0, Math.ceil((BOT_CALL_TIMEOUT_MS - (now - openedAt)) / 1000));
  const request = useCallback(async (input: BotRequest): Promise<BotResponse> => {
    const background = input.type === 'topic.context' || input.type === 'topic.list';
    try {
      const result = await api.request(input);
      if (!result.ok && live.current && !background) setSendError(result.error ?? (zh ? '伙伴操作失败。' : 'Companion request failed.'));
      return result;
    } catch {
      if (live.current && !background) setSendError(zh ? '伙伴服务暂不可用。' : 'Companion service is unavailable.');
      return { ok: false };
    }
  }, [api, zh]);
  const refresh = useCallback(async () => {
    if (!conversationId || !meeting) return;
    if (refreshing.current) { refreshAgain.current = true; return; }
    refreshing.current = true;
    try {
      do {
        refreshAgain.current = false;
        const tracked = pendingReplyIds.current;
        const result = await request({ type: 'state', conversationId, surface: 'call', callAfter: publicationCursor.current,
          ...(tracked.length > 0 && { callReplyIds: [...tracked] }) });
        const next = result.snapshot;
        if (!live.current || !next) return;
        const delivery = next.callDelivery;
        const visibleIds = new Set(next.messages.map(message => message.id));
        if (delivery) {
          publicationCursor.current = delivery.cursor;
          for (const id of meeting.activeAtConnect) if (!visibleIds.has(id)) meeting.activeAtConnect.delete(id);
          for (const id of delivery.messageIds) meeting.activeAtConnect.add(id);
        }
        const running = next.chatRuntime?.running.map(reply => reply.messageId) ?? [];
        const retained = new Set([...visibleIds, ...running, ...playback.current.replies, ...pendingReplyIds.current]);
        for (const id of presented.current.keys()) if (!retained.has(id)) presented.current.delete(id);
        const current = stageState.current;
        const ignored = new Set([...current.ignored].filter(id => retained.has(id)));
        if (ignored.size !== current.ignored.size) updateStage({ ...current, ignored });
        setTurn(current => settleCallReplies(current, next.messages, delivery ? tracked : []));
        setSnapshot(next);
      } while (refreshAgain.current && live.current);
    } finally { refreshing.current = false; }
  }, [conversationId, meeting, request, updateStage]);
  const chatApps = useBotChatApps(conversationId, runtime, request, refresh, locale);
  const { attachingBrowser, browserAttachmentPending } = chatApps;
  useEffect(() => {
    if (snapshot?.callDelivery?.more) void refresh();
  }, [snapshot?.callDelivery, refresh]);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    if (!conversationId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = api.onEvent(event => {
      if (event.type !== 'changed' || event.conversationId && event.conversationId !== conversationId || timer) return;
      timer = setTimeout(() => { timer = undefined; void refresh(); }, 35);
    });
    const initial = setTimeout(() => void refresh(), 0);
    const catchUp = setInterval(() => void refresh(), 10_000);
    return () => { clearInterval(catchUp); clearTimeout(initial); clearTimeout(timer); unsubscribe(); };
  }, [api, conversationId, refresh]);
  const connect = async () => {
    setConnecting(true); setSendError('');
    const unavailable = zh ? '桌面伙伴暂时无法打开，请重试。' : 'Could not open the desktop companion. Please try again.';
    const fail = (message = unavailable) => onDesktopError ? onDesktopError(message) : onHangup();
    if (standalone && (!desktop.supported || !sessionId)) return fail();
    const result = await request(standalone && sessionId
      ? { type: 'desktop.open', conversationId: directId, sessionId, mode: initialPetMode }
      : { type: 'call.open', conversationId: directId, ...(sessionId && { sessionId }) });
    if (!live.current) return;
    setConnecting(false);
    if (!result.ok || !result.conversationId || !result.snapshot) {
      if (standalone) fail(result.error);
      return;
    }
    if (standalone && !desktop.open()) return fail();
    publicationCursor.current = result.snapshot.callDelivery?.cursor;
    const baseline = new Set(result.snapshot.messages.flatMap(message => message.parts?.filter(part => part.presentation).map(part => callBeatKey(message.id, part.id)) ?? []));
    const activeAtConnect = new Set<string>();
    for (const message of result.snapshot.messages) {
      if (message.status === 'sent') baseline.add(callBeatKey(message.id));
      if (message.status === 'queued' || message.status === 'running') activeAtConnect.add(message.id);
      const prior = message.parts?.findLast(part => part.presentation);
      if (prior) recordPresentation(message.id, prior.id, prior.sequence);
    }
    setFraming(readBotCallFraming(companion.id, result.callModel));
    setMeeting({ id: result.conversationId, model: result.callModel, stage: result.callStage, baseline, activeAtConnect });
    setSnapshot(result.snapshot); setConnectedAt(Date.now()); setPhase('connected');
    if (standalone && initialPetMode === 'character' && !result.callModel)
      setNotice(zh ? '暂无可用的动态形象，已打开悬浮球。' : 'No animated model available. Opened the floating avatar.');
  };
  const resumeConnection = useEffectEvent(connect);
  useEffect(() => {
    if (!standalone) return;
    const timer = setTimeout(() => void resumeConnection(), 0);
    return () => clearTimeout(timer);
  }, [standalone]);
  const interrupt = (requestId: string = crypto.randomUUID(), replyIds?: readonly string[]): Promise<BotResponse> => {
    if (!conversationId) return Promise.resolve({ ok: false });
    if (interrupting.current) return interrupting.current;
    const current = stageState.current;
    const queued = messages.filter(message => meeting && isLiveCallReply(message, companion.id, connectedAt, meeting.activeAtConnect)
      && !current.ignored.has(message.id) && ['queued', 'running'].includes(message.status));
    const candidates = [...new Set(replyIds ?? [...playback.current.pending, ...queued.slice(-1).map(message => message.id)])].slice(0, 80);
    const replies = candidates.map(messageId => ({ messageId, throughSegmentId: presented.current.get(messageId)?.id }));
    const played = playback.current.replies.filter(id => !playback.current.pending.includes(id));
    const reset = { generation: current.generation + 1, ignored: new Set([...current.ignored, ...played, ...candidates]), interrupted: candidates.length > 0 };
    // Stop local playback immediately while Main settles the selected replies.
    if (reset.interrupted) updateStage(reset);
    const operation = request({ type: 'call.interrupt', conversationId, topicId, requestId, replies }).then(result => {
      if (!live.current) return result;
      if (result.ok && (reset.interrupted || result.interruptedReplyIds?.length)) {
        const extra = result.interruptedReplyIds?.filter(id => !reset.ignored.has(id)) ?? [];
        updateStage({ generation: reset.generation + Number(extra.length > 0), interrupted: true, ignored: new Set([...reset.ignored, ...extra]) });
      } else if (!result.ok && reset.interrupted) updateStage({ ...current, generation: reset.generation + 1 });
      void refresh();
      return result;
    }).finally(() => { if (interrupting.current === operation) interrupting.current = undefined; });
    interrupting.current = operation;
    return operation;
  };
  const dispatch = async (content: string, requestId: string, attachmentIds?: string[], prioritize = false): Promise<BotResponse> => {
    if (!live.current || !conversationId || sendLock.current || browserAttachmentPending.current) return { ok: false };
    sendLock.current = true; setSending(true); setSendError('');
    try {
      const channel = prioritize ? 'voice' : 'composer';
      const previous = attempts.current.get(channel);
      let input = previous?.requestId === requestId ? previous : undefined;
      const ownPending = turn?.receipt?.pending.filter(id => !stageState.current.ignored.has(id));
      const stopped = !prioritize && !input && ownPending?.length ? interrupt('send-' + requestId, ownPending) : undefined;
      if (!prioritize && !input && !stopped) {
        dismissReplies(playback.current.replies.filter(id => !playback.current.pending.includes(id) || turn?.receipt?.replyIds.includes(id)));
      }
      setTurn({ id: requestId, content: content.trim() });
      if (!input) {
        if (stopped) {
          const result = await stopped;
          if (!result.ok || !live.current) return { ok: false };
        }
        if (stageState.current.interrupted) updateStage({ ...stageState.current, interrupted: false });
        input = { type: 'message.send', conversationId, content, requestId, topicId, attachmentIds, surface: 'call',
          ...(prioritize && { delivery: 'interrupt' }) };
        attempts.current.set(channel, input);
      }
      const result = await request(input);
      if (result.ok) {
        const replyIds = result.replyMessageIds ?? [];
        if (prioritize) dismissReplies([...playback.current.replies, ...(result.interruptedReplyIds ?? [])].filter(id => !replyIds.includes(id)));
        const messagesAtReceipt = latestMessages.current;
        setTurn(current => current?.id === requestId
          ? settleCallReplies({ ...current, receipt: { replyIds, pending: replyIds } }, messagesAtReceipt) : current);
        attempts.current.delete(channel);
        void refresh();
      }
      return result;
    } finally {
      sendLock.current = false;
      if (live.current) {
        setTurn(current => current?.id === requestId && !current.receipt ? { ...current, failed: true } : current);
        setSending(false);
      }
    }
  };
  const hangup = () => onHangup();
  useLayoutEffect(() => {
    if (!pushToTalkTargetRef || phase !== 'connected') return;
    pushToTalkTargetRef.current = () => !voiceInputActive && !browserAttachmentPending.current ? {
      start() { inputActivity(); stopReplySpeech.current?.(); },
      send: (text, requestId) => dispatch(text, requestId, undefined, true),
    } : undefined;
    return () => { pushToTalkTargetRef.current = undefined; };
  });
  const topicRequest = useCallback(async (input: BotRequest) => {
    if (input.type !== 'topic.context' && input.type !== 'topic.list') setSendError('');
    const result = await request(input);
    if (result.ok && (input.type === 'topic.new' || input.type === 'topic.select') && result.topic?.id !== topicId) {
      dismissReplies(playback.current.replies.filter(id => latestMessages.current.some(message => message.id === id && message.topic?.id === topicId && message.status === 'sent')));
      setTurn(undefined);
      textAttempt.current = undefined;
    }
    return result;
  }, [dismissReplies, request, topicId]);
  const submit = async (sticker?: BotMediaRef) => {
    const text = sticker ? '' : draft;
    const attachments = sticker ? [sticker] : files;
    if (sendLock.current || importLock.current || browserAttachmentPending.current || (!text.trim() && !attachments.length) || attachments.length > 16) return;
    const ids = attachments.map(file => file.id), prior = attempts.current.get('composer');
    const requestId = prior && prior.requestId === textAttempt.current && prior.topicId === topicId && prior.content === text && JSON.stringify(prior.attachmentIds) === JSON.stringify(ids)
      ? prior.requestId : crypto.randomUUID();
    if (!sticker) textAttempt.current = requestId;
    const result = await dispatch(text, requestId, ids);
    if (live.current && result.ok && !sticker) {
      if (latestDraft.current === text) setDraft('');
      setFiles(current => current.filter(file => !ids.includes(file.id))); textAttempt.current = undefined;
    }
  };
  const addFiles = async (paths?: string[], paste = false) => {
    if (!mediaApi || !conversationId || importLock.current) return;
    importLock.current = true; setImporting(true); setHudMenu(false); setSettingsOpen(false); setComposerExpanded(true);
    try {
      const result = await mediaApi.request(paths ? { type: 'files.import', conversationId, paths } : { type: paste ? 'files.paste' : 'files.pick', conversationId });
      if (live.current && result.ok && result.media?.length) attachFiles(result.media);
      if (live.current && !result.ok) setSendError(result.error ?? (zh ? '添加附件失败。' : 'Could not attach files.'));
    } catch { if (live.current) setSendError(zh ? '添加附件失败。' : 'Could not attach files.'); }
    finally { importLock.current = false; if (live.current) setImporting(false); }
  };
  const attachFiles = (items: BotMediaRef[]) => setFiles(current => [...new Map([...current, ...items].map(file => [file.id, file])).values()]);
  const ready = useCallback((controls: BotLive2DControls) => { setControl(controls); setModelError(''); }, []);
  const failed = useCallback((message: string) => { setControl(undefined); setModelError(message); }, []);
  const modelRevision = useRef(0);
  const loadCharacter = useCallback(async (expand = false) => {
    const token = ++modelRevision.current;
    const result = await request({ type: 'companion.call-performance', companionId: companion.id });
    if (!live.current || modelRevision.current !== token || !result.ok) return;
    if (expand && !result.callModel) {
      setNotice(zh ? '暂无可用的动态形象，可以在伙伴设置中导入。' : 'Import an animated model in companion settings first.');
      return;
    }
    setControl(undefined); setModelError(''); setExpression(''); setMotion('');
    setFraming(readBotCallFraming(companion.id, result.callModel));
    setMeeting(current => current && { ...current, model: result.callModel, stage: result.callStage });
    if (expand) setCompactPetMode(false);
  }, [companion.id, request, zh]);
  useEffect(() => {
    if (!meeting?.id) return;
    const revision = modelRevision;
    const off = api.onEvent?.(event => {
      if (event.type === 'call-model-changed' && event.companionId === companion.id) void loadCharacter();
    });
    return () => { revision.current++; off?.(); };
  }, [api, companion.id, loadCharacter, meeting?.id]);
  useEffect(()=>{
    if (!control || preferredExpression === undefined || preferredExpression && !control.catalog.expressions.some(item=>item.name===preferredExpression)) return;
    return applyOnStageFrame(()=>{
      if(preferredExpression)control.expression(preferredExpression); else control.reset();
      setExpression(preferredExpression);
    });
  },[control,preferredExpression]);
  useEffect(()=>{
    if (!control || preferredMotion === undefined) return;
    return applyOnStageFrame(()=>{
      const index=control.catalog.motions.findIndex(item=>item.group+':'+item.index===preferredMotion);
      if(index>=0)control.motion(index);
      setMotion(index<0?'':String(index));
    });
  },[control,preferredMotion]);
  useEffect(()=>{if(control && preferredShape!==undefined)return applyOnStageFrame(()=>{control.bodyShape?.(preferredShape);setBodyShape(preferredShape);});},[control,preferredShape]);
  useEffect(()=>{if(control && preferredPose)return applyOnStageFrame(()=>{control.pose(preferredPose);setPose({...preferredPose});});},[control,preferredPose]);
  useEffect(()=>{if(control && preferredFrame)return applyOnStageFrame(()=>setFraming(preferredFrame));},[control,preferredFrame]);
  useEffect(() => { control?.gaze(gazeEnabled); }, [control, gazeEnabled]);
  useEffect(() => { control?.idle(idleEnabled); }, [control, idleEnabled]);
  useLayoutEffect(() => { control?.fullBody(fullBody); control?.scale(scale); control?.position(frameX, frameY); }, [control, fullBody, scale, frameX, frameY]);
  useLayoutEffect(() => {
    const host = dock.current, shell = box.current;
    if (phase !== 'connected' || !shell || !host) return;
    const measure = () => shell.style.setProperty('--bot-call-dock-height', host.offsetHeight + 'px');
    measure();
    const observer = new ResizeObserver(measure); observer.observe(host);
    return () => { observer.disconnect(); shell.style.removeProperty('--bot-call-dock-height'); };
  }, [phase]);
  useEffect(() => { const previous = document.activeElement; return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); }; }, []);
  useEffect(() => { box.current?.querySelector<HTMLElement>(phase === 'ringing' ? '[data-call-accept]' : composerExpanded ? 'textarea' : '.bot-call-input-entry')?.focus(); }, [phase, composerExpanded, desktop.surface]);
  useEffect(() => {
    if (messagesOpen) box.current?.querySelector<HTMLElement>('.bot-call-bubble-text,.bot-call-bubble-collapse')?.focus({ preventScroll: true });
  }, [messagesOpen]);
  const closeMessages = () => {
    setMessagesOpen(false);
    box.current?.querySelector<HTMLElement>('.bot-call-compact-anchor')?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (standalone) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [standalone]);
  useEffect(() => { if (phase !== 'ringing' || resume) return; const timer = setTimeout(onHangup, Math.max(0, BOT_CALL_TIMEOUT_MS - (Date.now() - openedAt))); return () => clearTimeout(timer); }, [phase, openedAt, onHangup, resume]);
  useEffect(() => {
    if (phase !== 'ringing' || resume) return;
    let ringtone = companion.id === DEFAULT_BOT_COMPANION_ID ? 'ringtones/dafeiyu.opus' : 'ringtones/phoebe.opus';
    const url = (file: string) => botAssetUrl('companion-call/' + file);
    const sound = new Audio(url(ringtone)); sound.loop = true; sound.volume = .75; audio.current = sound;
    const play = async () => {
      try {
        await sound.play();
        if (audio.current === sound) setAudioBlocked(false);
      } catch (error) {
        if (audio.current !== sound) return;
        if (ringtone !== fallbackRingtone && (sound.error || (error as { name?: string })?.name === 'NotSupportedError')) {
          ringtone = fallbackRingtone;
          sound.src = url(ringtone);
          await play();
          return;
        }
        setAudioBlocked(true);
      }
    };
    ringtoneRetry.current = () => void play();
    void play();
    return () => { ringtoneRetry.current = undefined; audio.current = undefined; sound.pause(); sound.removeAttribute('src'); sound.load(); };
  }, [companion.id, phase, resume]);
  useEffect(() => { if (audio.current) audio.current.muted = muted; }, [muted, phase]);
  const saveAppearance = (value: Parameters<typeof updateAppearance>[0]) => void updateAppearance(value).then(ok => {
    if (!ok) setNotice(zh ? '形象偏好保存失败，请重试。' : 'Could not save appearance preferences.');
  });
  const changeScene = (scene: string) => saveAppearance({ scene });
  const chooseImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
    if (!/^image\/(?:png|jpeg|webp|avif)$/u.test(file.type) || file.size > 2_500_000) { setNotice(zh ? '请选择小于 2.5 MB 的 PNG、JPEG、WebP 或 AVIF 图片。' : 'Choose a PNG, JPEG, WebP or AVIF image smaller than 2.5 MB.'); return; }
    const reader = new FileReader(); reader.onload = () => { if (typeof reader.result === 'string') changeScene(reader.result); }; reader.onerror = () => setNotice(zh ? '背景图片读取失败。' : 'Could not read the image.'); reader.readAsDataURL(file);
  };
  const keyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      if (topicPanelOpen) return;
      if (box.current?.querySelector('.bot-expression-picker,.bot-voice-panel,.bot-apps-picker,.bot-video-login[open]')) return;
      if (hudMenu && desktop.pet) { event.preventDefault(); event.stopPropagation(); setHudMenu(false); box.current?.querySelector<HTMLElement>('.bot-call-input-entry')?.focus(); return; }
      if (compactPet && messagesOpen) { event.preventDefault(); event.stopPropagation(); closeMessages(); return; }
      if (composerExpanded) { event.preventDefault(); event.stopPropagation(); setComposerExpanded(false); return; }
      if (hudMenu) { event.preventDefault(); event.stopPropagation(); setHudMenu(false); return; }
      if (interactions) { event.preventDefault(); event.stopPropagation(); setInteractions(false); return; }
      event.preventDefault(); event.stopPropagation(); hangup(); return;
    }
    if (event.key !== 'Tab') return;
    const controls = [...box.current?.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled),select,input') ?? []].filter(element => element.getClientRects().length > 0), first = controls[0], last = controls.at(-1);
    if (event.shiftKey && desktop.surface.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && desktop.surface.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  const background = desktop.pet || scene === 'plain' ? undefined : `url("${scene.startsWith('data:') ? scene : botAssetUrl('companion-call/scenes/evening.png')}")`;
  const toggleCompact = () => {
    if (standalone) { setInteractions(false); setSettingsOpen(false); }
    if (standalone && !hasLiveModel) {
      setHudMenu(false); void loadCharacter(true); return;
    }
    if (standalone && !compactPetMode) setControl(undefined);
    if (desktop.pet) setCompactPetMode(value => !value);
    else setCompactMeetingMode(value => !value);
    setHudMenu(false);
  };
  const automaticFraming = usesAutomaticBotCallFraming(meeting?.model);
  const changeFraming = (update: Partial<BotCallFraming>) => {
    const next = { ...framing, ...update };
    setFraming(next);
    if (meeting?.model && !saveBotCallFraming(companion.id, meeting.model, next)) {
      setNotice(zh ? '取景已调整，本机设置未能保存。' : 'Framing updated. The setting could not be saved.');
    }
  };
  const frameModel = (upper: boolean) => changeFraming(defaultBotCallFraming(meeting?.model, !upper));
  const zoomModel = (delta: number) => changeFraming({ scale: Math.min(BOT_CALL_ZOOM.max, Math.max(BOT_CALL_ZOOM.min, scale + delta)) });
  const interactionsLabel = standalone ? (zh ? '形象互动' : 'Character controls') : (zh ? '场景与互动' : 'Scene & interactions');
  const closePanelLabel = standalone ? (zh ? '收起形象面板' : 'Close character panel') : (zh ? '收起会面面板' : 'Close meeting panel');
  const canShowInteractions = !standalone || !!control;
  const interactionsPanel = canShowInteractions && interactions && <aside className="bot-call-interactions" aria-label={standalone ? interactionsLabel : zh ? '场景与形象互动' : 'Scene and character controls'}><header><strong>{interactionsLabel}</strong><button type="button" onClick={() => setInteractions(false)} aria-label={closePanelLabel}><BotIcon name="close" /></button></header>
        {!desktop.pet && <><label>{zh ? '背景场景' : 'Background'}<select value={scene.startsWith('data:') ? 'custom' : scene} onChange={event => { if (event.target.value !== 'custom') changeScene(event.target.value); }}><option value="evening">{zh ? '暮色书房' : 'Evening studio'}</option><option value="plain">{zh ? '静谧留白' : 'Quiet space'}</option>{scene.startsWith('data:') && <option value="custom">{zh ? '自选图片' : 'Your image'}</option>}</select></label>
        <label className="bot-call-upload"><BotIcon name="image" />{zh ? '更换背景图片' : 'Choose a background'}<input type="file" accept="image/png,image/jpeg,image/webp,image/avif" onChange={event => void chooseImage(event)} /></label></>}
        {control && <>
          <h3>{zh ? '取景' : 'Framing'}</h3>
          <div className="bot-call-gesture-buttons bot-call-framing-presets">
            <button type="button" aria-pressed={!fullBody} onClick={() => frameModel(true)}><BotIcon name="portrait" />{zh ? '半身' : 'Portrait'}</button>
            <button type="button" aria-pressed={fullBody} onClick={() => frameModel(false)}><BotIcon name="full-body" />{zh ? '全身' : 'Full body'}</button>
          </div>
          <label className="bot-call-pose-slider"><span>{zh ? '形象大小' : 'Character size'}</span><input type="range" min={BOT_CALL_ZOOM.min} max={BOT_CALL_ZOOM.max} step="0.01" value={scale} aria-label={zh ? '形象大小' : 'Character size'} onChange={event => changeFraming({ scale: event.currentTarget.valueAsNumber })} /><output>{Math.round(scale * 100)}%</output></label>
          {(['x', 'y'] as const).map(axis => {
            const label = axis === 'x' ? (zh ? '水平位置' : 'Horizontal position') : (zh ? '垂直位置' : 'Vertical position');
            return <label className="bot-call-pose-slider" key={axis}><span>{label}</span><input type="range" min={-BOT_CALL_PAN_LIMIT} max={BOT_CALL_PAN_LIMIT} step=".01" value={framing[axis]} aria-label={label} onChange={event => changeFraming({ [axis]: event.currentTarget.valueAsNumber })} /><output>{Math.round(framing[axis] * 100)}%</output></label>;
          })}
          <button type="button" onClick={() => frameModel(!automaticFraming || !fullBody)}>{zh ? automaticFraming ? '自动取景' : '重置取景' : automaticFraming ? 'Auto frame' : 'Reset framing'}</button>
          <details className="bot-call-adjustment"><summary>{zh ? '神态与姿态' : 'Gaze & pose'}</summary><div className="bot-call-adjustment-body"><div className="bot-call-gesture-buttons"><button onClick={() => control.gesture('nod')}>{zh ? '点头' : 'Nod'}</button><button onClick={() => control.gesture('shake')}>{zh ? '摇头' : 'Shake'}</button><button onClick={() => control.gesture('blink')}>{zh ? '眨眼' : 'Blink'}</button></div>
          <label><input type="checkbox" checked={gazeEnabled} onChange={event => { saveAppearance({ gazeEnabled: event.target.checked }); }} />{zh ? '视线跟随鼠标' : 'Follow pointer'}</label><label><input type="checkbox" checked={idleEnabled} onChange={event => { saveAppearance({ idleEnabled: event.target.checked }); }} />{zh ? '自然待机动作' : 'Idle motion'}</label>
          {control.hasBodyShape && <label className="bot-call-pose-slider"><span>{zh ? '体型' : 'Body shape'}</span><input type="range" min="0" max="1" step=".01" value={bodyShape} aria-label={zh ? '体型' : 'Body shape'} onChange={event => {
            const value = Number(event.target.value);
            setBodyShape(value);
            control.bodyShape?.(value);
            if (control.catalog.expressions.find(item => item.name === expression)?.params.includes('Clothes2')) setExpression('');
          }} /><output>{Math.round(bodyShape * 100)}%</output></label>}
          {poseFields.map(([key, chinese, english, min, max, initial]) => <label className="bot-call-pose-slider" key={key}><span>{zh ? chinese : english}</span><input aria-label={zh ? chinese : english} type="range" min={min} max={max} step="0.02" value={pose[key] ?? initial} onChange={event => { const value = Number(event.target.value); setPose(current => ({ ...current, [key]: value })); control.pose({ [key]: value }); }} /><output>{(pose[key] ?? initial).toFixed(2)}</output></label>)}
          </div></details>
          <details className="bot-call-adjustment"><summary>{zh ? '表情与动作' : 'Expressions & motions'}</summary><div className="bot-call-adjustment-body"><label>{zh ? '表情' : 'Expression'} <small>{control.catalog.expressions.length}</small><select aria-label={zh ? '选择模型表情' : 'Choose expression'} value={expression} onChange={event => { setExpression(event.target.value); if (event.target.value) control.expression(event.target.value); else { control.reset(); setPose({}); setBodyShape(0); } }}><option value="">{zh ? '默认' : 'Default'}</option>{control.catalog.expressions.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
          <label>{zh ? '动作' : 'Motion'} <small>{control.catalog.motions.length}</small><select aria-label={zh ? '选择模型动作' : 'Choose motion'} value={motion} onChange={event => setMotion(event.target.value)}><option value="">{zh ? '选择动作' : 'Choose motion'}</option>{control.catalog.motions.map((item, index) => <option key={item.file} value={index}>{item.name}</option>)}</select></label><button disabled={!motion} onClick={() => control.motion(Number(motion))}>{zh ? '播放动作' : 'Play motion'}</button>
          <button onClick={() => { control.reset(); setPose({}); setBodyShape(0); setExpression(''); setMotion(''); }}>{zh ? '恢复默认姿态' : 'Reset pose'}</button>
          <small className="bot-call-credits">{control.catalog.credits}</small></div></details></>}
      </aside>;
  const composerStatus = <div className="bot-call-composer-status">
    {modelError && <p className="bot-call-model-error" role="status">{modelError}</p>}
    {sendError && <div className="bot-call-send-error" role="alert"><BotErrorNotice message={sendError} zh={zh} /></div>}
  </div>;
  const closeLabel = standalone ? (zh ? '关闭桌面伙伴' : 'Close desktop companion') : (zh ? '挂断' : 'End call');
  const hangupButton = <button type="button" className="bot-call-hangup" aria-label={closeLabel} title={closeLabel} onClick={hangup}><BotIcon name={standalone ? 'close' : 'hangup'} /></button>;
  const meetingControls = <>
    {!desktop.pet && <button type="button" className="bot-call-menu-toggle" aria-label={zh ? '会面菜单' : 'Meeting menu'} title={zh ? '会面菜单' : 'Meeting menu'} aria-expanded={hudMenu} onClick={() => setHudMenu(value => !value)}><BotIcon name="settings" /></button>}
    {!standalone && <time className="bot-call-duration">{botCallClock(now - connectedAt)}</time>}
  </>;
  const meetingMenu = <aside className="bot-call-hud-menu" aria-label={zh ? '会面工具' : 'Meeting tools'}>
    {hasLiveModel && <button type="button" className="bot-call-tool-tile bot-call-compact-toggle" aria-pressed={hideLiveModel}
      onClick={toggleCompact}><BotIcon name="portrait" />{zh ? '简洁模式' : 'Compact mode'}</button>}
    {canShowInteractions && <button type="button" className="bot-call-tool-tile" aria-pressed={interactions} onClick={() => { setHudMenu(false); setInteractions(value => !value); }}><BotIcon name="frame" />{interactionsLabel}</button>}
    {control && <>
      <button type="button" className="bot-call-tool-tile" onClick={() => frameModel(fullBody)}><BotIcon name={fullBody ? 'portrait' : 'full-body'} />{fullBody ? zh ? '半身取景' : 'Portrait view' : zh ? '全身取景' : 'Full body view'}</button>
      <div className="bot-call-framing-tools" role="group" aria-label={zh ? '快捷取景' : 'Quick framing'}>
        <button type="button" onClick={() => zoomModel(-.1)} disabled={scale <= .4} aria-label={zh ? '缩小形象' : 'Zoom out'} title={zh ? '缩小形象' : 'Zoom out'}><BotIcon name="minus" /></button>
        <output aria-label={zh ? '形象缩放' : 'Character zoom'}>{Math.round(scale * 100)}%</output>
        <button type="button" onClick={() => zoomModel(.1)} disabled={scale >= 3} aria-label={zh ? '放大形象' : 'Zoom in'} title={zh ? '放大形象' : 'Zoom in'}><BotIcon name="plus" /></button>
      </div>
    </>}
      </aside>;
  const speechButton = <BotSpeechMuteButton zh={zh} muted={speechMuted} onChange={muted => { if (muted) stopReplySpeech.current?.(); onSpeechMute(muted); }} />;
  const toggleShortcuts = () => {
    if (voiceInputActive) return;
    setInteractions(false); setSettingsOpen(false); setMessagesOpen(false);
    setComposerExpanded(false);
    setHudMenu(open => !open);
  };
  const collapseLabel = standalone ? (zh ? '收起输入框' : 'Collapse input') : (zh ? '收起会面输入' : 'Collapse meeting input');
  const inputActions = <>
    {speechButton}
    <button type="button" aria-label={collapseLabel} title={collapseLabel} disabled={voiceInputActive}
      onClick={() => { if (desktop.pet) setHudMenu(false); setComposerExpanded(false); }}><BotIcon name="chevron-down" /></button>
    {hangupButton}
  </>;
  const question = meeting && messages.findLast(message => message.execution?.question
    && isLiveCallReply(message, companion.id, connectedAt, meeting.activeAtConnect) && !stage.ignored.has(message.id));
  const answer = (messageId: string, questionId: string, text: string) => request({ type: 'execution.answer', messageId, questionId, text });
  const topics = <div className="bot-call-topics" aria-label={standalone ? (zh ? '聊天话题' : 'Chat topics') : (zh ? '会面话题' : 'Meeting topics')} role="region">
    {desktop.pet && <span className="bot-call-pet-grip" data-pet-drag title={zh ? '拖动桌宠' : 'Drag desktop pet'} aria-hidden="true"><BotIcon name="grip" /></span>}
    <BotTopicBar conversationId={conversationId} runtime={runtime} members={[companion]} locale={locale} request={topicRequest} refresh={refresh} onPanelOpenChange={onTopicPanelOpen} />
  </div>;
  if (standalone && !desktop.pet) return null;
  const surfaceLabel = standalone ? (zh ? `${companion.name}的桌面陪伴` : `Desktop companion · ${companion.name}`)
    : zh ? `与${companion.name}会面` : `Meet ${companion.name}`;
  return createPortal(<BotMeetingPresence.Provider value={rememberedPresence}><BotMeetingSession.Provider value={sessionId}><BotCallDocument.Provider value={desktop.surface}><div className={`bot-call-overlay${desktop.pet ? ' is-desktop-pet' : ''}${compactPet ? ' is-pet-compact' : ''}`}><section ref={box} className={`bot-call-window is-${phase}${fullBody ? " is-full-body" : ""}${showPortrait ? ' is-static-portrait' : ''}`} role="dialog" aria-modal={!desktop.pet} aria-label={surfaceLabel} onKeyDown={keyboard} onPaste={event => { if (conversationId && mediaApi && isBotFilePaste(event.clipboardData, () => mediaApi?.hasClipboardFiles?.(conversationId) ?? false)) { event.preventDefault(); event.stopPropagation(); void addFiles(undefined, true); } }} onDragOver={event => { if (conversationId && mediaApi && event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); const paths = mediaApi?.getDroppedFilePaths([...event.dataTransfer.files]); if (paths?.length) void addFiles(paths); } }}>
    {!desktop.pet && <header className="bot-call-header">
      <div className="bot-call-heading">{phase === 'ringing' ? <span className="bot-call-brand">WORLDLINE · {zh ? '伙伴会面' : 'COMPANION'}</span> : <BotAvatar companion={companion} />}<strong>{companion.name}</strong></div>
      {phase === 'ringing' ? <span className="bot-call-mode">{zh ? '文字 / 语音输入' : 'Text / voice input'}</span>
        : <nav className="bot-call-meeting-controls" aria-label={zh ? '通话控制' : 'Call controls'}>{meetingControls}</nav>}
      <button type="button" className="bot-call-close" aria-label={zh ? '结束并关闭会面' : 'End and close'} onClick={hangup}>×</button>
    </header>}
    {phase === 'ringing' ? <div className="bot-call-ringing"><div className="bot-call-dial-orbit"><BotAvatar companion={companion} large /></div><h2>{companion.name}</h2><p>{zh ? '等待你接通' : 'Ready when you are'}</p><small>{zh ? `${remaining} 秒后自动结束` : `Ends automatically in ${remaining}s`}</small>
      <div className="bot-call-dial-actions"><button className="bot-call-hangup" onClick={hangup}><BotIcon name="phone-off" /><span>{zh ? '取消' : 'Cancel'}</span></button><button className="bot-call-accept" data-call-accept disabled={connecting} onClick={() => void connect()}><BotIcon name="phone" /><span>{connecting ? (zh ? '接通中…' : 'Connecting…') : (zh ? '接通' : 'Connect')}</span></button></div>
      <button className="bot-call-ring-volume" onClick={() => setMuted(value => !value)} aria-pressed={muted}><BotIcon name="volume" />{muted ? zh ? '开启铃声' : 'Unmute ringtone' : zh ? '静音铃声' : 'Mute ringtone'}</button>
      {audioBlocked && <button className="bot-call-ring-retry" onClick={() => ringtoneRetry.current?.()}>{zh ? '播放铃声' : 'Play ringtone'}</button>}
      {sendError && <div className="bot-call-ring-error" role="alert"><BotErrorNotice message={sendError} zh={zh} /></div>}
    </div> : <><div className="bot-call-connected"><div className="bot-call-scene" style={{ backgroundImage: background }}>
      {!desktop.pet && <div className="bot-call-scene-shade" />}
      {meeting?.model && !modelError && !(standalone && compactPet) && <><BotLive2DStage model={meeting.model} name={companion.name} desktopPet={desktop.pet} hidden={hideLiveModel} framing={framing} onReady={ready} onError={failed} />{!hideLiveModel && !control && <p className="bot-call-loading" role="status">{zh ? '正在准备形象…' : 'Preparing the character…'}</p>}</>}
      {showPortrait && <div className="bot-call-portrait"><div className="bot-call-portrait-frame"><BotAvatar companion={companion} large /></div><h2>{companion.name}</h2></div>}
      {meeting && <BotCallDialogue key={stage.generation} turn={turn} messages={messages} baseline={meeting.baseline} ignored={stage.ignored} connectedAt={connectedAt}
        progressTarget={desktop.pet ? petStatusRow : undefined}
        avatarMessages={compactPet ? { open: messagesOpen, onClose: closeMessages, onChange: recordMessageStatus } : undefined}
        companionId={companion.id} activeAtConnect={meeting.activeAtConnect}
        speechApi={api} conversationId={conversationId} muted={speechMuted} voiceHold={pushToTalkBusy} speechStop={stopReplySpeech}
        catalog={meeting.model?.assets} stage={meeting.stage} control={control} modelLoading={!hideLiveModel && hasLiveModel && !control}
        hideDialogue={!!interactionsPanel || topicPanelOpen || desktop.pet && hudMenu} desktopPet={desktop.pet} zh={zh}
        interrupted={stage.interrupted} onPresent={recordPresentation} onPlayback={recordPlayback} onInterrupt={() => { void interrupt(); }} onNotice={setNotice}
        extra={question?.execution && <div className="bot-message-progress"><BotExecutionDetails execution={question.execution}
          locale={locale} questionSender={companion.name} companion={companion} onOpenUrl={onOpenUrl} onAnswer={(id, text) => answer(question.id, id, text)} /></div>} />}
      {!desktop.pet && hudMenu && meetingMenu}
      {notice && <button className="bot-call-notice" role="status" onClick={() => setNotice('')}>{notice} ×</button>}
    </div>{interactionsPanel && <div className="bot-call-interaction-panel">{interactionsPanel}</div>}</div>
    {desktop.pet && (compactPet || !composerExpanded) && <button type="button" className={`bot-call-input-entry ${compactPet ? 'bot-call-compact-anchor' : 'bot-call-character-anchor'}`} data-pet-drag=""
      aria-expanded={hudMenu} aria-controls={hudMenu ? shortcutsId : undefined} aria-label={shortcutsLabel} title={`${companion.name} · ${shortcutsLabel}`}
      data-new-message={!!newMessage && !hudMenu || undefined} aria-description={newMessage}
      aria-disabled={voiceInputActive || undefined} onClick={toggleShortcuts}>
      {compactPet ? <BotAvatar companion={companion} /> : <img src={startupLogo} alt="" draggable={false} />}
    </button>}
    {desktop.pet && hudMenu && <div id={shortcutsId} ref={setShortcuts} className="bot-pet-shortcuts" role="group" aria-label={shortcutsLabel}>
      <button type="button" className="bot-pet-chat" aria-label={expandLabel} title={expandLabel}
        onClick={() => { setHudMenu(false); setComposerExpanded(true); }}><BotIcon name="chat" /></button>
      {compactPet && <button type="button" className="bot-pet-messages" aria-label={messagesLabel} aria-description={newMessage}
        title={messageStatus === 'empty' ? (zh ? '暂无消息' : 'No messages yet') : newMessage ?? messagesLabel}
        disabled={messageStatus === 'empty'} data-new-message={!!newMessage || undefined}
        onClick={() => { setHudMenu(false); setMessagesOpen(true); }}><BotIcon name="mail" /></button>}
      <button type="button" className="bot-pet-switch" aria-label={switchLabel} title={switchLabel}
        onClick={toggleCompact}><BotIcon name={compactPet ? 'portrait' : 'orb'} /></button>
      {speechButton}
      {!compactPet && control && <button type="button" className="bot-pet-appearance" aria-label={interactionsLabel} title={interactionsLabel}
        onClick={() => { setHudMenu(false); setInteractions(true); }}><BotIcon name="frame" /></button>}
    </div>}
    <div className={`bot-call-dock${composerExpanded ? '' : ' is-collapsed'}`} ref={dock}>
      {mediaApi?.desktopCaptureSupported && <div className="bot-capture-controls-row" ref={setPetCaptureControls} />}
      {(desktop.pet || mediaApi?.desktopCaptureSupported || pushToTalkStatus) && <div className="bot-call-status-row" ref={setPetStatusRow}>{pushToTalkStatus}</div>}
      {(composerExpanded || mediaApi?.desktopCaptureSupported) && <div className="bot-call-input-group" hidden={!composerExpanded}>
      {topics}
    <div className="bot-call-composer-host">
      <BotMeetingObservations.Provider value={() => setObservationRoom(directId)}>
      <BotComposer botApi={api} meeting locale={locale} draft={draft} setDraft={setDraft} onUserActivity={inputActivity} onTypingActivity={setTyping} disabled={!conversationId} busy={sending || attachingBrowser} group={false} world={false} conversationId={conversationId}
        pushToTalkShortcut={!!api.onPushToTalk} voiceCaptureBusy={pushToTalkBusy}
        panel={null} setPanel={() => undefined} send={() => submit()} mediaApi={mediaApi} attachments={files} addingFiles={importing}
        desktopCapture={desktop.captureReady ? { surface: desktop.pet ? 'pet' : 'chat', companionName: companion.name, attach: attachFiles, statusTarget: petStatusRow, controlsTarget: petCaptureControls,
          interacting: chatInteracting || typing || sending || presenting || voiceInputActive || pushToTalkBusy } : undefined}
        addFiles={() => addFiles()} removeFile={id => setFiles(current => current.filter(file => file.id !== id))} sendSticker={media => submit(media)}
        topicControls={<BotAppAttachments locale={locale} chatApps={chatApps} onOpenUrl={onOpenUrl} onOpenBrowserContext={onOpenBrowserContext} onError={setSendError} />}
        extraTools={<><BotApps locale={locale} disabled={sending || attachingBrowser || !conversationId} browserApi={browserApi} chatApps={chatApps} />{inputActions}</>}
        compact status={composerStatus} onVoiceInputActivity={setVoiceInputActive} />
      </BotMeetingObservations.Provider>
    </div></div>}{!desktop.pet && !composerExpanded && <button type="button" className="bot-call-input-entry" aria-expanded="false"
      aria-label={expandLabel} title={expandLabel}
      onClick={() => { setHudMenu(false); setComposerExpanded(true); }}><img src={startupLogo} alt="" draggable={false} /></button>}
    </div></>}
  </section></div>{observationRoom === directId && <BotPresenceObservations key={JSON.stringify([directId,companion.id])} api={api}
    conversationId={directId} companionId={companion.id} companionName={companion.name} zh={zh} showMain={desktop.pet} onClose={() => setObservationRoom(undefined)} />}
  </BotCallDocument.Provider></BotMeetingSession.Provider></BotMeetingPresence.Provider>, desktop.host);
}
