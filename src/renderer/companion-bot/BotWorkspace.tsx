import { clearBotCallPreferences, hasStoredCallPreferences, readBotCallPreferences } from './call-preferences';
import { Fragment, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorldlineBoxShellApi } from '../../shared/external-url';
import type { BotPresenceResume } from '../../shared/companion-bot-media';
import type { BotCompanion, BotEvent, BotMessage, BotParticipationMode, BotRequest, BotResponse, BotSnapshot, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { useLocale } from '../i18n';
import { exactLocalTime, localClock, localDay, nearbyDay } from './bot-date';
import { BotTime } from './BotTime';
import { useBotToday } from './use-bot-today';
import { useDialogFocusTrap } from '../use-dialog-focus-trap';
import { isImeKeyboardEvent } from '../ime-safe-dismiss';
import './bot-workspace.css';
import './bot-group-chat.css';
import './bot-atmosphere.css';
import './bot-profile-photo.css';
import { BotWorldScene } from './BotWorldScene';
import { BotSystemNotice, messageNotice } from './BotSystemNotice';
import { BotMessageBody } from './BotMessageBody';
import { chatDisplayOrder } from '../../shared/companion-chat-order';
import { chatTimeline } from '../../shared/companion-chat-timeline';
import { BotTurnItem } from './BotTurnItem';
import { BotExecutionDetails } from './BotExecutionDetails';
import { BotPeerAvatar } from './BotPeerAvatar';
import { BotPeerDock } from './BotPeerDock';
import { BotAvatar } from './BotAvatar';
import { BotCallWindow } from './BotCallWindow';
import { desktopPetApi } from './call-pet';
import { BotPresenceSummary, BotPresenceText } from './BotPresence';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import { BotTurnList } from './BotTurnList';
import { BotQuestionDock } from './BotQuestionDock';
import type { BotChatTurn, BotMemoryApproval } from '../../shared/companion-bot';
import { orderBotConversations } from '../../shared/bot-conversation-order';
import { ContextMenuItem, ContextMenuSection, LocalContextMenu } from '../context-menu';
import { BotDeleteCompanion } from './BotDeleteCompanion';
import { BotCompanionEditor, type BotCompanionEditorDraft, type BotCompanionSettingsSection } from './BotCompanionEditor';
import { BotGroupMembers } from './BotGroupMembers';
import {
  BotDirectory, BotDirectoryAdd, ContactGroupDialog, ContactMoveMenu,
  type DirectoryMenu, type ContactGroupEdit, type ContactGroupRequest,
} from './BotDirectory';
import { useBotConversationUpdates } from './BotConversationActivity';
import './bot-peer-observation.css';
import { BotComposer, BotSpeechMuteButton, useBotInputActivity } from './BotComposer';
import { BotTopicBar } from './BotTopicBar';
import { WorkWindow } from './BotTopicWork';
import { BotNativeApproval } from './BotNativeApproval';
import { BotTopicPicker } from './BotTopicPicker';
import { BotIcon } from './BotIcon';
import { BotAppAttachments, BotApps, BotMessageApps } from './BotApps';
import { useBotChatApps } from './useBotChatApps';
import type { BotAppId } from '../../shared/companion-apps';
import { BotPersonalComputer, type ComputerWindow } from './BotPersonalComputer';
import { useVideoSurface } from './BotVideoCard';
import { useInlineMusicSurface, useStopComputerMusic } from '../music/MusicProvider';
import { BotBrowserContextPicker } from './BotBrowserContext';
import type { BrowserPageContext } from '../../shared/browser-page-context';
import type { WorldlineBoxBrowserApi } from '../../shared/browser';
import { BotHistoryDialog } from './BotHistoryPanel';
import { BotReplyTiming } from './BotReplyTiming';
import { BotReplyProgressIndicator, botReplyProgressLabel } from './BotReplyProgress';
import { MemoryCatalogCache } from './memory-catalog-cache';
import { BotMemoryWorkspace } from './BotMemoryWorkspace';
import { BotMessageMemoryPanel, type MessageMemoryTab } from './BotMessageMemoryPanel';
import type { BotMediaRef, WorldlineBoxBotMediaApi } from '../../shared/companion-bot-media';
import { BotCompanionSources, BotRoomTitle, BotSourceTag, companionName, companionSources, conversationName, sameCompanion } from './BotCompanionSource';
import { BotChatContext } from './BotChatContext';
import { BotNotifications, PendingCount, pendingReminders, type NotificationScope, type PendingItem } from './BotPendingActions';
import { BotExecutorNotice } from './BotExecutorNotice';
import { BotChatWelcomeHint } from './BotChatWelcomeHint';
import { BotDshBindingDialog } from './BotDshBindingDialog';
import { BotDiagnostics, BotErrorNotice } from './BotErrorNotice';
import { hasSharedDshBinding, useBotDshBindings } from './useBotDshBindings';
import { isBotFilePaste } from './clipboard-paste';
import { useBotSpeech } from './useBotSpeech';
import { useBotPushToTalk, type BotPushToTalkTarget } from './useBotPushToTalk';
import type { WorldlineBoxDshLauncherApi } from '../../shared/dsh-launcher';
const ignoreLink = () => undefined;
const MESSAGE_WINDOW_LIMIT = 400;
type MessageMemoryAnchor = {
  conversationId: string; messageId: string; senderId: string; eventId: string;
  destination?: { companionId: string; tab: MessageMemoryTab; noteId?: string; query?: string };
};

function inspectableMessage(message: BotMessage, owners: readonly BotCompanion[]) {
  if (!message.id || message.senderId === 'user' || message.status === 'queued') return false;
  if ((message.status === 'failed' || message.status === 'cancelled') && !message.eventId) return false;
  return owners.some(owner => owner.id === message.senderId);
}
const SIDEBAR_PAGE_SIZE = 40;
const speechMuteKey = 'worldlinebox.companions.speech-muted.v1';
const topicViewKey = 'worldlinebox.companions.current-topic-rooms.v1';
function savedTopicViews(): string[] {
  try {
    const rooms: unknown = JSON.parse(localStorage.getItem(topicViewKey) ?? '[]');
    return Array.isArray(rooms) ? rooms.filter((room): room is string => typeof room === 'string') : [];
  } catch { return []; }
}
interface UserIdentity { name: string; bio: string; avatar?: string }

function UserProfileDialog({ initial, zh, request, close }: {
  initial: UserIdentity; zh: boolean; request(input: BotRequest): Promise<BotResponse>; close(): void;
}) {
  useDialogFocusTrap(true, 'user-profile');
  const [name, setName] = useState(initial.name), [bio, setBio] = useState(initial.bio);
  const [avatar, setAvatar] = useState(initial.avatar), [error, setError] = useState('');
  const [reading, setReading] = useState(false), [saving, setSaving] = useState(false);
  const chooser = useRef<HTMLInputElement>(null), reader = useRef<FileReader | null>(null);
  const title = zh ? '我的资料' : 'My profile';
  const pickLabel = avatar ? (zh ? '更换头像' : 'Change photo') : (zh ? '添加头像' : 'Add photo');
  useEffect(() => () => { if (reader.current) { reader.current.onloadend = null; reader.current.abort(); } }, []);
  function pick(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 2 * 1024 ** 2) {
      setError(zh ? '请选择不超过 2 MB 的 PNG、JPEG 或 WebP 图片。' : 'Choose a PNG, JPEG or WebP up to 2 MB.');
      return;
    }
    const next = new FileReader();
    reader.current = next;
    setError(''); setReading(true);
    next.onloadend = () => {
      reader.current = null; setReading(false);
      if (typeof next.result === 'string') setAvatar(next.result);
      else setError(zh ? '无法读取图片，请重新选择。' : 'Could not read the image. Choose another file.');
    };
    next.readAsDataURL(file);
  }
  async function save() {
    if (reading || saving || !name.trim()) return;
    setSaving(true); setError('');
    const result = await request({ type: 'user.identity', name: name.trim(), bio,
      ...(avatar !== initial.avatar && { avatar: avatar ?? null }) });
    if (result.ok) close();
    else { setSaving(false); setError(result.error || (zh ? '无法保存资料。' : 'Could not save your profile.')); }
  }
  return <div className="bot-history-backdrop" onMouseDown={event => { if (event.currentTarget === event.target && !saving) close(); }}>
    <form className="bot-identity-dialog" role="dialog" aria-modal="true" aria-label={title}
      onKeyDown={event => {
        if (event.key === 'Escape' && !isImeKeyboardEvent(event.nativeEvent)) {
          event.stopPropagation(); if (!saving) close();
        }
      }} onSubmit={event => { event.preventDefault(); void save(); }}>
      <h2>{title}</h2>
      <p>{zh ? '当前聊天中的伙伴可以按需查看你的资料。启用「盒子」后，你可以让伙伴代填称呼、头像和个人介绍，修改对所有伙伴生效。' : 'All companions share this profile. With Box enabled, you can ask a companion to update your name, photo or bio.'}</p>
      <section className="bot-profile-photo" aria-busy={reading}>
        <span>{avatar ? <img alt={zh ? '头像预览' : 'Photo preview'} src={avatar} /> : <BotIcon name="profile" />}</span>
        <div>
          <button type="button" disabled={reading || saving} onClick={() => chooser.current?.click()}>{reading ? (zh ? '读取中…' : 'Reading…') : pickLabel}</button>
          {avatar && <button type="button" disabled={reading || saving} onClick={() => { setAvatar(undefined); setError(''); }}>{zh ? '移除头像' : 'Remove photo'}</button>}
          <input hidden ref={chooser} type="file" aria-label={pickLabel} accept="image/png,image/jpeg,image/webp"
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) pick(file); }} />
          <small>{zh ? 'PNG、JPEG 或 WebP，最大 2 MB' : 'PNG, JPEG or WebP up to 2 MB'}</small>
        </div>
      </section>
      <label>{zh ? '伙伴怎么称呼你' : 'What companions should call you'}<input data-dialog-initial-focus="true" required maxLength={80} disabled={saving} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>{zh ? '个人介绍' : 'About you'}<textarea rows={4} maxLength={800} disabled={saving} value={bio} onChange={event => setBio(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div><button type="button" disabled={saving} onClick={close}>{zh ? '取消' : 'Cancel'}</button><button disabled={reading || saving || !name.trim()} type="submit">{zh ? '保存' : 'Save'}</button></div>
    </form>
  </div>;
}

function ConversationTime({ value, zh }: { value: string; zh: boolean }) {
  const today = useBotToday();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const stamp = date.toDateString() === new Date(today).toDateString()
    ? localClock(date)
    : nearbyDay(date, zh, today) ?? localDay(date);
  return <time dateTime={value} title={exactLocalTime(date)}>{stamp}</time>;
}

const messageDay = (createdAt: string) => {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? '' : localDay(date);
};
const copy = {
  'zh-CN': { title: '伙伴', add: '新伙伴', group: '新群聊', world: '世界频道', chats: '消息', contacts: '通讯录', empty: '选择一位伙伴开始聊天',
    intro: '对话会一直保留在这里。伙伴通过 DSH 会话回复、查询记忆并完成工作。', send: '发送', placeholder: '发消息，Enter 发送，Shift + Enter 换行',
    name: '名字', persona: '人格与相处方式', create: '创建', save: '保存', cancel: '取消', settings: '模型设置', memory: '记忆',
    search: '查询', remember: '记住', memoryPlaceholder: '查询过去的事实，或保存一条明确的信息', stop: '停止', more: '查看更早消息',
    groupTitle: '聊天名称', members: '参与伙伴', loading: '正在打开伙伴…', unavailable: '伙伴服务尚未连接', edit: '角色卡',
    working: '正在回复', queued: '等待回复', failed: '回复失败', cancelled: '已停止', worldEvent: '发布世界事件', ready: '已就绪', boot: '按需启动',
    close: '关闭', noMemory: '没有匹配的记忆', runtime: '运行信息', memoryEngine: 'VCP Memory 记忆', error: '操作失败，请稍后重试。', user: '我', connected: '持续对话', scene: '世界场景',

    memoryRecords: '记忆记录', forget: '忘记', withdrawn: '已撤回这条记忆的使用', noRecords: '还没有记忆记录', saved: '已保存', indexed: '可召回', indexing: '索引处理中', indexFailed: '索引失败', owner: '伙伴',
    latest: '回到最新', newer: '有新消息', loadingLatest: '正在读取最新消息…',
    replyMode: '参与方式', automatic: '智能参与', all: '全体讨论', mentions: '仅点名回应', mentionHint: '@姓名 点名，@所有人 邀请全体',
    find: '搜索', space: '伙伴',
    reference: '形象设定', sharedIdentity: '两种形象，同一位大肥鱼。聊天与记忆始终相连。', keyboard: 'Enter 发送 · Shift + Enter 换行',
    private: '私聊', memoryHint: '回想曾经聊过的事，也可以保存或撤回一条记忆。'
  },
  en: { title: 'Companions', add: 'New companion', group: 'New group', world: 'World channel', chats: 'Messages', contacts: 'Directory', empty: 'Choose a companion to start',
    intro: 'Your conversation stays here. Companions use DSH sessions to reply, recall memories and complete work.', send: 'Send', placeholder: 'Message · Enter to send · Shift + Enter for a new line',
    name: 'Name', persona: 'Personality and relationship', create: 'Create', save: 'Save', cancel: 'Cancel', settings: 'Model settings', memory: 'Memory',
    search: 'Search', remember: 'Remember', memoryPlaceholder: 'Find past facts or save something specific', stop: 'Stop', more: 'Earlier messages',
    groupTitle: 'Chat name', members: 'Participants', loading: 'Opening companions…', unavailable: 'Companion service is not connected', edit: 'Character card',
    working: 'Responding', queued: 'Queued', failed: 'Reply failed', cancelled: 'Stopped', worldEvent: 'Publish world event', ready: 'Ready', boot: 'Starts when needed',
    close: 'Close', noMemory: 'No matching memories', runtime: 'Runtime', memoryEngine: 'VCP Memory', error: 'The operation failed. Try again.', user: 'Me', connected: 'Continuous conversation', scene: 'World scene',

    memoryRecords: 'Memory records', forget: 'Forget', withdrawn: 'This memory has been withdrawn from use', noRecords: 'No memory records yet', saved: 'Saved', indexed: 'Available for recall', indexing: 'Indexing', indexFailed: 'Indexing failed', owner: 'Companion',
    latest: 'Back to latest', newer: 'New messages', loadingLatest: 'Loading latest messages…',
    replyMode: 'Participation', automatic: 'Smart participation', all: 'Everyone', mentions: 'Mentions only', mentionHint: '@Name to address someone · @all for everyone',
    find: 'Search', space: 'Companions',
    reference: 'Character reference', sharedIdentity: 'Two appearances, one companion. Your conversation and memories stay together.', keyboard: 'Enter to send · Shift + Enter for a new line',
    private: 'Direct chat', memoryHint: 'Recall your conversations, save a memory, or withdraw one.'
  },
};

/** A conversation UI backed by one durable event runtime, with no legacy topic/job controllers. */
export function BotWorkspace({ presenceResume, onResumeConsumed, unread, notificationTarget, clearTarget, covered, api, mediaApi, launcherApi, browserApi, browserContext, onOpenBrowserContext, onComputerHost, onComputerSettings, onComputerCapture, onOpenAssets, onOpenNetwork, onOpenLauncher, onOpenSettings, revealAppLog, onOpenUrl = ignoreLink, onDesktopPetChange, isActive = true }: { presenceResume?: BotPresenceResume; onResumeConsumed?(): void; unread?: Record<string, number>; notificationTarget?: { room: string }; clearTarget?(): void; covered?: boolean; api?: WorldlineBoxBotApi; mediaApi?: WorldlineBoxBotMediaApi; launcherApi?: WorldlineBoxDshLauncherApi; browserApi?: WorldlineBoxBrowserApi; browserContext?: BrowserPageContext; onOpenBrowserContext?(id: string): void; onOpenAssets?():void; onOpenNetwork?():void;
  onComputerSettings?(category:'general'|'appearance'|'plugins'):void;
  onComputerCapture?(task:'screenshot'|'recording'):void;
  onComputerHost?(value:{label:string;back:string;resume():void}):void; onOpenLauncher?():void; onOpenSettings(): void; revealAppLog?(): Promise<{ ok: boolean }>; onOpenUrl?(url: string): void; onDesktopPetChange?(active: boolean): void; isActive?: boolean }) {
  const { locale } = useLocale(), t = copy[locale];
  const bindings = useBotDshBindings(launcherApi);
  const [dismissedBinding, setDismissedBinding] = useState('');
  const [snapshot, setSnapshot] = useState<BotSnapshot>(), [selected, setSelected] = useState(''), [error, setError] = useState('');
  const inputActivity = useBotInputActivity(api, selected);
  const speech = useBotSpeech(api, setError);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(''), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const [traceMessageId, setTraceMessageId] = useState('');
  const stopSpeech = speech.stop;
  const [speechMuted, setSpeechMuted] = useState(() => {
    try { return localStorage.getItem(speechMuteKey) === 'true'; } catch { return false; }
  });
  const changeSpeechMute = (muted: boolean) => {
    if (muted) stopSpeech();
    setSpeechMuted(muted);
    try { localStorage.setItem(speechMuteKey, String(muted)); } catch { /* Keep the choice for this window. */ }
  };
  useEffect(() => stopSpeech, [selected, stopSpeech]);
  const [sourceChoice, setSourceChoice] = useState({ room: '', id: '' });
  const [topicOnlyRooms, setTopicOnlyRooms] = useState(savedTopicViews);
  const [peerTopic, setPeerTopic] = useState<{id:string;title:string;roomId:string}>();
  const [peerTopicsOpen, setPeerTopicsOpen] = useState(false);
  const locatedHistory = useRef(false);
  const [showingLocatedHistory, setShowingLocatedHistory] = useState(false);
  const markLocatedHistory = useCallback((located: boolean) => {
    locatedHistory.current = located;
    setShowingLocatedHistory(located);
  }, []);
  const [identity, setIdentity] = useState<UserIdentity>();
  const [loadingIdentity, setLoadingIdentity] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [streams, setStreams] = useState<Record<string, string>>({});
  const [selectedQuestion, setSelectedQuestion] = useState<string>();
  const [workWindow, setWorkWindow] = useState<{mode:'plan'|'view';focusId?:string}>();
  const [roomMenu,setRoomMenu] = useState<DirectoryMenu>();
  const [messageMenu,setMessageMenu] = useState<{id:string;x:number;y:number;anchor:HTMLElement;excerpt?:string}>();
  const menuRoom = roomMenu && snapshot?.conversations.find(room => room.id === roomMenu.id);
  const [contactMenu,setContactMenu] = useState<DirectoryMenu & {moving?:boolean}>();
  const [groupEdit,setGroupEdit] = useState<ContactGroupEdit>();
  const menuContact = contactMenu && snapshot?.companions.find(person => person.id === contactMenu.id);
  const [deleteTarget, setDeleteTarget] = useState<BotCompanion>();
  const [dialog, setDialog] = useState<'companion' | 'group' | 'world' | null>(null), [editing, setEditing] = useState<BotCompanion>();
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [editorSection, setEditorSection] = useState<BotCompanionSettingsSection>('templates');
  const dialogEpoch = useRef(0);
  const closeDialog = useCallback(() => { ++dialogEpoch.current; setDialog(null); setEditing(undefined); }, []);
  const [surface, setPanel] = useState<'memory' | 'history' | null | MessageMemoryAnchor | {companionId:string;conversationId:string;experiences:boolean}>(null);
  const [reviewTarget, setReviewTarget] = useState<BotMemoryApproval>();
  const contactMemory = surface && typeof surface === 'object' && 'experiences' in surface ? surface : null;
  const memoryContact = contactMemory && snapshot?.companions.find(person=>person.id===contactMemory.companionId);
  const messageMemory = surface && typeof surface === 'object' && 'messageId' in surface ? surface : null;
  const memoryDestination = messageMemory?.destination;
  const localOwners = useMemo(() => {
    const room = snapshot?.conversations.find(item => item.id === selected);
    if (!room || !['direct', 'group'].includes(room.kind) || room.dissolvedAt || room.userRole === 'observer' || !room.memberIds.includes('user')) return [];
    return snapshot?.companions.filter(owner => room.memberIds.includes(owner.id) && !owner.linked && owner.enabled !== false) ?? [];
  }, [snapshot?.companions, snapshot?.conversations, selected]);
  const messageOwners = useMemo(() => {
    if (!messageMemory || messageMemory.conversationId !== selected || !snapshot ||
        snapshot.chatRuntime?.hiddenMessageIds?.includes(messageMemory.messageId)) return [];
    const source = snapshot.messages.find(row => row.id === messageMemory.messageId && row.conversationId === selected &&
      row.eventId === messageMemory.eventId && row.senderId === messageMemory.senderId);
    if (!source || !inspectableMessage(source, localOwners)) return [];
    if (messageMemory.destination && messageMemory.destination.companionId !== source.senderId) return [];
    return localOwners.filter(owner => owner.id === source.senderId);
  }, [messageMemory, localOwners, snapshot, selected]);
  const panel = typeof surface==='object' ? (memoryContact || messageOwners.length ? 'memory' : null) : surface;
  const bell = useRef<HTMLButtonElement>(null), notificationId = useId();
  const [notifications, setNotifications] = useState<NotificationScope>();
  const closeNotifications = useCallback(()=>setNotifications(undefined),[]);
  const [memoryCatalog] = useState(() => new MemoryCatalogCache());
  type CallTarget = { conversationId: string; companionId: string; editorEpoch?: number; resume?: BotPresenceResume; sessionId: string; desktop?: boolean };
  const [callTarget, setCallTarget] = useState<CallTarget>();
  const callSlot = useRef<CallTarget>(undefined);
  const releaseCall = useCallback((endPresence = false) => {
    const held = callSlot.current;
    if (!held) return;
    callSlot.current = undefined;
    const session = { conversationId: held.conversationId, sessionId: held.sessionId };
    void api?.request(held.desktop
      ? { type: 'desktop.release', ...session, ...(endPresence && { endPresence: true }) }
      : { type: 'call.release', ...session }).catch(() => undefined);
  }, [api]);
  useEffect(() => releaseCall, [releaseCall]);
  const reserveSession = async (target: Omit<CallTarget, 'sessionId'>) => {
    if (!api || callSlot.current) return;
    const held = { ...target, sessionId: crypto.randomUUID() };
    callSlot.current = held;
    try {
      const result = await api.request({ type: held.desktop ? 'desktop.reserve' : 'call.reserve', conversationId: held.conversationId, sessionId: held.sessionId });
      if (callSlot.current !== held) return;
      if (!result.ok) throw Error(result.error || t.error);
      if (held.desktop) updatePetMode(true);
      setCallTarget(held);
    } catch (reason) { if (callSlot.current === held) { releaseCall(); setError(reason instanceof Error ? reason.message : t.error); } }
  };
  const [desktopPet, setDesktopPet] = useState(false);
  const [chatTyping, setChatTyping] = useState(false), [chatVoice, setChatVoice] = useState(false);
  const updatePetMode = useCallback((active: boolean) => {
    setDesktopPet(active);
    onDesktopPetChange?.(active);
  }, [onDesktopPetChange]);
  const [callDrafts, setCallDrafts] = useState<Record<string, string>>({});
  const closeCall = useCallback((endPresence = true) => { releaseCall(endPresence); setCallTarget(undefined); updatePetMode(false); }, [updatePetMode, releaseCall]);
  const openCallUrl = useCallback((url: string) => { if (!desktopPet) closeCall(); onOpenUrl(url); }, [closeCall, desktopPet, onOpenUrl]);
  const openCallBrowserContext = (id: string) => { if (!desktopPet) closeCall(); onOpenBrowserContext?.(id); };
  const [showWorld, setShowWorld] = useState(false);
  const [managedGroup, setManagedGroup] = useState('');
  const showMembers = managedGroup ? snapshot?.conversations.find(room=>room.id===managedGroup && room.kind==='group') : undefined;
  const [chatFilter,setChatFilter] = useState<'all'|'direct'|'group'|'peer'|'world'|'active'|'archived'>('all');
  const [pinsFirst,setPinsFirst] = useState(() => { try { return localStorage.getItem('bot-sidebar-order') === 'pins'; } catch { return false; } });
  const saveOrder = (pins:boolean) => { setPinsFirst(pins); try { localStorage.setItem('bot-sidebar-order',pins?'pins':'recent'); } catch { /* In-memory preference remains usable. */ } };
  const peerOnly = chatFilter==='peer';
  const [joiningPeer, setJoiningPeer] = useState('');
  type ChatLocation = Pick<BotChatTurn, 'conversationId' | 'state' | 'sourceId' | 'sourceSequence' | 'replyId'> & { approvalId?:string };
  const activityTarget = useRef<ChatLocation | undefined>(undefined);
  const joiningPeers = useRef(new Set<string>());
  const [compactContext, setCompactContext] = useState(() => window.matchMedia?.('(max-width: 1150px)').matches ?? false);
  const [contextPreference, setContextPreference] = useState<{wide?:boolean; compact?:boolean}>({});
  const contextMode = compactContext ? 'compact' : 'wide';
  const showContext = contextPreference[contextMode] ?? !compactContext;
  const setShowContext = (open:boolean) => setContextPreference(previous=>({...previous,[contextMode]:open}));
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 1150px)');
    if (!query) return;
    const resize = () => setCompactContext(query.matches);
    resize();
    query.addEventListener('change',resize);
    return () => query.removeEventListener('change',resize);
  }, []);
  const [contactQuery, setContactQuery] = useState('');
  const [sidebarView, setSidebarView] = useState<'chats' | 'contacts'>('chats');
  const [sidebarPaging, setSidebarPaging] = useState({ key: '', page: 0 });
  const [pinning, setPinning] = useState<Record<string, boolean>>({});
  const [draftFiles, setDraftFiles] = useState<Record<string, BotMediaRef[]>>({}), [imports, setImports] = useState<Record<string, boolean>>({});
  const [dismissedBrowserContext, setDismissedBrowserContext] = useState('');
  const browserPicker = browserContext?.referenceId !== dismissedBrowserContext ? browserContext : undefined;
  const [draggingFiles, setDraggingFiles] = useState(false), activeImports = useRef(new Set<string>());
  const locateAfterRender = useRef<string | undefined>(undefined);
  const [browsingHistory, setBrowsingHistory] = useState(false), [newMessages, setNewMessages] = useState(false), [loadingLatest, setLoadingLatest] = useState(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const followingLatest = useRef(true);
  const selectedRef = useRef(selected), generation = useRef(0), refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const snapshotRef = useRef(snapshot), selectionEpoch = useRef(0), opening = useRef(0), sending = useRef(false), paging = useRef(false);
  const sendAttempts = useRef(new Map<string, { content: string; requestId: string; kind: 'message' | 'world'; attachmentIds: string[]; input?:BotRequest }>());
  const windowEpoch = useRef(0), historyMode = useRef(false), latestSeen = useRef(0), jumping = useRef(false), refreshAfterJump = useRef(false);
  const switchingTopic = useRef<BotRequest>(undefined);
  const preserveScroll = useRef<{ messageId?: string; offset: number; top: number } | undefined>(undefined);
  const scroll = useRef<HTMLDivElement>(null);
  const followLatest = useCallback(() => {
    followingLatest.current = true;
    setScrolledAway(false);
    setNewMessages(false);
  }, []);
  useLayoutEffect(() => { snapshotRef.current = snapshot; }, [snapshot]);
  const migratedAppearance = useRef(new Set<string>());
  useEffect(() => {
    if (!api) return;
    for (const { id } of snapshot?.companions ?? []) {
      if (id.startsWith('linked-') || builtinBotCompanion(id) || migratedAppearance.current.has(id)) continue;
      migratedAppearance.current.add(id);
      if (hasStoredCallPreferences(id)) {
        void api.request({ type:'companion.appearance.migrate', companionId:id, legacy:readBotCallPreferences(id) })
          .then(result => { if (!result.ok) migratedAppearance.current.delete(id); })
          .catch(() => migratedAppearance.current.delete(id));
      }
    }
  }, [api, snapshot?.companions]);
  const draft = drafts[selected] ?? '';
  const starterField = useRef<HTMLTextAreaElement>(null);
  const setDraft = (value: string) => { const origin = selectedRef.current; setDrafts(current => ({ ...current, [origin]: value })); };
  const invalidate = useCallback(() => { ++generation.current; }, []);
  const resetTranscript = useCallback(() => {
    ++windowEpoch.current; historyMode.current = false; latestSeen.current = 0; jumping.current = false; refreshAfterJump.current = false; paging.current = false; preserveScroll.current = undefined;
    markLocatedHistory(false); locateAfterRender.current = undefined;
    followLatest(); setBrowsingHistory(false); setLoadingLatest(false); setStreams({});
  }, [followLatest, markLocatedHistory]);
  const selectConversation = useCallback((id: string) => {
    if (id === selectedRef.current) return;
    if (!desktopPet) closeCall();
    activityTarget.current = undefined;
    selectedRef.current = id; ++selectionEpoch.current; ++generation.current;
    resetTranscript(); switchingTopic.current = undefined;
    setSelectedQuestion(undefined); setReviewTarget(undefined); setNotifications(undefined); setMessageMenu(undefined); setWorkWindow(undefined);
    setPeerTopic(undefined); setPeerTopicsOpen(false);
    setSnapshot(current => current ? { ...current, chatRuntime: undefined, pendingQuestions: undefined, transcriptTopicId: undefined, messages: [], hasMore: false } : current);
    setSelected(id); setPanel(null); setShowWorld(false); setManagedGroup(''); setError(''); setDraggingFiles(false);
  }, [closeCall, desktopPet, resetTranscript]);
  const request = useCallback(async (input: BotRequest): Promise<BotResponse> => {
    if (!api) return { ok: false, error: t.unavailable };
    const origin = 'conversationId' in input ? input.conversationId ?? '' : selectedRef.current;
    const scopedDialogRequest = input.type.startsWith('contacts.') || input.type === 'execution.answer' || input.type === 'execution.continue' || input.type === 'work.turn' || input.type === 'conversation.members' || input.type === 'conversation.dissolve' || input.type === 'conversation.announcement' || input.type === 'topic.context' || input.type === 'topic.list'
      || input.type === 'user.identity' && input.name !== undefined;
    const topicChange = input.type === 'topic.new' || input.type === 'topic.select';
    if (topicChange) switchingTopic.current = input;
    try {
      const result = await api.request(input);
      if (result.ok && result.topic && switchingTopic.current === input && origin === selectedRef.current) {
        const topic = result.topic;
        if (snapshotRef.current?.chatRuntime?.topic?.id !== topic.id) sendAttempts.current.delete(origin);
        const refocus = topicOnlyRooms.includes(origin) && snapshotRef.current?.transcriptTopicId !== topic.id;
        if (refocus) { ++generation.current; resetTranscript(); }
        const selectTopic = (current: BotSnapshot | undefined) => current?.chatRuntime ? {
          ...current, chatRuntime: { ...current.chatRuntime, topic,
            contexts: current.chatRuntime.topic?.id === topic.id ? current.chatRuntime.contexts : undefined },
          ...(refocus && { transcriptTopicId:topic.id, messages:[], hasMore:false }),
        } : current;
        snapshotRef.current = selectTopic(snapshotRef.current);
        setSnapshot(selectTopic);
      }
      if (!result.ok && !scopedDialogRequest && origin === selectedRef.current) setError(result.error ?? t.error);
      return result;
    }
    catch { if (!scopedDialogRequest && origin === selectedRef.current) setError(t.error); return { ok: false, error: t.error }; }
    finally { if (switchingTopic.current === input) switchingTopic.current = undefined; }
  }, [api, t, topicOnlyRooms, resetTranscript]);
  const chatPage = useCallback((conversationId: string, before?: number, latest = false) => request({
    type:'state', ...(conversationId && {conversationId, surface:'chat' as const}),
    ...(before !== undefined && {before}),
    ...(peerTopic?.roomId === conversationId && (latest || !locatedHistory.current) && {viewTopicId:peerTopic.id}),
    ...(topicOnlyRooms.includes(conversationId) && (latest || !locatedHistory.current) && {currentTopicOnly:true}),
  }), [request, topicOnlyRooms, peerTopic]);
  const viewPeerTopic = (topic?:{id:string;title:string}) => {
    setPeerTopicsOpen(false);
    if (topic?.id === peerTopic?.id && !locatedHistory.current) return;
    ++generation.current; resetTranscript();
    setPeerTopic(topic && { ...topic, roomId:selected });
    if (!topic && !peerTopic) void refresh(selected);
  };
  const changeTopicView = (currentOnly: boolean) => {
    ++generation.current; resetTranscript();
    const rooms = topicOnlyRooms.filter(id => id !== selected);
    if (currentOnly) rooms.push(selected);
    try { localStorage.setItem(topicViewKey, JSON.stringify(rooms)); } catch { /* Keep the choice for this window. */ }
    setSnapshot(current => current ? { ...current, transcriptTopicId:undefined, messages:[], hasMore:false } : current);
    setTopicOnlyRooms(rooms);
  };
  const refresh = useCallback(async (conversationId = selectedRef.current) => {
    if (conversationId !== selectedRef.current) return;
    if (jumping.current) { refreshAfterJump.current = true; return; }
    const revision = ++generation.current, epoch = windowEpoch.current;
    const target = activityTarget.current;
    const locating = target && target.conversationId===conversationId;
    let result = await chatPage(conversationId);
    const current = () => generation.current === revision && windowEpoch.current === epoch && selectedRef.current === conversationId;
    if (!current() || !result.snapshot) return;
    if (locating) {
      const {chatTurns, pendingActions, memoryApprovals, contactGroups} = result.snapshot;
      // A permission may have been decided in DSH while the user was changing chats.
      const openPermission = () => {
        if (target.approvalId && pendingActions?.some(item => item.kind === 'approval' && item.id === target.approvalId && item.messageId === target.replyId))
          void request({type:'execution.workbench', messageId:target.replyId});
      };
      const preferred = target.state === 'running' ? target.replyId : target.sourceId;
      const recent = result.snapshot.messages.find(message => message.id === preferred)
        ?? result.snapshot.messages.find(message => message.id === target.sourceId);
      if (recent) {
        activityTarget.current = undefined;
        resetTranscript(); locateAfterRender.current = recent.id; latestSeen.current = result.snapshot.messages.at(-1)?.sequence ?? 0;
        setSourceChoice({room:'',id:''}); setSnapshot(result.snapshot); openPermission(); return;
      }
      result = await request({type:'state',conversationId,before:target.sourceSequence+1});
      if (!current() || !result.snapshot) return;
      activityTarget.current = undefined;
      if (result.snapshot.messages.some(message => message.id === target.sourceId)) {
        historyMode.current = true; markLocatedHistory(true); locateAfterRender.current = target.sourceId;
        setSourceChoice({room:'',id:''}); setBrowsingHistory(true); setNewMessages(false); setStreams({});
        setSnapshot({...result.snapshot, chatTurns, pendingActions, memoryApprovals, contactGroups}); openPermission(); return;
      }
      // A withdrawn source can disappear while navigating. Keep the room live.
      result = await chatPage(conversationId);
      if (!current() || !result.snapshot) return;
    }
    const incoming = result.snapshot;
    if (incoming.transcriptTopicId !== snapshotRef.current?.transcriptTopicId) resetTranscript();
    const next = incoming.messages.filter(message => message.conversationId === conversationId);
    if (historyMode.current || !followingLatest.current) {
      const prior = snapshotRef.current?.messages.filter(message => message.conversationId === conversationId) ?? [];
      const priorById = new Map(prior.map(message => [message.id, message]));
      const overlap = next.filter(message => priorById.has(message.id)).length;
      // A large burst must not evict the rows the user is still reading.
      if (!historyMode.current && prior.length && next.length
        && (!overlap || prior.length + next.length - overlap > MESSAGE_WINDOW_LIMIT)) {
        historyMode.current = true;
        setBrowsingHistory(true);
      }
      if (next.some(message => {
        if (message.sequence > latestSeen.current) return true;
        const old = priorById.get(message.id);
        return !!old && ['queued', 'running'].includes(old.status)
          && (old.content !== message.content || !['queued', 'running'].includes(message.status));
      })) setNewMessages(true);
    } else latestSeen.current = next.at(-1)?.sequence ?? 0;
    setSnapshot(current => {
      const prior = current?.transcriptTopicId === incoming.transcriptTopicId
        ? current?.messages.filter(message => message.conversationId === conversationId) ?? [] : [];
      if (historyMode.current) {
        const updates = new Map(next.map(message => [message.id, message]));
        return { ...incoming, messages: prior.map(message => updates.get(message.id) ?? message), hasMore: current?.hasMore ?? false };
      }
      // Global sequences can contain other conversations. Shared IDs, rather than
      // numeric adjacency, prove the two pages belong to one continuous window.
      const previousIds = new Set(prior.map(message => message.id));
      const overlap = next.some(message => previousIds.has(message.id));
      if (!prior.length || !next.length || !overlap) return { ...incoming, messages: next.slice(-MESSAGE_WINDOW_LIMIT), hasMore: incoming.hasMore || next.length > MESSAGE_WINDOW_LIMIT };
      const hadEarlier = !!prior.length && !!next.length && prior[0]!.sequence < next[0]!.sequence;
      const merged = new Map(prior.map(message => [message.id, message]));
      for (const message of next) merged.set(message.id, message);
      const combined = [...merged.values()].sort((a, b) => a.sequence - b.sequence);
      return { ...incoming, messages: combined.slice(-MESSAGE_WINDOW_LIMIT), hasMore: combined.length > MESSAGE_WINDOW_LIMIT || (hadEarlier ? current!.hasMore : incoming.hasMore) };
    });
    const active = new Set(incoming.messages.filter(message => ['queued', 'running'].includes(message.status)).map(message => message.id));
    setStreams(current => Object.fromEntries(Object.entries(current).filter(([id]) => active.has(id))));
    if (!incoming.conversations.some(room => room.id === conversationId)) {
      selectConversation(orderBotConversations(incoming.conversations.filter(room => !room.archived),incoming.conversationActivity,pinsFirst)[0]?.id ?? '');
    }
  }, [chatPage, request, selectConversation, resetTranscript, pinsFirst, markLocatedHistory]);
  const saveContactGroup = async (input:ContactGroupRequest) => {
    const result = await request(input);
    if (result.ok) {
      // A directory write does not own the active room's transcript, topic or scroll position.
      const contactGroups = result.snapshot?.contactGroups;
      if (contactGroups) setSnapshot(current=>current && {...current,contactGroups});
      else await refresh();
      if (input.type==='contacts.create') { setSidebarView('contacts'); setContactQuery(''); }
    } else if (input.type==='contacts.move') setError(result.error ?? t.error);
    return result;
  };
  const archiveConversation = async (id:string, archived:boolean) => {
    const result = await request({type:'conversation.archive',conversationId:id,archived});
    if (result.ok) await refresh();
    else if (id !== selectedRef.current) setError(result.error ?? t.error);
  };
  const pinConversation = async (id: string, pinned: boolean) => {
    setPinning(current => ({ ...current, [id]: true }));
    try {
      const result = await request({ type: 'conversation.pin', conversationId: id, pinned });
      if (result.ok) {
        if (pinned) saveOrder(true);
        setSnapshot(current => current ? { ...current, conversations: current.conversations.map(item => item.id === id ? { ...item, pinned } : item) } : current);
        await refresh();
      } else setError(result.error ?? t.error);
    } finally { setPinning(current => ({ ...current, [id]: false })); }
  };
  const loadingDesktop = !!presenceResume && !snapshot;
  useEffect(() => { if (isActive || loadingDesktop) void refresh(selected); }, [isActive, loadingDesktop, selected, refresh]);
  useLayoutEffect(() => {
    if (!scroll.current) return;
    if (locateAfterRender.current) {
      const message = [...scroll.current.querySelectorAll<HTMLElement>('[data-bot-message]')].find(item => item.dataset.botMessage === locateAfterRender.current);
      if (message) {
        const log = scroll.current, bounds = message.getBoundingClientRect();
        const offset = bounds.top - log.getBoundingClientRect().top;
        log.scrollTop += offset - Math.max(0, (log.clientHeight - bounds.height) / 2);
      }
      locateAfterRender.current = undefined;
    } else if (preserveScroll.current) {
      const anchor = preserveScroll.current;
      const element = [...scroll.current.querySelectorAll<HTMLElement>('[data-bot-message]')].find(item => item.dataset.botMessage === anchor.messageId);
      scroll.current.scrollTop = element ? anchor.top + element.getBoundingClientRect().top - scroll.current.getBoundingClientRect().top - anchor.offset : 0;
      preserveScroll.current = undefined;
    } else if (!historyMode.current && followingLatest.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [selected, snapshot?.messages, streams, selectedQuestion]);
  const conversation = snapshot?.conversations.find(item => item.id === selected);
  const observing = conversation?.kind === 'peer';
  const privateChat = conversation?.kind === 'direct' && conversation.memberIds.length === 2 && conversation.memberIds.includes('user');
  const conversationUpdates = useBotConversationUpdates({ activity: snapshot?.conversationActivity, conversations: snapshot?.conversations,
    readConversationId: isActive && conversation && !dialog && !groupEdit && !showMembers && panel !== 'history' && panel !== 'memory' && !browsingHistory && !scrolledAway && !loadingLatest ? selected : undefined });
  useEffect(() => {
    if (!isActive || !notificationTarget || !snapshot) return;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      clearTarget?.();
      if (!snapshot.conversations.some(room => room.id === notificationTarget.room)) return;
      closeDialog(); if (!desktopPet) closeCall(); setPanel(null); setManagedGroup(''); setGroupEdit(undefined); setSidebarView('chats'); setChatFilter('all'); setContactQuery('');
      selectConversation(notificationTarget.room); void refresh(notificationTarget.room);
    });
    return () => { current = false; };
  }, [isActive, notificationTarget, snapshot, clearTarget, selectConversation, refresh, closeCall, closeDialog, desktopPet]);
  const readReceipt = snapshot?.desktopRead?.conversationId === selected ? snapshot.desktopRead : undefined;
  const readThrough = readReceipt?.through;
  const canRead = isActive && !covered && !dialog && !groupEdit && !showMembers && !panel && !browsingHistory && !scrolledAway && !loadingLatest
    && (!callTarget || desktopPet || callTarget.conversationId === selected);
  const unreadSelected = unread?.[selected];
  const readVisible = useCallback(() => {
    if (canRead && selected && readThrough !== undefined && !document.hidden)
      void api?.inbox?.(selected, readThrough).catch(() => undefined);
  }, [canRead, selected, readThrough, api]);
  useEffect(() => {
    readVisible();
    // A hidden Electron owner can keep DOM focus while a desktop pet is open.
    // Main rejects reads until the native window itself regains focus.
    const shell = (window as Window & { worldlinebox?: { shell?: Pick<WorldlineBoxShellApi, 'onWindowFocusChanged'> } }).worldlinebox?.shell;
    const unsubscribe = shell?.onWindowFocusChanged?.(focused => { if (focused) readVisible(); });
    if (!unsubscribe) window.addEventListener('focus', readVisible);
    document.addEventListener('visibilitychange', readVisible);
    return () => {
      unsubscribe?.();
      window.removeEventListener('focus', readVisible);
      document.removeEventListener('visibilitychange', readVisible);
    };
  }, [readVisible, unreadSelected]);
  const zh = locale === 'zh-CN';
  const people = useMemo(() => new Map(snapshot?.companions.map(person => [person.id, person])), [snapshot?.companions]);
  const sources = useMemo(() => companionSources(snapshot?.companions ?? [], zh), [snapshot?.companions, zh]);
  const participants = conversation?.memberIds.flatMap(id => people.get(id) ?? []) ?? [];
  const roomTitle = conversation ? conversationName(conversation, participants) : t.title;
  const companion = participants[0];
  const linked=conversation?.kind==='direct'?companion?.linked:undefined;
  const linkedStatus=linked && !linked.available ? (zh?'已移除':'Removed') : linked?.paused ? (zh?'已暂停':'Paused') : linked?.online ? (zh?'在线':'Online') : (zh?'离线':'Offline');
  const bindingKey = `shared-dsh:${bindings.state?.instances.find(instance => instance.isDefault)?.id ?? 'unconfigured'}:${bindings.state?.runtimes.length ? 'installed' : 'missing'}`;
  const bindingUnavailable = !hasSharedDshBinding(bindings.state) || !!bindings.error;
  const bindingRequired = !!conversation && !observing && !linked && participants.some(p=>!p.linked) && bindingUnavailable;
  const chatApps = useBotChatApps(selected, snapshot?.chatRuntime, request, async () => {
    if (selectedRef.current === selected) await refresh(selected);
  }, locale);
  const { attachingBrowser, browserAttachmentPending } = chatApps;
  const [computer,setComputer] = useState<ComputerWindow>();
  const [runningApps,setRunningApps] = useState<{room:string;actor:string;apps:BotAppId[]}>();
  const [previewHost,setPreviewHost]=useState<HTMLDivElement|null>(null);
  const localOwner = !observing && !linked && participants.find(person=>!person.linked);
  const owner = (computer?.room===selected && participants.find(person=>person.id===computer.actor && !person.linked)) || localOwner;
  const desktopTarget = computer?.room===selected && owner && computer.actor===owner.id ? computer : undefined;
  const openComputer = (actor:BotCompanion|undefined=participants.find(person=>!person.linked), site=false) => {
    if (actor && !actor.linked) setComputer({room:selected,actor:actor.id,visible:true,site});
  };
  const enterHost = (actor:BotCompanion) => {
    const origin = selected;
    onComputerHost?.({label:actor.name+(zh?'的电脑':'’s computer'),back:zh?'返回电脑':'Back to desktop',
      resume:()=>{
        selectConversation(origin);
        setComputer({room:origin,actor:actor.id,visible:true});
      }});
  };
  const dismissComputer = useCallback(()=>setComputer(current=>current && {...current,visible:false,site:false}),[]);
  const callCompanion = callTarget && snapshot?.companions.find(item => item.id === callTarget.companionId);
  const activeCall = callTarget && callCompanion && api && !bindingUnavailable && callCompanion.enabled !== false
    && snapshot?.conversations.some(room => room.id === callTarget.conversationId && room.memberIds.includes(callTarget.companionId))
    ? { target: callTarget, companion: callCompanion, api } : undefined;
  const resumeMeeting = useEffectEvent((saved: BotPresenceResume) => {
    if (callSlot.current?.resume === saved) return;
    if (callSlot.current || !snapshot?.companions.some(person => person.id === saved.companionId && person.enabled !== false)
      || !snapshot.conversations.some(room => room.id === saved.conversationId && room.kind === 'direct' && room.memberIds.includes(saved.companionId))) {
      onResumeConsumed?.();
      return;
    }
    void reserveSession({ conversationId: saved.conversationId, companionId: saved.companionId, resume: saved, desktop: true })
      .finally(onResumeConsumed);
  });
  useEffect(() => {
    if (!presenceResume || !snapshot || bindingUnavailable) return;
    const timer = setTimeout(() => resumeMeeting(presenceResume), 0);
    return () => clearTimeout(timer);
  }, [presenceResume, snapshot, bindingUnavailable]);
  const callVoiceTarget = useRef<(() => BotPushToTalkTarget | undefined)>(undefined);
  const voiceSessionId = activeCall?.target.sessionId;
  const talk = useBotPushToTalk(voiceSessionId ? api?.onPushToTalk : undefined, voiceSessionId ?? '', () => {
    if (!voiceSessionId || callSlot.current?.sessionId !== voiceSessionId || chatVoice) return undefined;
    const target = callVoiceTarget.current?.();
    if (!target) return undefined;
    return {
      start: target.start,
      send: (content, requestId) => callSlot.current?.sessionId === voiceSessionId
        ? target.send(content, requestId) : Promise.resolve({ ok: false }),
    };
  }, locale);
  const pushToTalkBusy = talk.pending > 0;
  const voiceStatus: { icon: Parameters<typeof BotIcon>[0]['name']; label: string } | undefined =
    talk.starting ? { icon: 'clock', label: zh ? '正在打开麦克风' : 'Starting microphone' }
    : talk.recording ? { icon: 'microphone', label: zh ? '正在录音，松开发送' : 'Recording. Release to send.' }
    : pushToTalkBusy ? { icon: 'dictation', label: zh ? '正在识别并发送语音' : 'Recognizing and sending speech' }
    : talk.failure && { icon: talk.failure.retry ? 'info' : 'microphone-off', label: talk.failure.message };
  const retryLabel = zh ? '重试发送' : 'Retry send';
  const dismissLabel = zh ? '关闭提示' : 'Dismiss notice';
  const pushToTalkStatus = voiceStatus ? <div className="bot-push-to-talk-status" data-recording={talk.recording || undefined}>
    <span role={pushToTalkBusy ? 'status' : 'alert'} aria-label={voiceStatus.label} title={voiceStatus.label}>
      <BotIcon name={voiceStatus.icon} /><span>{voiceStatus.label}</span>
    </span>
    {!pushToTalkBusy && talk.failure?.retry && <>
      <button type="button" title={retryLabel} aria-label={retryLabel} onClick={talk.failure.retry}><BotIcon name="replay" /><span>{retryLabel}</span></button>
      <button type="button" title={dismissLabel} aria-label={dismissLabel} onClick={talk.dismissFailure}><BotIcon name="close" /></button>
    </>}
  </div> : undefined;
  const invalidCall = !!callTarget && !activeCall;
  const bindingOpen = isActive && bindingRequired && !bindings.loading && !!bindings.state && dismissedBinding !== bindingKey && !dialog && !groupEdit && !panel && !showMembers;
  const showBinding = () => setDismissedBinding('');
  useEffect(() => {
    let live = true;
    if (invalidCall) void Promise.resolve().then(() => { if (live) closeCall(false); });
    return () => { live = false; };
  }, [invalidCall, closeCall]);
  const search = contactQuery.trim().toLocaleLowerCase();
  const matchesContact = (name: string) => name.toLocaleLowerCase().includes(search);
  const turnsByRoom = new Map<string,BotChatTurn[]>();
  for (const turn of snapshot?.chatTurns ?? []) {
    const roomTurns = turnsByRoom.get(turn.conversationId) ?? [];
    roomTurns.push(turn);
    turnsByRoom.set(turn.conversationId, roomTurns);
  }
  const matchingConversations = snapshot && sidebarView==='chats' ? orderBotConversations(snapshot.conversations,snapshot.conversationActivity,pinsFirst)
    .filter(item => chatFilter === 'archived' ? item.archived : !item.archived || chatFilter === 'all' && !!contactQuery.trim())
    .filter(item=>(chatFilter==='archived' || chatFilter==='all' || item.kind===chatFilter || chatFilter==='active' && turnsByRoom.has(item.id))
      && (matchesContact(item.title) || (sources.devices.size > 0 && item.memberIds.some(id => {
        const person = people.get(id);
        if (!person) return false;
        const tag = person.linked ? sources.devices.get(person.linked.peer) : sources.local;
        return matchesContact(companionName(person)) || matchesContact(person.linked?.device ?? '') || !!tag && matchesContact(tag);
      })))) : [];
  const locateTurn = (turn:ChatLocation) => {
    const switching = selectedRef.current !== turn.conversationId;
    selectConversation(turn.conversationId);
    activityTarget.current = turn;
    if (!switching) void refresh(turn.conversationId);
  };
  const pendingQuestions = useMemo(() => (snapshot?.pendingQuestions ?? snapshot?.messages.flatMap(message => {
    const question = message.execution?.status === 'running' && message.execution.question;
    return question && message.status === 'running' ? [{...question, conversationId:message.conversationId,
      messageId:message.id, companionId:message.senderId}] : [];
  }) ?? []).filter(question => question.conversationId === selected), [snapshot?.pendingQuestions, snapshot?.messages, selected]);
  const reminders = useMemo(() => pendingReminders(snapshot, selected, pendingQuestions), [snapshot, selected, pendingQuestions]);
  const contactCount=menuContact ? reminders.counts.get(menuContact.id) ?? 0 : 0;
  const openReminder = (item:PendingItem) => {
    if (compactContext) setShowContext(false);
    if ('jobId' in item) {
      selectConversation(item.conversationId);
      setReviewTarget(item); setPanel('memory');
      return;
    }
    setPanel(null);
    locateTurn({conversationId:item.conversationId, state:'running', sourceId:item.messageId,
      sourceSequence:item.sequence, replyId:item.messageId, approvalId:item.kind === 'approval' ? item.id : undefined});
    setSelectedQuestion(item.kind === 'question' ? item.id : undefined);
  };
  const speakerQueue = (turnsByRoom.get(selected) ?? []).filter(turn => !snapshot?.transcriptTopicId || turn.topicId === snapshot.transcriptTopicId);
  const activeWork = snapshot?.activeWork ?? [];
  const workDirectory = snapshot?.workDirectory ?? activeWork;
  const workPeople = snapshot?.companions.filter(person => !person.linked && person.enabled !== false) ?? [];
  const workOwner = conversation?.kind === 'direct' && chatApps.apps.includes('box') ? companion : undefined;
  const sidebarCount = matchingConversations.length;
  const sidebarKey = `${sidebarView}:${chatFilter}:${contactQuery.trim().toLocaleLowerCase()}`;
  const sidebarPages = Math.max(1, Math.ceil(sidebarCount / SIDEBAR_PAGE_SIZE));
  const sidebarPage = Math.min(sidebarPaging.key === sidebarKey ? sidebarPaging.page : 0, sidebarPages - 1);
  const visibleConversations = matchingConversations.slice(sidebarPage * SIDEBAR_PAGE_SIZE, (sidebarPage + 1) * SIDEBAR_PAGE_SIZE);
  const smartParticipationHint = locale === 'zh-CN' ? '叫名字、@成员或按刚才的发言追问，相关伙伴会依次回应。明确邀请全员时，所有人依次发言。' : 'Address companions by name, mention, or follow-up. Invited speakers reply in turn.';
  const hiddenMessages=new Set(snapshot?.chatRuntime?.hiddenMessageIds??[]);
  const allMessages = chatDisplayOrder(snapshot?.messages.filter(item => !hiddenMessages.has(item.id) && item.conversationId === selected && item.senderId !== 'task-service' && !(item.status === 'sent' && !item.content && !item.attachments?.length && !item.execution && !item.appSteps?.length && !item.parts?.some(part => part.music || part.video))) ?? [],
    conversation?.kind === 'group' || !!observing);
  const desktopSource = locale === 'zh-CN' ? '电脑端' : 'Desktop';
  const sourceLabels = new Map(allMessages.filter(item => item.senderId === 'user').map(item =>
    [item.origin?.id ?? 'desktop', item.origin?.label ?? desktopSource]));
  const sourceFilter = sourceChoice.room === selected ? sourceChoice.id : '';
  const messages = sourceFilter ? allMessages.filter(item => item.senderId === 'user' && (item.origin?.id ?? 'desktop') === sourceFilter) : allMessages;
  const timeline = chatTimeline(messages, streams, conversation?.kind);
  const nativeApprovals = snapshot?.pendingActions?.filter(item => item.kind === 'approval' && item.conversationId === selected) ?? [];
  const nativeApprovalCards = nativeApprovals.length>0 && <div className="bot-native-requests">{nativeApprovals.map(nativeApproval=><BotNativeApproval key={nativeApproval.id} item={nativeApproval} zh={zh}
      actor={participants.find(member => member.id === nativeApproval.companionId)?.name} request={request} refresh={()=>refresh(selected)} />)}</div>;
  const inChatQuestions = new Set(timeline.flatMap(({item}) => item?.kind === 'question' && !item.answered ? [item.id] : []));
  const emptyTopic = snapshot?.transcriptTopicId && !snapshot.messages.length && !sourceFilter;
  const menuMessage=messageMenu && timeline.find(row=>!row.item && row.message.id===messageMenu.id && row.message.conversationId===selected)?.message;
  const menuText=menuMessage?.status==='sent' ? messageMenu?.excerpt || menuMessage.content : '';
  const menuQuestion=menuMessage && pendingQuestions.find(q=>q.messageId===menuMessage.id);
  const copyText=(id:string,text:string)=>{
    void navigator.clipboard.writeText(text).then(()=>setCopied(id),()=>setError(zh?'复制失败':'Copy failed'));
  };
  const showExecution=(messageId:string)=>{
    void request({type:'execution.workbench',messageId}).then(result=>{
      if (!result.ok) setError(result.error || t.error);
    });
  };
  const quoteText=(message:BotMessage,text:string)=>{
    const field=starterField.current;
    if(!field || field.disabled || selectedRef.current!==message.conversationId) return;
    const quote='> '+companionName(people.get(message.senderId), message.senderName || t.user)+'\n'+text.trim().split(/\r?\n/).map(line=>'> '+line).join('\n')+'\n\n';
    const next=quote+draft;
    if (next.length>field.maxLength) {
      setError(zh?'引用后超过输入长度限制，请先选中一段文字。':'The quote is too long. Select a shorter passage.');
      return;
    }
    setDraft(next);
    field.focus();
  };
  const open = async (companionId: string, destination?:'journal'|'experiences') => {
    const requestNumber = ++opening.current, epoch = selectionEpoch.current;
    const result = await request({ type: 'conversation.open', companionId });
    if (requestNumber !== opening.current || epoch !== selectionEpoch.current || !result.conversationId) return;
    if (destination) {
      // Resolve the owner's direct memory scope without navigating away from
      // the contact list, losing its search, or changing the current chat.
      setReviewTarget(undefined);
      setPanel({companionId, conversationId:result.conversationId, experiences:destination==='experiences'});
      return;
    }
    setContactQuery(''); setChatFilter('all'); setSidebarView('chats'); selectConversation(result.conversationId);
    await refresh(result.conversationId);
  };
  const joinPeer = async () => {
    const origin = selectedRef.current, epoch = selectionEpoch.current;
    if (joiningPeers.current.has(origin) || snapshotRef.current?.conversations.find(item => item.id === origin)?.kind !== 'peer') return;
    joiningPeers.current.add(origin); setJoiningPeer(origin);
    try {
      const result = await request({ type: 'conversation.peer.join', conversationId: origin,
        ...(participants.some(person => person.linked) && { title: roomTitle.slice(0, 110) + (zh ? ' · 群聊' : ' · Group') }) });
      if (!result.ok || !result.conversationId || selectedRef.current !== origin || selectionEpoch.current !== epoch) return;
      setChatFilter('all'); setSidebarView('chats'); selectConversation(result.conversationId); await refresh(result.conversationId);
    } finally { joiningPeers.current.delete(origin); setJoiningPeer(current => current === origin ? '' : current); }
  };
  const videoAttached = chatApps.apps.includes('video'), musicAttached = chatApps.apps.includes('music');
  const sendMessage = async (kind: 'message' | 'world' = 'message', sticker?: BotMediaRef): Promise<BotResponse> => {
    if (bindingRequired) { showBinding(); return { ok: false, error: locale === 'zh-CN' ? '请先配置共享 DSH 执行环境，所有伙伴只需配置一次。' : 'Set up the shared DSH executor once for all companions.' }; }
    const files = sticker ? [sticker] : draftFiles[selected] ?? [], attachmentIds = files.map(file => file.id);
    const content = sticker ? '' : draft, conversationId = selected;
    if (observing || (!content.trim() && !files.length) || !selected || busy || switchingTopic.current || sending.current || browserAttachmentPending.current || activeImports.current.has(selected)) return { ok: false };
    if (files.length > 16) { setError(locale === 'zh-CN' ? '每条消息最多发送16个附件，请分批发送。' : 'Send up to 16 attachments per message.'); return { ok: false }; }
    const previous = sendAttempts.current.get(conversationId);
    // Pin the selected topic. The service decides atomically whether a matching
    // live turn can accept this supplement or it must be a normal message.
    const topic = snapshotRef.current?.chatRuntime?.topic;
    const topicId = topic?.conversationId === conversationId ? topic.id : undefined;
    const sameTarget = previous?.input?.type !== 'message.send' || previous.input.topicId === topicId;
    const requestId = sameTarget && previous?.content === content && previous.kind === kind
      && JSON.stringify(previous.attachmentIds) === JSON.stringify(attachmentIds) ? previous.requestId : crypto.randomUUID();
    const input: BotRequest = previous?.requestId===requestId&&previous.input?previous.input:kind === 'world' ? { type: 'world.event', conversationId, content, requestId }
      : { type: 'message.send', conversationId, content, requestId, delivery: 'steer',
        ...(topicId ? { topicId } : {}), ...(attachmentIds.length ? { attachmentIds } : {}) };
    sendAttempts.current.set(conversationId, { content, requestId, kind, attachmentIds,input });
    let result: BotResponse = { ok: false };
    let dispatching: Promise<BotResponse> | undefined;
    const perform = (): Promise<BotResponse> => {
      if (dispatching) return dispatching;
      if (sending.current) return Promise.resolve({ ok: false, error: t.error });
      sending.current = true; setBusy(true); setError('');
      dispatching = (async () => {
        try {
          result = await request(input);
          if (result.ok) {
            if (sendAttempts.current.get(conversationId)?.requestId === requestId) sendAttempts.current.delete(conversationId);
            if (!sticker) {
              setDrafts(current => current[conversationId] === content ? { ...current, [conversationId]: '' } : current);
              setDraftFiles(current => ({ ...current, [conversationId]: (current[conversationId] ?? []).filter(file => !attachmentIds.includes(file.id)) }));
            }
            if (selectedRef.current === conversationId) {
              if (historyMode.current) await jumpToLatest();
              else { followLatest(); await refresh(conversationId); }
            }
          }
          return result;
        } finally { sending.current = false; setBusy(false); dispatching = undefined; }
      })();
      return dispatching;
    };
    try {
      await perform();
    } catch { if (!result.ok) setError(t.error); }
    return result;
  };
  const send = async (kind: 'message' | 'world' = 'message', sticker?: BotMediaRef) => (await sendMessage(kind, sticker)).ok;
  const attachDraftFiles = (id: string, files: BotMediaRef[]) => setDraftFiles(current => ({
    ...current, [id]: [...new Map([...(current[id] ?? []), ...files].map(file => [file.id, file])).values()],
  }));
  const addFiles = async (paths?: string[], paste = false) => {
    if (bindingRequired) { showBinding(); return; }
    const origin = selectedRef.current;
    if (!mediaApi || !origin || snapshotRef.current?.conversations.find(item => item.id === origin)?.kind === 'peer' || activeImports.current.has(origin)) return;
    activeImports.current.add(origin); setImports(current => ({ ...current, [origin]: true }));
    try {
      const result = await mediaApi.request(paths ? { type: 'files.import', conversationId: origin, paths } : { type: paste ? 'files.paste' : 'files.pick', conversationId: origin });
      if (result.ok && !result.cancelled) attachDraftFiles(origin, result.media ?? []);
      else if (!result.ok && selectedRef.current === origin) setError(result.error ?? t.error);
    } catch { if (selectedRef.current === origin) setError(t.error); }
    finally { activeImports.current.delete(origin); setImports(current => ({ ...current, [origin]: false })); }
  };
  const saveDialog = async ({ name, persona, portrait, members, groupMode, workerConcurrency, workspaceParent, workspacePath, approvalMode }: BotCompanionEditorDraft, epoch: number): Promise<BotResponse> => {
    const input: BotRequest = dialog === 'companion'
      ? editing ? { type: 'companion.update', companionId: editing.id, name, ...(persona !== undefined ? { persona } : {}), ...(workerConcurrency !== undefined ? { workerConcurrency } : {}) } : { type: 'companion.create', name, ...(approvalMode && {approvalMode}), ...(workspacePath && {workspacePath}), ...(workspaceParent && {workspaceParent}), ...(portrait ? { portrait } : {}), persona: persona ?? '', ...(workerConcurrency !== undefined ? { workerConcurrency } : {}) }
      : { type: 'conversation.create', title: name, kind: dialog === 'world' ? 'world' : 'group', memberIds: members,
        ...(dialog === 'group' ? { participationMode: groupMode } : {}) };
    let result: BotResponse;
    try { result = api ? await api.request(input) : { ok: false, error: t.unavailable }; }
    catch { result = { ok: false, error: t.error }; }
    // An old save may finish after cancel/reopen. It cannot close another draft.
    if (result.ok && dialogEpoch.current === epoch) { if (!editing) closeDialog(); if (result.conversationId) selectConversation(result.conversationId); await refresh(result.conversationId); }
    return result;
  };
  const startDialog = (kind: 'companion' | 'group' | 'world', target?: BotCompanion, section: BotCompanionSettingsSection = 'growth') => {
    setEditorEpoch(++dialogEpoch.current); setDialog(kind); setEditing(target); setEditorSection(section); setError('');
  };
  const earlier = async () => {
    const before = messages[0]?.sequence; if (!before || paging.current) return;
    if (!historyMode.current) { historyMode.current = true; ++windowEpoch.current; setBrowsingHistory(true); }
    const origin = selected, epoch = selectionEpoch.current, window = windowEpoch.current; paging.current = true; ++generation.current;
    const result = await chatPage(origin, before);
    if (window === windowEpoch.current) paging.current = false;
    if (result.snapshot && selectedRef.current === origin && epoch === selectionEpoch.current && window === windowEpoch.current) {
      if (result.snapshot.transcriptTopicId !== snapshotRef.current?.transcriptTopicId) { resetTranscript(); await refresh(origin); return; }
      if (scroll.current) {
        const bounds = scroll.current.getBoundingClientRect();
        const elements = [...scroll.current.querySelectorAll<HTMLElement>('[data-bot-message]')];
        const anchor = elements.find(item => item.getBoundingClientRect().bottom > bounds.top) ?? elements[0];
        preserveScroll.current = { messageId: anchor?.dataset.botMessage, offset: (anchor?.getBoundingClientRect().top ?? bounds.top) - bounds.top, top: scroll.current.scrollTop };
      }
      setSnapshot(current => current ? {
        ...current, hasMore: result.snapshot!.hasMore,
        messages: [...result.snapshot!.messages.filter(old => old.conversationId === origin && !current.messages.some(message => message.id === old.id)), ...current.messages]
          .sort((a, b) => a.sequence - b.sequence).slice(0, MESSAGE_WINDOW_LIMIT),
      } : result.snapshot);
    }
  };
  const jumpToLatest = async () => {
    if (!selected) return;
    if (!historyMode.current) {
      followLatest();
      latestSeen.current = snapshotRef.current?.messages.at(-1)?.sequence ?? 0;
      if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
      return;
    }
    if (jumping.current) { refreshAfterJump.current = true; return; }
    const origin = selected, epoch = ++windowEpoch.current, revision = ++generation.current;
    jumping.current = true; paging.current = false; preserveScroll.current = undefined; setLoadingLatest(true);
    try {
      const result = await chatPage(origin, undefined, true);
      if (selectedRef.current !== origin || epoch !== windowEpoch.current || revision !== generation.current || !result.snapshot) return;
      const incoming = result.snapshot, messages = incoming.messages.filter(message => message.conversationId === origin).slice(-MESSAGE_WINDOW_LIMIT);
      markLocatedHistory(false); historyMode.current = false; latestSeen.current = messages.at(-1)?.sequence ?? 0; followLatest(); setBrowsingHistory(false); setStreams({});
      setSnapshot({ ...incoming, messages, hasMore: incoming.hasMore || incoming.messages.length > MESSAGE_WINDOW_LIMIT });
    } finally {
      if (epoch === windowEpoch.current) {
        jumping.current = false; setLoadingLatest(false);
        if (refreshAfterJump.current) { refreshAfterJump.current = false; void refresh(origin); }
      }
    }
  };
  const updateTranscriptScroll = (node: HTMLDivElement) => {
    if (!isActive || historyMode.current || node.clientHeight === 0) return;
    const atBottom = node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
    if (atBottom === followingLatest.current) return;
    if (atBottom) {
      latestSeen.current = snapshotRef.current?.messages.at(-1)?.sequence ?? 0;
      followLatest();
    } else {
      followingLatest.current = false;
      setScrolledAway(true);
    }
  };
  const status = (message: BotMessage) => {
    return message.status === 'running' ? t.working : message.status === 'queued' ? t.queued : message.status === 'failed' ? t.failed : message.status === 'cancelled' ? t.cancelled : '';
  };
  const locateMessage = async (message: Pick<BotMessage,'conversationId'|'sequence'|'id'>) => {
    const origin = selectedRef.current;
    if (message.conversationId !== origin) return;
    const epoch = ++windowEpoch.current, revision = ++generation.current;
    const result = await request({ type: 'state', conversationId: origin, before: message.sequence + 1 });
    if (!result.snapshot || selectedRef.current !== origin || windowEpoch.current !== epoch || generation.current !== revision) return;
    markLocatedHistory(true); historyMode.current = true; jumping.current = false; paging.current = false; preserveScroll.current = undefined;
    setSourceChoice({room:'', id:''});
    setBrowsingHistory(true); setNewMessages(false); setLoadingLatest(false); setStreams({}); locateAfterRender.current = message.id;
    const {chatTurns, pendingActions, memoryApprovals, contactGroups} = snapshotRef.current ?? {};
    setSnapshot({ ...result.snapshot, chatTurns, pendingActions, memoryApprovals, contactGroups,
      messages: result.snapshot.messages.filter(item => item.conversationId === origin).slice(-MESSAGE_WINDOW_LIMIT) });
  };
  const composer = linked && (!linked.available || linked.paused || !linked.online&&!linked.phone) ? <div className="bot-binding-blocked" role="status">{linked.device} · {linkedStatus}</div> : bindingRequired ? <div className="bot-binding-blocked" role="status"><div><strong>{locale === 'zh-CN' ? bindings.loading ? '正在检查共享 DSH…' : '配置共享 DSH 后开始聊天' : bindings.loading ? 'Checking shared DSH…' : 'Set up shared DSH to chat'}</strong><p>{bindings.error || (locale === 'zh-CN' ? '所有伙伴共用账号、API、插件和技能，只需配置一次。已有聊天记录仍可查看。' : 'All companions share one account, API configuration, plugins and skills. Existing history remains available.')}</p></div><button type="button" disabled={bindings.loading} onClick={() => { showBinding(); if (!bindings.state) void bindings.refresh(); }}>{locale === 'zh-CN' ? bindings.state ? '配置 DSH' : '重新检查' : bindings.state ? 'Set up DSH' : 'Check again'}</button></div> : conversation?.kind === 'direct' && companion?.enabled === false ? <div className="bot-companion-disabled" role="status"><div><strong>{locale === 'zh-CN' ? `${companion.name}已关闭` : `${companion.name} is disabled`}</strong><p>{locale === 'zh-CN' ? '启用伙伴后可以继续聊天。已有聊天记录已保留。' : 'Enable this companion to continue chatting. Your chat history is preserved.'}</p></div><button type="button" disabled={busy} onClick={() => void request({ type: 'companion.runtime', companionId: companion.id, operation: 'start' }).then(result => { if (result.ok) void refresh(); })}>{locale === 'zh-CN' ? '启用伙伴' : 'Enable companion'}</button></div> : <BotComposer inputRef={starterField} allowMemory={!linked}
    steering={!linked && !!snapshot?.chatRuntime?.topic && snapshot.chatRuntime.running.some(turn => turn.topicId === snapshot.chatRuntime?.topic?.id)}
    key={selected} botApi={api} locale={locale} draft={draft} setDraft={setDraft} disabled={!selected} busy={busy || attachingBrowser} group={conversation?.kind === 'group'} world={conversation?.kind === 'world'} mentionMembers={conversation && conversation.kind !== 'direct' ? participants : undefined} panel={panel} setPanel={value => { setReviewTarget(undefined); setPanel(value); }} send={send}
    mediaApi={mediaApi} conversationId={selected} attachments={draftFiles[selected] ?? []} addingFiles={imports[selected]} addFiles={() => addFiles()} removeFile={id => setDraftFiles(current => ({ ...current, [selected]: (current[selected] ?? []).filter(file => file.id !== id) }))} sendSticker={async media => { await send('message', media); }} sendVoice={async media => { if (!await send('message', media)) throw Error(locale === 'zh-CN' ? '语音未发送，请重试。录音已保留。' : 'Voice message was not sent. Your recording is retained.'); }}
    onUserActivity={inputActivity} onTypingActivity={desktopPet ? setChatTyping : undefined} onVoiceInputActivity={setChatVoice}
    voiceCaptureBusy={pushToTalkBusy}
    desktopCapture={isActive && (!activeCall || desktopPet) && (conversation?.kind === 'direct' || conversation?.kind === 'group')
      ? { surface: 'chat', attach: files => attachDraftFiles(selected, files) } : undefined}
    topicControls={<>{nativeApprovalCards}
      {linked?.agent!=='@device' && <BotTopicBar key={selected} conversationId={selected} runtime={snapshot?.chatRuntime}
        members={participants.filter(p => !p.linked)} locale={locale} request={request} refresh={()=>refresh(selected)} />}
      {!linked && <BotAppAttachments locale={locale} chatApps={chatApps} onOpenBrowserContext={onOpenBrowserContext} onError={setError} />}</>}
    extraTools={<><BotSpeechMuteButton zh={locale === 'zh-CN'} muted={speechMuted} onChange={changeSpeechMute} />
      {!linked && <BotApps key={selected} locale={locale} openComputer={participants.some(p=>!p.linked) ? site=>openComputer(undefined,site) : undefined} disabled={busy || attachingBrowser} browserApi={browserApi} onOpenBrowserContext={onOpenBrowserContext} chatApps={chatApps} />}</>} />;
  const callModal = !!activeCall && !desktopPet;
  const draftKey = activeCall ? `${desktopPet ? 'desktop' : 'video'}:${activeCall.companion.id}` : '';
  const petName = desktopPet && activeCall ? activeCall.companion.name : undefined;
  const canLaunch = companion?.enabled !== false && !bindingRequired && !callTarget;
  const bubbleLabel = zh ? '打开悬浮球' : 'Open floating avatar';
  const closeDesktopLabel = zh ? `关闭${petName}的桌面陪伴` : `Close desktop companion · ${petName}`;
  const musicEnabled = isActive && !covered && !!conversation?.memberIds.includes('user');
  // Memory, message details and role-card popups stay inside this conversation.
  // They may cover the card, but they do not change the playback scope.
  const videoSurface = useVideoSurface(api, selected, 'chat', musicEnabled && videoAttached, undefined, !browsingHistory);
  useInlineMusicSurface(selected, 'chat', musicEnabled && musicAttached);
  const stopMusic=useStopComputerMusic(),stopVideo=videoSurface.stopFor;
  const resetComputerPlayback=useEffectEvent((event:Extract<BotEvent,{type:'computer-reset'}>)=>{
    if (event.conversationId!==selected) return;
    const ids=conversation?.kind==='group'?new Set([
      'pc-play-computer-'+event.companionId,
      ...(snapshot?.messages??[]).filter(item=>item.senderId===event.companionId).flatMap(item=>[
        'result-'+item.id.slice(-68),...item.parts?.flatMap(part=>part.music?[part.music.id]:part.video?[part.video.id]:[])??[]
      ])]):undefined;
    if (!event.app || event.app==='music') stopMusic?.(selected,ids);
    if (!event.app || event.app==='video') stopVideo(ids);
  });
  useEffect(() => {
    if (!api) return;
    let reading = false, pending = false, subscribed = true;
    const queueRefresh = () => {
      pending = true;
      if (reading || refreshTimer.current || !subscribed) return;
      refreshTimer.current = setTimeout(async () => {
        refreshTimer.current = undefined; pending = false; reading = true;
        try { await refresh(); }
        finally { reading = false; if (pending && subscribed) queueRefresh(); }
      }, 100);
    };
    const unsubscribe = api.onEvent(event => {
      if (event.type==='computer-reset') { resetComputerPlayback(event);return; }
      if (event.type === 'changed' || event.type === 'data-cleared') memoryCatalog.clear();
      if (event.type === 'data-cleared') {
        setPanel(current => current && typeof current==='object' && 'companionId' in current &&
          (event.companionId==='*' || current.companionId===event.companionId) ? null : current);
        if (event.deleted) {
          clearBotCallPreferences(event.companionId);
          if (editing?.id === event.companionId) closeDialog();
          setDeleteTarget(target => target?.id === event.companionId ? undefined : target);
        }
        const room = snapshotRef.current?.conversations.find(item => item.id === selectedRef.current);
        if (event.companionId === '*' || room?.memberIds.includes(event.companionId)) {
          // A historical viewport must not retain erased rows when a fresh
          // state page is empty. Invalidate in-flight history responses too.
          setPanel(current => current === 'memory' || (current && typeof current === 'object' && 'messageId' in current) ? null : current);
          ++generation.current; resetTranscript(); sendAttempts.current.clear(); setError('');
          setSnapshot(current => current ? { ...current, messages: [], hasMore: false } : current);
          setDraftFiles(current => ({ ...current, [selectedRef.current]: [] }));
        }
        if (isActive) void refresh(); return;
      }
      if (!isActive) return;
      if (event.type === 'text') {
        if (event.conversationId !== selectedRef.current) return;
        const message = snapshotRef.current?.messages.find(item => item.id === event.messageId && item.conversationId === event.conversationId);
        if (message && !['queued', 'running'].includes(message.status)) return;
        if ((!snapshotRef.current?.transcriptTopicId || message) && (!followingLatest.current || historyMode.current)) setNewMessages(true);
        if (!historyMode.current || message) setStreams(current => Object.fromEntries([...Object.entries(current).filter(([id]) => id !== event.messageId).slice(-63), [event.messageId, event.text.slice(0, 512000)]]));
        if (!message) queueRefresh();
        return;
      }
      if (event.type === 'error' && (!event.conversationId || event.conversationId === selectedRef.current)) setError(event.message);
      queueRefresh();
    });
    return () => { subscribed = false; unsubscribe(); clearTimeout(refreshTimer.current); refreshTimer.current = undefined; invalidate(); };
  }, [memoryCatalog, api, isActive, refresh, invalidate, resetTranscript, editing?.id, closeDialog]);
  const editorSuspended = callModal || callTarget?.editorEpoch === editorEpoch;
  const notificationBlocked = !isActive || covered || !!(dialog || groupEdit || panel || deleteTarget || callModal || bindingOpen || identity || showMembers);
  if (notificationBlocked && notifications) setNotifications(undefined);
  return <BotCompanionSources.Provider value={sources}><BotDiagnostics.Provider value={{ api: launcherApi, state: bindings.state, openModelSettings: onOpenSettings, revealAppLog }}><div className={`bot-workspace bot-atmosphere${conversation ? ` has-context${showContext ? '' : ' context-collapsed'}` : ''}${deleteTarget || groupEdit || (dialog && !editorSuspended) || panel === 'memory' || callModal ? ' is-modal-open' : ''}`}>
    <div className="bot-window-chrome"><span>WorldlineBox <span>/</span> {t.space}</span></div>
    <aside className="bot-sidebar">
      <header><h1>{t.title}</h1>
        <button ref={bell} type="button" className="bot-notification-trigger" aria-label={zh?'通知':'Notifications'}
          title={zh?'通知':'Notifications'} aria-haspopup="dialog" aria-expanded={!!notifications}
          aria-controls={notifications ? notificationId : undefined}
          onClick={()=>setNotifications(current=>current ? undefined : {})}>
          <BotIcon name="bell"/><PendingCount count={reminders.count} zh={zh}/>
        </button>
        <BotDirectoryAdd zh={zh} create={kind=>kind==='folder'?setGroupEdit({action:'create'}):startDialog(kind)}/>
      </header>
      {notifications && !notificationBlocked && <BotNotifications anchor={bell} id={notificationId} scope={notifications}
        reminders={reminders} zh={zh} onLocate={openReminder} onClose={closeNotifications} onAll={()=>setNotifications({})}/>}
      <div className="bot-contact-search"><BotIcon name="search" />
        <input type="search" aria-label={t.find} placeholder={sidebarView==='chats' ? (sources.devices.size ? zh ? '搜索会话或设备' : 'Search chats or devices' : zh ? '搜索会话名称' : 'Search chat names') : (zh?'搜索伙伴、分组或群聊':'Search directory')}
          value={contactQuery} onChange={event => setContactQuery(event.target.value)} />
      </div>
      <div className="bot-sidebar-tabs" role="tablist" aria-label={t.title}>
        <button role="tab" aria-label={t.chats} aria-selected={sidebarView === 'chats'} onClick={() => { setSidebarView('chats'); setChatFilter('all'); }}>
          {t.chats}{conversationUpdates.hasPeerUpdates && <span className="bot-peer-unread-dot" aria-label={zh?'伙伴私聊有新消息':'New companion messages'} />}
        </button>
        <button role="tab" aria-label={t.contacts} aria-selected={sidebarView === 'contacts'} onClick={() => setSidebarView('contacts')}>{t.contacts}</button>
      </div>
      {sidebarView==='chats' && <div className="bot-list-filters">
        <select aria-label={zh?'聊天类型':'Chat type'} value={chatFilter} onChange={e=>setChatFilter(e.target.value as typeof chatFilter)}>
          <option value="all">{zh?'全部消息':'All messages'}</option><option value="direct">{zh?'我的私聊':'My direct chats'}</option>
          <option value="group">{zh?'群聊':'Groups'}</option><option value="peer">{zh?'伙伴私聊':'Between companions'}</option>
          <option value="world">{zh?'世界记录':'World chats'}</option><option value="active">{zh?'进行中与排队':'Active and queued'}</option><option value="archived">{zh?'已移出的聊天':'Archived chats'}</option>
        </select>
        <select aria-label={zh?'聊天排序':'Chat order'} value={pinsFirst?'pins':'recent'} onChange={e=>saveOrder(e.target.value==='pins')}>
          <option value="recent">{zh?'最新消息':'Latest message'}</option><option value="pins">{zh?'置顶优先':'Pinned first'}</option>
        </select>
      </div>}
      <div key={sidebarView} className="bot-scroll">{sidebarView !== 'contacts' ? visibleConversations.map(item => {
        const activity = snapshot?.conversationActivity?.[item.id];
        const members = item.memberIds.flatMap(id => people.get(id) ?? []);
        const person = item.kind === 'direct' ? members[0] : undefined;
        const author = activity?.senderId ? people.get(activity.senderId) : undefined;
        const isCounterpart = person && (author ? sameCompanion(person, author)
          : !activity?.senderId && activity?.senderName === person.name);
        const previewAuthor = activity && !isCounterpart && !(item.kind === 'peer' && members.some(member => member.linked))
          ? companionName(author, activity.senderName) : undefined;
        const previewDevice = author && sources.devices.size ? author.linked?.device ?? sources.local : undefined;
        const online = person?.linked?.available && person.linked.online && !person.linked.paused;
        const presence = person && !person.linked ? snapshot?.presence?.[person.id] : undefined;
        return <div className={`bot-conversation-row${item.pinned ? ' is-pinned' : ''}`} key={item.id}><button className={`bot-contact bot-conversation ${selected === item.id ? 'selected' : ''}`} aria-current={selected === item.id ? 'page' : undefined} onContextMenu={event=>{event.preventDefault();event.stopPropagation();setRoomMenu({id:item.id,anchor:event.currentTarget,x:event.clientX,y:event.clientY});}}
        onKeyDown={event=>{if(event.key==='ContextMenu' || event.shiftKey && event.key==='F10'){event.preventDefault();const rect=event.currentTarget.getBoundingClientRect();setRoomMenu({id:item.id,anchor:event.currentTarget,x:rect.left+12,y:rect.bottom});}}}
        onClick={() => item.id === selected ? readVisible() : selectConversation(item.id)}>
        {item.kind === 'group' || item.kind === 'peer' ? <BotPeerAvatar companions={members} presence={snapshot?.presence} locale={locale} /> : <BotAvatar companion={person} presence={presence} linkedOnline={online} locale={locale} name={item.title} symbol={item.kind === 'world' ? '◎' : undefined} />}<span className="bot-conversation-copy"><span className="bot-conversation-title"><BotRoomTitle room={item} members={members} />
          {item.archived && <span className="bot-archive-label">{zh?'已移出':'Archived'}</span>}
          {activity && !item.pinned && !item.archived && !turnsByRoom.has(item.id) && <ConversationTime value={activity.updatedAt} zh={locale==='zh-CN'} />}
          {!!unread?.[item.id] && <b className="bot-room-unread-count">{(unread[item.id] ?? 0) > 99 ? '99+' : unread[item.id]}</b>}{(item.kind === 'peer' || !unread) && conversationUpdates.unread(item.id) && <i className="bot-conversation-unread" aria-label={locale === 'zh-CN' ? '有新消息' : 'New messages'} />}</span>
          <span className="bot-conversation-detail">
            {person?.linked && <small className={online ? 'bot-contact-online' : undefined}>{online?(zh?'在线':'Online'):(zh?'离线':'Offline')}</small>}
            {person && !person.linked && (presence || person.enabled === false) && <small className="bot-contact-status">
              <BotPresenceText presence={presence} locale={locale} enabled={person.enabled} />
            </small>}
            {item.kind !== 'direct' && <small className="bot-conversation-kind">{item.kind === 'peer'
              ? zh ? '伙伴私聊 · 旁观' : 'Companion chat · Observing'
              : zh ? `${item.memberIds.length} 位成员${item.kind === 'world' ? ' · 世界记录' : ''}` : `${item.memberIds.length} members${item.kind === 'world' ? ' · World record' : ''}`}</small>}
            {activity && <small className="bot-conversation-preview">
              {previewAuthor && <><bdi title={previewDevice ? `${previewAuthor} (${previewDevice})` : previewAuthor}>{previewAuthor}</bdi>：</>}
              <span>{activity.preview}</span>
            </small>}
          </span>
        </span>
      </button><button type="button" className="bot-conversation-pin" aria-label={`${locale === 'zh-CN' ? item.pinned ? '取消置顶聊天' : '置顶聊天' : item.pinned ? 'Unpin chat' : 'Pin chat'} · ${item.title}`} title={locale === 'zh-CN' ? item.pinned ? '已置顶 · 点击取消置顶' : '置顶聊天' : item.pinned ? 'Pinned · Click to unpin' : 'Pin chat'} aria-pressed={!!item.pinned} disabled={pinning[item.id]} onClick={() => void pinConversation(item.id, !item.pinned)}><BotIcon name={item.pinned ? 'pin-filled' : 'pin'} /></button>{item.archived && !turnsByRoom.has(item.id) && <button className="bot-archive-restore" type="button" title={zh?'移回聊天列表':'Restore to chats'} aria-label={(zh?'移回聊天列表 · ':'Restore to chats · ')+item.title} onClick={()=>void archiveConversation(item.id,false)}><BotIcon name="history"/></button>}{snapshot && turnsByRoom.has(item.id) && <BotTurnList roomName={conversationName(item, members)} turns={turnsByRoom.get(item.id)!} companions={snapshot.companions} zh={zh} onLocate={locateTurn}/>}</div>; }) : snapshot && <BotDirectory
          snapshot={snapshot} locale={locale} search={contactQuery} pending={reminders.counts}
          contactMenu={contactMenu} roomMenu={roomMenu} onContactMenu={setContactMenu} onRoomMenu={setRoomMenu}
          onContact={id=>void open(id)} onNotify={companionId=>setNotifications({companionId})}
          onRoom={room=>{setSidebarView('chats'); setContactQuery(''); setChatFilter(room.archived?'archived':'all'); selectConversation(room.id);}}
          onManage={setManagedGroup} onCreateRoom={()=>startDialog('group')} onEdit={setGroupEdit}/>}
      {sidebarView === 'chats' && !sidebarCount && snapshot && !(peerOnly && !contactQuery) && <p className="bot-sidebar-no-results">{locale === 'zh-CN' ? '没有匹配的会话' : 'No matching conversations'}</p>}</div>
      {sidebarPages > 1 && <nav className="bot-sidebar-pagination" aria-label={locale === 'zh-CN' ? '聊天列表分页' : 'Chat list pages'}><span>{locale === 'zh-CN' ? `${sidebarCount} 项` : `${sidebarCount} items`}</span><button type="button" disabled={!sidebarPage} aria-label={locale === 'zh-CN' ? '上一页聊天' : 'Previous chats'} onClick={() => setSidebarPaging({ key: sidebarKey, page: sidebarPage - 1 })}>‹</button><small>{sidebarPage + 1} / {sidebarPages}</small><button type="button" disabled={sidebarPage + 1 >= sidebarPages} aria-label={locale === 'zh-CN' ? '下一页聊天' : 'Next chats'} onClick={() => setSidebarPaging({ key: sidebarKey, page: sidebarPage + 1 })}>›</button></nav>}
      <div className="bot-sidebar-footer">
        <button type="button" className="bot-identity-trigger" disabled={loadingIdentity} onClick={async () => {
          setLoadingIdentity(true);
          const result = await request({ type: 'user.identity' });
          setLoadingIdentity(false);
          if (result.ok) setIdentity({ name: result.userName ?? '', bio: result.userBio ?? '', avatar: result.userAvatar });
        }}>
          <BotIcon name="profile" />{zh ? '我的资料' : 'My profile'}<BotIcon name="edit" />
        </button>
      </div>
    </aside>
    <main className={`bot-main${conversation?.kind === 'group' ? ' is-group-conversation' : ''}`}>
      <header className={`bot-chat-header${conversation?.kind === 'group' ? ' is-group' : ''}`}>
        <div className="bot-chat-identity">
          {conversation?.kind === 'group' ? <button className="bot-group-avatar-trigger" type="button" aria-label={locale === 'zh-CN' ? '查看群聊成员' : 'View group members'} onClick={() => setManagedGroup(selected)}><BotPeerAvatar companions={participants} presence={snapshot?.presence} locale={locale} /></button>
            : observing ? <BotPeerAvatar companions={participants} presence={snapshot?.presence} locale={locale} />
            : <BotAvatar companion={conversation?.kind === 'direct' ? companion : undefined} symbol={conversation?.kind === 'world' ? '◎' : undefined} name={conversation?.title ?? t.title} />}
          <div className="bot-chat-title">
            {conversation ? <BotRoomTitle room={conversation} members={participants} heading /> : <h2>{t.title}</h2>}
            <div className="bot-chat-title-status">
              {observing && <span className="bot-peer-header-label"><BotIcon name="profile" />{locale === 'zh-CN' ? '伙伴私聊 · 旁观' : 'Companion chat · Observing'}</span>}
              {conversation?.kind === 'group' && <button type="button" className="bot-group-members-trigger" aria-label={locale === 'zh-CN' ? '管理群聊成员' : 'Manage group members'} onClick={() => setManagedGroup(selected)} title={[conversation.memberIds.includes('user') ? t.user : '', ...participants.map(person => person.name)].filter(Boolean).join('、')}><BotIcon name="users" />{locale === 'zh-CN' ? `${conversation.memberIds.length} 位成员 · ${conversation.memberIds.includes('user') ? '你在群中' : '仅查看'}` : `${conversation.memberIds.length} members · ${conversation.memberIds.includes('user') ? 'You are a member' : 'View only'}`}</button>}
              {linked && <span className="bot-chat-subtitle">{linkedStatus} · {linked.agent==='@device'?(zh?'设备互传':'Device chat'):(zh?'远端伙伴':'Remote companion')}</span>}
              {!linked && conversation?.kind === 'direct' && companion?.enabled !== false && !participants.some(person => snapshot?.presence?.[person.id]) && <span className="bot-chat-subtitle">{t.private} · {t.connected}</span>}
              {(observing || conversation?.kind==='group') && (turnsByRoom.get(selected) ?? []).filter(turn=>turn.state==='running').slice(0,1).map(turn=>
                <span key={turn.replyId} className="bot-chat-subtitle">{companionName(people.get(turn.companionId))} <BotSourceTag person={people.get(turn.companionId)} /> · {zh?'正在回复':'Replying'}</span>)}
              {!linked && !observing && conversation?.kind!=='group' && <BotPresenceSummary companions={participants} presence={snapshot?.presence} locale={locale} />}
            </div>
          </div>
        </div>
        <nav aria-label={t.title}>
        {bindingRequired && !observing && conversation && api && <button type="button" onClick={() => { setReviewTarget(undefined); setPanel('memory'); }}><BotIcon name="memory" />{t.memory}</button>}
        {observing && <div className="bot-peer-topic-filter">
          <button type="button" className="bot-topic-current" aria-label={locale==='zh-CN'?'筛选伙伴私聊话题':'Filter companion chat topics'} aria-expanded={peerTopicsOpen} onClick={()=>setPeerTopicsOpen(open=>!open)}>
            <BotIcon name="history"/><span>{peerTopic && !showingLocatedHistory ? peerTopic.title : locale==='zh-CN'?'全部话题':'All topics'}</span><BotIcon name="chevron-down"/>
          </button>
          {peerTopicsOpen && <BotTopicPicker key={selected} conversationId={selected} currentId={peerTopic?.id} locale={locale} request={request} refresh={()=>refresh(selected)} onView={viewPeerTopic} onClose={()=>setPeerTopicsOpen(false)}/>}
        </div>}
        {conversation?.memberIds.includes('user') && !observing && <label className="bot-source-filter">
          <select aria-label={locale === 'zh-CN' ? '话题显示范围' : 'Topics to display'} value={topicOnlyRooms.includes(selected) && !showingLocatedHistory ? 'current' : 'all'} onChange={event => changeTopicView(event.target.value === 'current')}>
            <option value="all">{locale === 'zh-CN' ? '全部话题' : 'All topics'}</option>
            <option value="current">{locale === 'zh-CN' ? '仅当前话题' : 'Current topic only'}</option>
          </select>
        </label>}
        {(sourceLabels.size > 1 || sourceFilter || [...sourceLabels.keys()].some(id => id !== 'desktop')) && <label className="bot-source-filter">
          <select aria-label={locale === 'zh-CN' ? '消息来源' : 'Message source'} value={sourceFilter} onChange={event => setSourceChoice({ room: selected, id: event.target.value })}>
            <option value="">{locale === 'zh-CN' ? '全部来源' : 'All sources'}</option>
            {[...sourceLabels].map(([id, label]) => <option key={id} value={id}>{label}{[...sourceLabels.values()].filter(value => value === label).length > 1 ? ' · ' + id.slice(-6) : ''}</option>)}
          </select>
        </label>}
        {api && !observing && !linked && participants.some(person=>!person.linked) && <button type="button" className="bot-pc-open"
          aria-label={zh ? '个人电脑' : 'Personal computer'} title={zh ? '个人电脑' : 'Personal computer'} onClick={()=>openComputer()}>
          <BotIcon name="monitor"/></button>}
        {!linked && !bindingRequired && <BotExecutorNotice api={launcherApi} zh={locale === 'zh-CN'} companionIds={participants.map(person => person.id)} onOpenLauncher={onOpenLauncher} />}
        {conversation?.kind === 'group' && <label className="bot-group-policy" title={smartParticipationHint}><span>{t.replyMode}</span><select aria-label={t.replyMode} aria-description={smartParticipationHint} value={conversation.participationMode ?? 'automatic'} onChange={event => {
          const origin = selected;
          void request({ type: 'conversation.policy', conversationId: origin, participationMode: event.target.value as BotParticipationMode }).then(result => {
            if (result.ok && selectedRef.current === origin) void refresh(origin);
          });
        }}><option value="automatic">{t.automatic}</option><option value="all">{t.all}</option><option value="mentions">{t.mentions}</option></select></label>}
        {conversation?.kind === 'group' && !observing && <button type="button" className="bot-group-stop" disabled={busy || !api} onClick={() => {
          const origin = selected; setBusy(true);
          void api?.request({ type: 'message.send', conversationId: origin, requestId: crypto.randomUUID(), content: locale === 'zh-CN' ? '停止讨论' : 'stop' }).then(result => {
            if (!result.ok) setError(result.error ?? (locale === 'zh-CN' ? '停止讨论失败' : 'Could not stop the discussion'));
            if (selectedRef.current === origin) void refresh(origin);
          }).catch(failure => setError(String(failure))).finally(() => setBusy(false));
        }}><BotIcon name="stop"/>{locale === 'zh-CN' ? '停止讨论' : 'Stop discussion'}</button>}
        {conversation?.kind === 'world' && <button aria-pressed={showWorld} onClick={() => setShowWorld(!showWorld)}>{t.scene}</button>}
        {desktopPet && activeCall ?
          <button type="button" className="bot-desktop-toggle" title={closeDesktopLabel} aria-label={closeDesktopLabel} onClick={() => closeCall()}>
            <BotIcon name="close" /><span>{zh ? '关闭桌面伙伴' : 'Close desktop companion'}</span>
          </button>
          : !linked && companion && conversation?.kind === 'direct' && conversation.memberIds.includes('user') && <>
          {desktopPetApi()?.supported && <button type="button" className="bot-desktop-toggle" disabled={!canLaunch} title={bubbleLabel} aria-label={bubbleLabel}
            onClick={() => void reserveSession({ conversationId: selected, companionId: companion.id, desktop: true })}>
            <BotIcon name="floating-avatar" /><span>{zh ? '悬浮球' : 'Floating avatar'}</span>
          </button>}
          <button type="button" className="bot-call-entry" disabled={!canLaunch} aria-label={zh ? '拨打伙伴电话' : 'Call companion'} title={zh ? '发起视频会面' : 'Start a video meeting'} onClick={() => void reserveSession({ conversationId: selected, companionId: companion.id })}><BotIcon name="phone" /><span>{zh ? '拨号' : 'Call'}</span></button>
        </>}
        {!linked && companion && conversation?.kind === 'direct' && <button className="bot-profile-trigger" aria-label={t.edit} title={t.edit} onClick={() => startDialog('companion', companion)}><BotIcon name="card" /><span>{t.edit}</span></button>}
      </nav></header>
      {error && <div className="bot-error" role="alert">
        <span className="bot-error-toast-icon"><BotIcon name="info" /></span>
        <BotErrorNotice message={error} zh={locale === 'zh-CN'} toast />
        <button type="button" className="bot-error-toast-close" aria-label={t.close} onClick={() => setError('')}><BotIcon name="close" /></button>
      </div>}
      {!bindingRequired && showWorld && conversation?.kind === 'world' && api && companion && <BotWorldScene key={`${selected}:${companion.id}`} api={api} conversationId={selected} companionId={companion.id} isActive={isActive} />}
      <div className="bot-chat-body">
        <section className={`bot-thread-column${draggingFiles ? ' is-file-drag' : ''}`} aria-label={conversation?.title ?? t.title}
          onPaste={event => { if (!bindingRequired && !observing && mediaApi && isBotFilePaste(event.clipboardData, () => mediaApi.hasClipboardFiles?.(selected) ?? false)) { event.preventDefault(); void addFiles(undefined, true); } }}
          onDragOver={event => { if (mediaApi && selected && event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = bindingRequired || observing ? 'none' : 'copy'; if (!bindingRequired && !observing) setDraggingFiles(true); } }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDraggingFiles(false); }}
          onDrop={event => { if (!event.dataTransfer.files.length) return; event.preventDefault(); setDraggingFiles(false); if (bindingRequired || observing) return; const paths = mediaApi?.getDroppedFilePaths([...event.dataTransfer.files]) ?? []; if (paths.length) void addFiles(paths); }}>
        {draggingFiles && <div className="bot-file-drop-hint">{locale === 'zh-CN' ? '松开鼠标，添加到当前聊天' : 'Drop files into this chat'}</div>}
        <div className="bot-transcript-region">
        <div className="bot-transcript" role="log" aria-live={browsingHistory || scrolledAway ? 'off' : 'polite'} ref={scroll}
          onContextMenu={event=>{
            if(event.defaultPrevented || !(event.target instanceof Element) ||
              event.target.closest('a,button,input,textarea,video,audio,img,[contenteditable=true]')) return;
            const anchor=event.target.closest<HTMLElement>('[data-bot-message]');
            const message=anchor && timeline.find(row=>!row.item && row.message.id===anchor.dataset.botMessage)?.message;
            if(!anchor || !message || !(message.status==='sent' && message.content.trim() ||
              !observing && (message.execution?.sessionId || pendingQuestions.some(q=>q.messageId===message.id)))) return;
            const selection=window.getSelection(), text=anchor.querySelector('.bot-message-text');
            if(selection && !selection.isCollapsed && (!text?.contains(selection.anchorNode) || !text.contains(selection.focusNode))) return;
            event.preventDefault(); event.stopPropagation();
            const excerpt=selection?.toString().trim() || undefined;
            setMessageMenu({id:message.id,anchor,x:event.clientX,y:event.clientY,excerpt});
          }}
          onScroll={event => updateTranscriptScroll(event.currentTarget)}>
          {!snapshot ? <div className="bot-empty">{api ? t.loading : t.unavailable}</div> : !conversation ? <div className="bot-empty"><h2>{t.empty}</h2><p>{t.intro}</p><button onClick={() => startDialog('companion')}>{t.add}</button></div> : <>
            {!messages.length && <div className="bot-empty bot-conversation-welcome">
              {observing ? <BotPeerAvatar companions={participants} locale={locale} /> : <BotAvatar companion={companion} name={conversation.title} large />}
              {sourceFilter ? <>
                <h2>{zh ? '当前记录中没有来自此来源的消息' : 'No messages from this source in view'}</h2>
                <button type="button" className="bot-welcome-link" onClick={() => setSourceChoice({ room: selected, id: '' })}>{zh ? '显示全部来源' : 'Show all sources'}</button>
              </> : linked ? <>
                <h2>{linked.label}</h2>
                <p>{linked.agent === '@device'
                  ? (zh ? '直接与这台设备互发消息和文件。' : 'Exchange messages and files directly with this device.')
                  : (zh ? `这位伙伴将从「${linked.device}」回复你。` : `This companion replies from ${linked.device}.`)}</p>
              </> : emptyTopic ? <><h2>{peerTopic?.title ?? snapshot.chatRuntime?.topic?.title}</h2><p>{locale === 'zh-CN' ? '这个话题还没有消息。' : 'No messages in this topic yet.'}</p></> : <>
                <h2>{observing ? locale === 'zh-CN' ? '这两位伙伴还没有私聊记录' : 'No conversation between these companions yet' : locale === 'zh-CN' ? `想和${conversation.kind === 'direct' ? companion?.name ?? conversation.title : '伙伴们'}聊些什么？` : 'What would you like to talk about?'}</h2>
                {observing ? <p>{zh ? '他们交流时，消息会出现在这里。打开记录不会替他们发言。' : 'Their messages will appear here. Opening this view does not send a message.'}</p>
                  : (conversation.kind !== 'direct' || companion?.enabled !== false) && <BotChatWelcomeHint zh={zh} active={isActive && !covered && !bindingOpen} state={bindings.state} direct={conversation.kind === 'direct'} drafting={!!draft} onOpenLauncher={onOpenLauncher} onOpenSettings={onOpenSettings} />}
                {!observing && conversation.kind === 'direct' && !bindingRequired && companion?.enabled !== false && !draft && !busy && !callModal && <div className="bot-starters" role="group" aria-label={zh ? '选择开场白' : 'Choose a conversation starter'}>
                  {([
                    ['chat', zh ? '聊聊今天' : 'Catch up', zh ? '今天发生了一件事，想和你聊聊。' : 'Something happened today that I’d like to share.'],
                    ['sparkles', zh ? '找点灵感' : 'Get inspired', zh ? '一起想几个有趣的点子吧，主题是' : 'Let’s brainstorm some ideas for '],
                    ['tasks', zh ? '一起做计划' : 'Make a plan', zh ? '帮我安排一下接下来的计划，我想' : 'Help me plan how to '],
                  ] as const).map(([icon, label, text]) => <button key={icon} type="button" title={text} onClick={() => {
                    setDraft(text);
                    starterField.current?.focus();
                  }}><BotIcon name={icon} />{label}</button>)}
                </div>}
              </>}
            </div>}
            {snapshot.hasMore && <button className="bot-earlier" disabled={loadingLatest} onClick={() => void earlier()}>{t.more}</button>}
            {timeline.map(({ key, message, at, item, streamedText }, index) => {
              const author = people.get(message.senderId);
              const authorName = companionName(author, message.senderName || t.user);
              const canInspectMemory = !!api && !item && inspectableMessage(message, localOwners);
              const canCopyText = (message.senderId === 'user' || message.status === 'sent') && !!message.content.trim();
              const canReadAloud = canCopyText && message.senderId !== 'user';
              const hasSession = message.senderId !== 'user' && !observing && !!message.execution?.sessionId;
              const notice = !item && messageNotice(message);
              const standalone = notice === 'standalone';
              const topicLink = !item && message.topic && message.topic.id !== (observing ? snapshot.transcriptTopicId : snapshot.chatRuntime?.topic?.id) && <button
                className="bot-message-topic" type="button" title={observing ? (locale==='zh-CN'?'查看这个话题':'View this topic') : (locale==='zh-CN'?'接续这个话题':'Continue this topic')}
                onClick={() => {
                  if (observing) viewPeerTopic(message.topic);
                  else void request({type:'topic.select',conversationId:selected,topicId:message.topic!.id}).then(result=>{if(result.ok)void refresh(selected);});
                }}><BotIcon name="history"/><span>{message.topic.title}</span></button>;
              const messageActions = !item && (canCopyText || hasSession || canInspectMemory) && <div
                className={standalone ? 'bot-notice-tools' : 'bot-message-actions'} data-live={message.status === 'running' || undefined}>
                {canCopyText && <button type="button" title={copied === message.id ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
                  aria-label={zh ? '复制' : 'Copy'} onClick={() => copyText(message.id,message.content)}>
                  <BotIcon name={copied === message.id ? 'check' : 'copy'} />
                </button>}
                {canReadAloud && <button type="button" title={zh ? '朗读' : 'Read aloud'} aria-label={zh ? '朗读' : 'Read aloud'} aria-pressed={speech.active === message.id} disabled={!api?.speech || speechMuted} onClick={() => speech.play(selected, message.id)}><BotIcon name={speech.active === message.id ? 'stop' : 'volume'} /></button>}
                {canInspectMemory && <button type="button" className="bot-message-memory-open" title={zh ? '查看记忆' : 'View memory'}
                  aria-label={zh ? '查看记忆' : 'View memory'} aria-haspopup="dialog" aria-expanded={panel === 'memory' && messageMemory?.messageId === message.id}
                  onClick={() => {
                    setReviewTarget(undefined);
                    setPanel({ conversationId: selected, messageId: message.id, eventId: message.eventId, senderId: message.senderId });
                  }}><BotIcon name="memory" /></button>}
                {message.senderId !== 'user' && !observing && message.status === 'sent' && !!message.execution?.steps.length && !message.execution.followup && <button type="button"
                  title={zh ? '查看执行过程' : 'View execution'} aria-label={zh ? '查看执行过程' : 'View execution'}
                  aria-expanded={traceMessageId === message.id} onClick={() => setTraceMessageId(current => current === message.id ? '' : message.id)}><BotIcon name="list" /></button>}
                {hasSession && <button type="button" title={zh ? '在 DSH 工作台查看会话' : 'View session in DSH workbench'} onClick={() => showExecution(message.id)}><BotIcon name="workbench" /></button>}
              </div>;
              return <Fragment key={key}>
              {messageDay(at) && (index === 0 || messageDay(at) !== messageDay(timeline[index - 1]!.at)) && <div className="bot-chat-day"><BotTime at={at} zh={zh} dayOnly /></div>}
              {item ? <BotTurnItem item={item} message={message} at={at} locale={locale} userName={t.user} companion={author}
                questions={pendingQuestions} selectedQuestion={selectedQuestion} actions={snapshot.pendingActions}
                onQuestion={setSelectedQuestion} onWorkbench={showExecution} onOpenUrl={onOpenUrl} />
                : <>{!standalone && <article key={message.id} data-bot-message={message.id}
                  data-after-prompt={timeline[index - 1]?.message.id === message.id && message.status === 'running' && !message.content && !streamedText || undefined}
                  className={`bot-message ${message.senderId === 'user' ? 'from-user' : ''}${message.senderId === 'schedule' ? ' bot-message-system' : ''}`}>
              <div className="bot-message-avatar"><BotAvatar companion={author} name={authorName} /></div>
              <div className="bot-message-content"><div className="bot-message-author">{message.senderId === 'schedule' && <BotIcon name="calendar" />}<span className="bot-author-name">{message.senderId === 'schedule' ? (zh ? '日程提醒' : 'Schedule') : authorName}</span><BotSourceTag person={author} />{message.guidancePending ? <small className="bot-input-kind">{zh ? '正在追加…' : 'Adding…'}</small> : message.guidance && <small className="bot-input-kind">{zh ? '补充' : 'Follow-up'}</small>}<time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString(locale)}>{new Date(message.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })}</time>
                {message.deviceDelivery && <small className="bot-message-state" role="status">
                  {message.deviceDelivery === 'received' ? (zh ? '对方已收件' : 'Delivered')
                    : message.deviceDelivery === 'pending' ? (zh ? '等待收件确认' : 'Awaiting receipt')
                    : (zh ? '未确认送达，请核对后再发' : 'Delivery unconfirmed. Check before resending.')}
                </small>}
                {message.senderId !== 'user' && ['queued', 'running'].includes(message.status) && (observing ? <p role="status" className="bot-peer-observer-progress"><BotIcon name="clock" />{botReplyProgressLabel(message.status, message.progress, locale)}</p> : <BotReplyProgressIndicator message={snapshot.messages.find(raw => raw.id === message.id) ?? message} locale={locale} onStop={() => void request({ type: 'reply.cancel', messageId: message.id }).then(() => refresh())} />)}
                {message.origin && <button type="button" className="bot-source-badge" title={message.origin.label + ' · ' + message.origin.id} onClick={() => setSourceChoice({ room: selected, id: sourceFilter === message.origin!.id ? '' : message.origin!.id })}><BotIcon name={message.origin.kind === 'mobile' ? 'mobile' : 'apps'} /><span>{message.origin.label}</span></button>}
                {!!message.apps?.length && (!message.browserContext || message.apps.some(id => id !== 'browser')) &&
                  <BotMessageApps ids={message.apps} locale={locale} />}
                {message.senderId !== 'user' && !['queued', 'running'].includes(message.status) && <BotReplyTiming timing={message.timing} locale={locale} />}{topicLink}</div>
              <BotMessageBody workbench={api && !observing && message.senderId !== 'user' && message.appSteps?.length ? {
                api, browserApi, active: musicEnabled && !callModal, onOpenAssets, author,
                openedApps: runningApps?.room===selected && runningApps.actor===message.senderId ? runningApps.apps : undefined,
                onLaunchApp: author && !author.linked && participants.some(p=>p.id===author.id)
                  ? (launch,fullscreen)=>setComputer({room:selected,actor:author.id,visible:true,launch,fullscreen}) : undefined,
                onOpenNetwork, onScreenshot:()=>onComputerCapture?.('screenshot'),
                mention: conversation.kind === 'group' && author ? participants.filter(p => p.name === author.name).length > 1 ? author.id : author.name : undefined,
                topicId: snapshot.chatRuntime?.running.find(turn => turn.messageId === message.id)?.topicId,
                onOpenExecution: hasSession ? () => showExecution(message.id) : undefined,
              } : undefined} statusInTimeline={!!notice} message={message} streamedText={streamedText} statusText={status(message)} locale={locale} apps={chatApps.apps} musicEnabled={musicEnabled && musicAttached} videoPlayback={videoSurface} mediaApi={mediaApi} onOpenUrl={onOpenUrl} onOpenBrowserContext={onOpenBrowserContext} questionAvailable={!message.execution?.question || pendingQuestions.some(q=>q.id === message.execution?.question?.id)} onOpenQuestion={setSelectedQuestion} />
              {messageActions}
              {!observing && traceMessageId === message.id && message.status === 'sent' && message.execution &&
                <div className="bot-message-progress"><BotExecutionDetails execution={message.execution} locale={locale} initiallyExpanded onDismiss={() => setTraceMessageId('')} /></div>}
              </div>
            </article>}
              {notice && <BotSystemNotice message={message} locale={locale} standalone={standalone} observing={observing}
                onContinue={observing ? undefined : (requestId, text) => request({type:'execution.continue',messageId:message.id,requestId,text})}>
                {standalone && <>{topicLink}{messageActions}</>}
              </BotSystemNotice>}
            </>}</Fragment>;
            })}
          </>}
        </div>
        {conversation && (browsingHistory || scrolledAway) && <div className="bot-jump-latest">
          {loadingLatest ? <span role="status">{t.loadingLatest}</span> : newMessages && <span role="status">{t.newer}</span>}
          <button type="button" disabled={loadingLatest} onClick={() => void jumpToLatest()}>{t.latest}<BotIcon name="arrow" /></button>
        </div>}
        </div>
        {conversation && (observing || conversation.kind==='group') && snapshot && speakerQueue.length>0 && <div className="bot-queue-dock"><BotTurnList key={conversation.id} inChat turns={speakerQueue} companions={snapshot.companions} roomName={roomTitle} zh={zh} onLocate={locateTurn}/></div>}
        <BotQuestionDock room={selected} authoritative={snapshot?.pendingQuestions !== undefined} questions={pendingQuestions} companions={snapshot?.companions ?? []} locale={locale}
          inChat={inChatQuestions} atLatest={!browsingHistory && !scrolledAway && timeline.at(-2)?.item?.kind === 'question'}
          selected={selectedQuestion} onSelect={setSelectedQuestion} onOpenUrl={onOpenUrl}
          onAnswer={async (question,text) => {
            const result = await request({type:'execution.answer', messageId:question.messageId, questionId:question.id, text});
            if (result.ok) {
              const local = selectedRef.current === question.conversationId ? pendingQuestions : undefined;
              setSnapshot(current => current && ({ ...current,
                pendingActions: current.pendingActions?.filter(item => item.kind !== 'question' || item.id !== question.id),
                pendingQuestions: (current.pendingQuestions ?? local)?.filter(item => item.id !== question.id),
              }));
            }
            return result;
          }}/>
        {observing && nativeApprovalCards}
        {observing ? <BotPeerDock participants={participants} zh={zh} pinned={!!conversation.pinned}
          pinning={!!pinning[selected]} joining={joiningPeer === selected} viewingHistory={panel === 'history'}
          onChat={id => void open(id)} onPin={() => void pinConversation(selected, !conversation.pinned)}
          onHistory={() => setPanel(panel === 'history' ? null : 'history')} onJoin={() => void joinPeer()} />
          : conversation?.kind === 'group' && !conversation.memberIds.includes('user')
            ? <div className="bot-peer-viewing"><BotIcon name="users" />{zh ? '当前聊天仅可查看。' : 'This chat is view only.'}</div>
            : !callModal && composer}
        </section>
      </div>
    </main>
    {workWindow && workOwner && <WorkWindow key={selected} zh={zh} room={selected} owner={workOwner} people={workPeople} request={request} refresh={() => refresh(selected)}
      jobs={workDirectory} total={snapshot?.workTotal} turns={turnsByRoom.get(selected) ?? []} messages={snapshot?.messages}
      locate={message => { setWorkWindow(undefined); void locateMessage(message); }}
      current={snapshot?.chatRuntime?.topic} initial="" mode={workWindow.mode} focusId={workWindow.focusId}
      close={() => setWorkWindow(undefined)} sent={() => undefined} />}
    {identity && <UserProfileDialog initial={identity} zh={zh} request={request} close={() => setIdentity(undefined)} />}
    {showContext && conversation && <BotChatContext key={`chat-context:${selected}`}
      computerRef={api && localOwner ? setPreviewHost : undefined}
      conversation={conversation} companions={participants} presence={snapshot?.presence} locale={locale} onClose={() => setShowContext(false)} onEdit={person => startDialog('companion', person)}
      onShortcut={(person, action) => {
        if (compactContext) setShowContext(false);
        if (action === 'history') setPanel('history');
        else startDialog('companion', person, action);
      }} onMemory={() => { setReviewTarget(undefined); setPanel('memory'); }} onMembers={() => setManagedGroup(selected)} onContact={id => void open(id)} onJoinPeer={() => void joinPeer()} joiningPeer={joiningPeer === selected} request={request} onChanged={() => void refresh(selected)}
      work={workOwner && !linked ? { jobs:workDirectory, total:snapshot?.workTotal, active:snapshot?.activeWork, turns:turnsByRoom.get(selected) ?? [], open:(workId?:string) => setWorkWindow({mode:'view',focusId:workId}), assign:() => setWorkWindow({mode:'plan'}) } : undefined} />}
    {!showContext && conversation && <div className="bot-context-collapsed"><button type="button" onClick={() => setShowContext(true)} aria-expanded="false" aria-label={locale === 'zh-CN' ? '展开聊天信息' : 'Expand chat information'} title={locale === 'zh-CN' ? '展开聊天摘要' : 'Expand chat summary'}><BotIcon name="panel-expand" /></button></div>}
    {panel === 'memory' && api && messageMemory && conversation && (memoryDestination
      ? <BotMemoryWorkspace key={JSON.stringify([selected, messageMemory.messageId, memoryDestination.companionId])}
        catalogCache={memoryCatalog} api={api} conversationId={selected} companions={messageOwners} locale={locale}
        title={roomTitle} suspended={callModal}
        initialCompanionId={memoryDestination.companionId} initialTab={memoryDestination.tab === 'learning' ? undefined : memoryDestination.tab}
        showPresence={privateChat} openExperiences={privateChat && memoryDestination.tab === 'learning'}
        initialNoteId={memoryDestination.noteId} initialQuery={memoryDestination.query}
        onClose={() => setPanel(current => current === messageMemory ? { ...messageMemory, destination: undefined } : current)} />
      : !callModal && <BotMessageMemoryPanel key={JSON.stringify([selected, messageMemory.messageId, messageOwners.map(item => item.id)])}
        api={api} conversationId={selected} messageId={messageMemory.messageId} companions={messageOwners} locale={locale}
        executionFor={(replyId, ownerId) => !observing ? allMessages.find(row =>
          row.id === replyId && row.senderId === ownerId && (row.status === 'running' || row.status === 'sent') && !row.execution?.followup)?.execution : undefined}
        initialCompanionId={messageMemory.senderId} showPresence={privateChat}
        onClose={() => setPanel(current => current === messageMemory ? null : current)}
        onOpenMemory={(companionId, tab = 'archive', noteId, query) => {
          if (!messageOwners.some(owner => owner.id === companionId)) return;
          setPanel(current => current === messageMemory ? {
            ...messageMemory, destination: { companionId, tab, noteId, query },
          } : current);
        }} />)}
    {panel==='memory' && api && !messageMemory && (contactMemory ? memoryContact && <BotMemoryWorkspace
      key={`contact:${contactMemory.conversationId}`} conversationId={contactMemory.conversationId} companions={[memoryContact]}
      showPresence openExperiences={contactMemory.experiences} catalogCache={memoryCatalog} api={api}
      locale={locale} title={memoryContact.name} suspended={callModal} onClose={()=>setPanel(null)}/>
      : conversation && !observing && <BotMemoryWorkspace key={`memory:${selected}`} reviewTarget={reviewTarget}
        catalogCache={memoryCatalog} api={api} conversationId={selected} companions={participants} locale={locale}
        title={conversation.title} suspended={callModal} showPresence={privateChat}
        onClose={()=>setPanel(null)}/>)}
    {panel === 'history' && api && <BotHistoryDialog key={`history:${selected}`} api={api} conversationId={selected} locale={locale} companions={snapshot?.companions} suspended={callModal}
      title={roomTitle} onClose={() => setPanel(null)} onLocate={message => { setPanel(null); void locateMessage(message); }} />}
    {showMembers && <BotGroupMembers conversation={showMembers} companions={snapshot?.companions.filter(c=> !c.linked || c.linked.available && c.linked.agent!=='@device') ?? []} presence={snapshot?.presence}
      locale={locale} request={request} onChanged={() => refresh()} onClose={() => setManagedGroup('')}
      onDissolved={() => { setManagedGroup(''); if (showMembers.id === selectedRef.current) selectConversation(''); void refresh(); }} />}
    {groupEdit && <ContactGroupDialog edit={groupEdit} groups={snapshot?.contactGroups??[]} zh={zh}
      save={saveContactGroup} close={()=>setGroupEdit(undefined)}/>}
    {messageMenu && menuMessage && <LocalContextMenu position={messageMenu} anchor={messageMenu.anchor} label={zh?'消息操作':'Message actions'} onClose={()=>setMessageMenu(undefined)}>
      {!!menuText.trim() && <>
        <ContextMenuItem icon={<BotIcon name="copy"/>} label={messageMenu.excerpt ? (zh?'复制选中文字':'Copy selection') : (zh?'复制消息':'Copy message')}
          onAction={()=>copyText(menuMessage.id,menuText)}/>
        {!observing && conversation?.memberIds.includes('user') && !bindingRequired && companion?.enabled!==false &&
          <ContextMenuItem icon={<BotIcon name="quote"/>} label={zh?'引用到输入框':'Quote in draft'} onAction={()=>quoteText(menuMessage,menuText)}/>}
        {menuMessage.senderId!=='user' && !!api?.speech && !speechMuted && <ContextMenuItem icon={<BotIcon name="volume"/>}
          label={speech.active===menuMessage.id ? (zh?'停止朗读':'Stop reading') : (zh?'朗读':'Read aloud')} onAction={()=>speech.play(selected,menuMessage.id)}/>}
      </>}
      {!observing && menuQuestion && <ContextMenuItem icon={<BotIcon name="chat"/>} label={zh?'查看问题并回复':'Answer question'} onAction={()=>setSelectedQuestion(menuQuestion.id)}/>}
      {!observing && menuMessage.execution?.sessionId && <ContextMenuItem icon={<BotIcon name="workbench"/>}
        label={zh?'在 DSH 工作台查看会话':'View session in DSH workbench'} onAction={()=>showExecution(menuMessage.id)}/>}
    </LocalContextMenu>}
    {roomMenu && menuRoom && <LocalContextMenu position={roomMenu} anchor={roomMenu.anchor} label={menuRoom.title} onClose={()=>setRoomMenu(undefined)}>
      <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name={menuRoom.pinned?'pin-filled':'pin'}/>} disabled={pinning[menuRoom.id]}
          label={menuRoom.pinned ? (zh?'取消置顶':'Unpin chat') : (zh?'置顶聊天':'Pin chat')}
          onAction={()=>void pinConversation(menuRoom.id,!menuRoom.pinned)}/>
        <ContextMenuItem icon={<BotIcon name="search"/>} label={zh?'查找聊天记录':'Search chat history'}
          onAction={()=>{selectConversation(menuRoom.id);setPanel('history');}}/>
        {menuRoom.kind==='group' && <ContextMenuItem icon={<BotIcon name="users"/>} label={zh?'管理群聊':'Manage group'}
          onAction={()=>setManagedGroup(menuRoom.id)}/>}
        {menuRoom.kind==='group' && menuRoom.memberIds.includes('user') && <ContextMenuItem icon={<BotIcon name="memory"/>}
          label={zh?'群聊记忆':'Group memories'} onAction={()=>{selectConversation(menuRoom.id);setReviewTarget(undefined);setPanel('memory');}}/>}
        {menuRoom.kind==='peer' && <ContextMenuItem icon={<BotIcon name="users"/>} disabled={joiningPeer===menuRoom.id}
          label={zh?'创建群聊，一起参与':'Create a group to participate'} onAction={()=>{selectConversation(menuRoom.id);void joinPeer();}}/>}
      </ContextMenuSection>
      <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name={menuRoom.archived?'history':'folder'}/>}
          label={menuRoom.archived ? (zh?'移回聊天列表':'Restore to chats') : (zh?'移出聊天列表':'Archive chat')}
          onAction={()=>void archiveConversation(menuRoom.id,!menuRoom.archived)}/>
      </ContextMenuSection>
    </LocalContextMenu>}
    {contactMenu && sidebarView==='contacts' && menuContact && (contactMenu.moving
      ? <ContactMoveMenu menu={contactMenu} person={menuContact} groups={snapshot?.contactGroups??[]} zh={zh}
          move={groupId=>void saveContactGroup({type:'contacts.move',companionId:menuContact.id,groupId})}
          create={()=>setGroupEdit({action:'create',person:menuContact})} close={()=>setContactMenu(undefined)}/>
      : <LocalContextMenu position={contactMenu} anchor={contactMenu.anchor} label={menuContact.name}
          onClose={()=>setContactMenu(current=>current===contactMenu?undefined:current)}>
      <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name="chat"/>} label={zh?'打开聊天':'Open chat'} onAction={()=>void open(menuContact.id)}/>
        <ContextMenuItem icon={<BotIcon name="folder"/>} label={zh?'移动到分组':'Move to group'} shortcut="›"
          onAction={()=>setContactMenu({...contactMenu,moving:true})}/>
        {!!contactCount && <ContextMenuItem icon={<BotIcon name="bell"/>} label={zh?'查看通知':'View notifications'}
          shortcut={String(contactCount)} onAction={()=>setNotifications({companionId:menuContact.id})}/>}
      </ContextMenuSection>
      <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name="journal"/>} label={zh?'日常经历':'Experiences'} onAction={()=>void open(menuContact.id,'experiences')}/>
        <ContextMenuItem icon={<BotIcon name="memory"/>} label={zh?'记忆工作台':'Memory workspace'} onAction={()=>void open(menuContact.id,'journal')}/>
        <ContextMenuItem icon={<BotIcon name="sparkles"/>} label={zh?'人格成长':'Growth'} onAction={()=>startDialog('companion',menuContact,'growth')}/>
        <ContextMenuItem icon={<BotIcon name="users"/>} label={zh?'社会关系':'Relationships'} onAction={()=>startDialog('companion',menuContact,'relationships')}/>
        <ContextMenuItem icon={<BotIcon name="calendar"/>} label={zh?'伙伴日程':'Schedule'} onAction={()=>startDialog('companion',menuContact,'schedule')}/>
      </ContextMenuSection>
      <ContextMenuSection>
        <ContextMenuItem icon={<BotIcon name="card"/>} label={zh?'编辑资料':'Edit profile'} onAction={()=>startDialog('companion',menuContact,'basics')}/>
        <ContextMenuItem icon={<BotIcon name="list"/>} label={zh?'管理人格模板':'Manage persona templates'} onAction={()=>startDialog('companion',menuContact,'templates')}/>
        <ContextMenuItem icon={<BotIcon name="settings"/>} label={zh?'伙伴设置':'Companion settings'} onAction={()=>startDialog('companion',menuContact,'settings')}/>
      </ContextMenuSection>
      {!builtinBotCompanion(menuContact.id) && <ContextMenuSection>
        <ContextMenuItem danger label={zh?'删除伙伴':'Delete companion'} onAction={()=>setDeleteTarget(menuContact)} />
      </ContextMenuSection>}
    </LocalContextMenu>)}
    {api && deleteTarget && <BotDeleteCompanion api={api} companion={deleteTarget} zh={locale === 'zh-CN'} onClose={() => setDeleteTarget(undefined)} onDeleted={() => { setDeleteTarget(undefined); void refresh(); }} />}
    {api && owner && (desktopTarget || previewHost) && <BotPersonalComputer key={selected+':'+owner.id} window={desktopTarget}
      room={selected} reportOpened={setRunningApps} previewHost={previewHost} openPreview={()=>openComputer(owner)}
      api={api} browserApi={browserApi} actor={owner} people={snapshot?.companions ?? []} members={participants.filter(person=>!person.linked)} switchOwner={openComputer}
      active={musicEnabled && !callModal} locale={locale} chatApps={chatApps} dismiss={dismissComputer}
      chat={id=>{enterHost(owner);void open(id);}} openAssets={()=>{enterHost(owner);onOpenAssets?.();}} visit={destination=>{
        if (destination==='capture' || destination==='record') {
          onComputerCapture?.(destination==='capture'?'screenshot':'recording');
          return;
        }
        enterHost(owner);
        if (destination==='assets') onOpenAssets?.();
        if (destination==='plugins' || destination==='appearance') onComputerSettings?.(destination);
        if (destination === 'launcher') onOpenLauncher?.();
        if (destination === 'network') onOpenNetwork?.();
        if (destination === 'settings') {
          if (onComputerSettings) onComputerSettings('general'); else onOpenSettings();
        }
        if (destination === 'newCompanion') startDialog('companion');
        if (destination === 'newGroup') startDialog('group');
        if (destination === 'schedule') startDialog('companion',owner,'schedule');
        if (destination === 'world') startDialog('world');
        if (destination === 'companions') { setContactQuery(''); setSidebarView('contacts'); }
      }}/>}
    {dialog && <BotCompanionEditor key={editorEpoch} kind={dialog} companion={snapshot?.companions.find(person => person.id === editing?.id) ?? editing} companions={snapshot?.companions.filter(c=> !c.linked || c.linked.available && c.linked.agent!=='@device') ?? []} locale={locale} api={api} launcherApi={launcherApi} onOpenLauncher={onOpenLauncher} initialSection={editorSection} suspended={editorSuspended}
      onChooseCharacter={(person,section)=>startDialog('companion',person,section??'growth')} onChat={()=>{closeDialog();if(editing) void open(editing.id);}} onRuntimeChanged={() => { closeCall(); void refresh(); }} onMeet={!callTarget && !bindingRequired && editing && editing.enabled !== false && conversation?.kind === 'direct' && companion?.id === editing.id ? () => void reserveSession({ conversationId: selected, companionId: editing.id, editorEpoch }) : undefined} onPersonaChanged={() => { if (dialogEpoch.current === editorEpoch) void refresh(); }}
      onSave={draft => saveDialog(draft, editorEpoch)} onCancel={closeDialog} />}
    {activeCall && <BotCallWindow key={`call:${activeCall.target.conversationId}`}
      sessionId={activeCall.target.sessionId} resume={activeCall.target.resume} speechMuted={speechMuted} onSpeechMute={changeSpeechMute}
      desktopCompanion={activeCall.target.desktop}
      onDesktopError={message => { closeCall(false); setError(message); }}
      conversationId={activeCall.target.conversationId} companion={activeCall.companion} api={activeCall.api} mediaApi={mediaApi} browserApi={browserApi} locale={locale} onHangup={closeCall} onOpenUrl={openCallUrl}
      onOpenBrowserContext={onOpenBrowserContext ? openCallBrowserContext : undefined}
      pushToTalkTargetRef={callVoiceTarget} pushToTalkStatus={pushToTalkStatus} pushToTalkBusy={pushToTalkBusy}
      chatInteracting={isActive && desktopPet && !!conversation?.memberIds.includes(activeCall.companion.id) && (chatTyping || chatVoice || busy || !!speech.active)}
      draft={callDrafts[draftKey] ?? ''} setDraft={text => setCallDrafts(current => ({ ...current, [draftKey]: text }))} />}
    {bindingOpen && launcherApi && bindings.state && <BotDshBindingDialog key="shared-dsh" api={launcherApi} state={bindings.state} companions={participants} locale={locale} onState={bindings.accept} onClose={() => setDismissedBinding(bindingKey)} onOpenLauncher={onOpenLauncher} />}
    {browserPicker && <BotBrowserContextPicker context={browserPicker} companions={snapshot?.companions ?? []} locale={locale} onClose={() => setDismissedBrowserContext(browserPicker.referenceId)} onSelect={async companionId => {
      const result = await request({ type: 'conversation.open', companionId }); if (!result.ok || !result.conversationId) throw Error(result.error ?? t.error);
      const attached = await request({ type: 'app.browser', conversationId: result.conversationId, referenceId: browserPicker.referenceId });
      if (!attached.ok) throw Error(attached.error ?? t.error);
      setDismissedBrowserContext(browserPicker.referenceId); setPanel(null); setDialog(null); if (!desktopPet) closeCall(); setChatFilter('all'); setSidebarView('chats'); selectConversation(result.conversationId); await refresh(result.conversationId);
    }} />}
  </div></BotDiagnostics.Provider></BotCompanionSources.Provider>;
}
