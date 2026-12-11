import { useEffect, useState } from 'react';
import { searchBotStickers, type BotMediaRef, type BotStickerPack, type WorldlineBoxBotMediaApi } from '../../shared/companion-bot-media';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BotIcon } from './BotIcon';
import './bot-expression.css';

const emojiGroups = [
  { zh: '笑脸与心情', en: 'Faces & feelings', items: '😊 😄 🥰 😎 🤔 🥺 😭 😂 😁 😆 😅 🤣 🙂 🙃 😉 😌 😍 😘 😗 😋 😛 😜 🤪 🤨 🧐 🤓 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 😤 😠 😡 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤭 🫢 🫣 🤫 🫡 🤥 😶 😐 😑 🙄 😬 😮 😯 😲 🥱 😴 🤤 😵 🤐 🤢 🤮 🤧 😷 🤒 🤕' },
  { zh: '手势与喜爱', en: 'Gestures & love', items: '👍 👎 👏 🙌 🤝 👋 🤚 ✋ 👌 ✌️ 🤞 🤟 🤘 👈 👉 👆 👇 ☝️ 💪 🫶 🙏 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💕 💞 💓 💗 💖 💘 💝 ✨ 🎉 🎊 💯 🔥 ⭐' },
  { zh: '生活与自然', en: 'Life & nature', items: '🐳 🐟 🐱 🐶 🐻 🐼 🐰 🦊 🐸 🐧 🐤 🦋 🍚 ☕ 🍵 🥤 🍟 🍔 🍕 🍜 🍰 🍪 🍫 🍓 🍒 🍉 🍎 🌙 ☀️ 🌈 🌊 🌻 🌸 🍀 🌿 🌲 🎵 🎮 📚 💻 🎨 🎁' },
] as const;
const recentKey = 'worldlinebox.expression-recents.v1';
function readRecentEmoji(): string[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(recentKey) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length <= 12).slice(0, 20) : []; } catch { return []; }
}

export function BotStickerPicker({ botApi, api, conversationId, locale, onSelect, initialTab = 'common', onEmoji, onClose, onTabChange, members = [], sendDisabled = false }: {
  botApi?:WorldlineBoxBotApi; api?: WorldlineBoxBotMediaApi; conversationId: string; locale: 'zh-CN' | 'en'; onSelect(media: BotMediaRef): void;
  initialTab?: 'common' | 'personal'; onEmoji?(emoji: string): void; onClose?(): void; members?:readonly {id:string;name:string}[];
  onTabChange?(tab: 'common' | 'personal'): void; sendDisabled?: boolean;
}) {
  const zh = locale === 'zh-CN';
  const [tab,setTab] = useState(initialTab), [owner,setOwner] = useState(members[0]?.id ?? '');
  const [choice,setChoice] = useState(''), [query,setQuery] = useState('');
  const [catalog,setCatalog] = useState<{key:string;packs:BotStickerPack[];error?:string}>(), [page,setPage] = useState<{key:string;items:BotMediaRef[];error?:string}>();
  const [mutating,setMutating] = useState(false), [actionError,setActionError] = useState('');
  const [searchOpen,setSearchOpen] = useState(false), [recent,setRecent] = useState(readRecentEmoji);
  const [reload,setReload] = useState(0);
  const companionId = tab === 'personal' && owner || undefined;
  useEffect(()=>botApi?.onEvent?.(event=>{
    if (tab==='personal' && event.type==='stickers-changed' &&
      (companionId ? event.companionId===companionId : event.conversationId===conversationId)) setReload(value=>value+1);
  }),[botApi,tab,companionId,conversationId]);
  const scope=JSON.stringify([conversationId,companionId,tab,reload]);
  const packs = catalog?.key===scope ? catalog.packs : [];
  const selected = choice==='emoji' && tab==='common' ? choice : packs.find(pack=>pack.id===choice)?.id ?? packs[0]?.id ?? (!api || catalog?.key===scope && tab==='common'?'emoji':'');
  const pageKey=JSON.stringify([scope,selected]);
  const stickers=page?.key===pageKey ? page.items : [];
  const error=actionError || (catalog?.key===scope && catalog.error) || (page?.key===pageKey && page.error);
  const busy=mutating || !!api && (catalog?.key!==scope || !!selected && selected!=='emoji' && page?.key!==pageKey);
  const changeTab = (next:typeof tab) => { setTab(next); onTabChange?.(next); setQuery(''); setActionError(''); setSearchOpen(false); };
  useEffect(() => {
    if (!api) return;
    let live=true;
    void api.request({type:'packs.list',conversationId,companionId}).then(result=>{
      if (!result.ok) throw Error(result.error);
      if(live)setCatalog({key:scope,packs:(result.packs??[]).filter(pack=>pack.builtin === (tab==='common'))});
    }).catch(reason=>{if(live)setCatalog({key:scope,packs:[],error:String(reason)});});
    return ()=>{live=false;};
  },[api,conversationId,companionId,scope,tab]);
  useEffect(() => {
    if (!api || !selected || selected==='emoji') return;
    let live=true;
    void api.request({type:'stickers.list',conversationId,companionId,packId:selected}).then(result=>{
      if (!result.ok) throw Error(result.error);
      if(live)setPage({key:pageKey,items:result.media??[]});
    }).catch(reason=>{if(live)setPage({key:pageKey,items:[],error:String(reason)});});
    return ()=>{live=false;};
  },[api,conversationId,companionId,selected,pageKey]);
  const importPack = async () => {
    if (!api) return;
    setMutating(true);
    try {
      const result=await api.request({type:'pack.pick',conversationId,companionId});
      if (!result.ok) throw Error(result.error);
      if (result.pack) {setChoice(result.pack.id);setReload(value=>value+1);}
    } catch(reason) {setActionError(String(reason));} finally {setMutating(false);}
  };
  const chooseSticker = async (media:BotMediaRef) => {
    if (!companionId || !api) {onSelect(media);return;}
    setMutating(true);
    try {
      const result=await api.request({type:'sticker.use',conversationId,companionId,stickerId:media.id});
      if (!result.ok || !result.media?.[0]) throw Error(result.error);
      onSelect(result.media[0]);
    } catch(reason) {setActionError(String(reason));} finally {setMutating(false);}
  };
  const visible = searchBotStickers(stickers,query);
  const selectEmoji = (emoji: string) => {
    const next = [emoji, ...recent.filter(item => item !== emoji)].slice(0, 20); setRecent(next);
    try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* Emoji insertion remains available without browser storage. */ }
    onEmoji?.(emoji);
  };
  return <section className="bot-sticker-picker bot-expression-picker" aria-label={zh ? '表情面板' : 'Expressions'}>
    <header><div className="bot-expression-tabs" role="tablist" aria-label={zh ? '表情类型' : 'Expression type'}>
      <button role="tab" type="button" aria-label={zh ? '通用' : 'General'} aria-selected={tab === 'common'} onClick={() => changeTab('common')}>{zh ? '通用' : 'General'}</button>
      {api && <button role="tab" type="button" aria-label={zh ? '个性' : 'Personal'} aria-selected={tab === 'personal'} onClick={() => changeTab('personal')}>{zh ? '个性' : 'Personal'}</button>}
    </div>{onClose && <button type="button" aria-label={zh ? '关闭表情面板' : 'Close expressions'} onClick={onClose}>×</button>}</header>
    {tab==='personal' && members.length>0 && <select aria-label={zh?'表情归属':'Sticker owner'} value={owner} onChange={e=>setOwner(e.target.value)}>{members.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}<option value="">{zh?'本聊天导入':'Chat imports'}</option></select>}
    {selected && selected!=='emoji' && <div className="bot-expression-context">{packs.find(pack => pack.id === selected)?.name ?? (zh ? '选择表情包' : 'Choose a pack')}<span>{visible.length}{zh ? ' 个表情' : ' stickers'}</span></div>}
    {selected !== 'emoji' && searchOpen && <label className="bot-expression-search"><BotIcon name="search" /><input autoFocus aria-label={zh ? '搜索表情' : 'Search stickers'} placeholder={zh ? '搜索表情' : 'Search stickers'} value={query} onChange={event => setQuery(event.target.value)} /><button type="button" aria-label={zh ? '收起搜索' : 'Hide search'} onClick={() => { setSearchOpen(false); setQuery(''); }}>×</button></label>}
    {!error && selected === 'emoji' ? <div className="bot-expression-scroll" role="group" aria-label={zh ? '常用表情' : 'Common emoji'}>
      {[...(recent.length ? [{ zh: '最近使用', en: 'Recently used', items: recent.join(' ') }] : []), ...emojiGroups].map(group => <section key={group.en}><h4>{zh ? group.zh : group.en}</h4><div className="bot-expression-emoji-grid">{group.items.split(' ').map(emoji => <button key={emoji} type="button" title={emoji} aria-label={emoji} onMouseDown={event => event.preventDefault()} onClick={() => selectEmoji(emoji)}>{emoji}</button>)}</div></section>)}
    </div> : busy ? <p role="status">{zh ? '正在加载…' : 'Loading…'}</p> : error ? <div className="bot-expression-error" role="alert"><p>{error}</p><button type="button" onClick={() => {setActionError('');setReload(value=>value+1);}}>{zh ? '重试' : 'Retry'}</button></div> : <div className="bot-sticker-grid">
      {visible.map(item => <StickerButton key={item.id} media={item} onSelect={media=>void chooseSticker(media)} disabled={sendDisabled || busy} />)}{!visible.length && <p>{!packs.length && tab === 'personal' ? zh ? '还没有个性表情，可以导入表情包。' : 'No personal stickers yet. Import a pack.' : zh ? '没有匹配的表情' : 'No matching stickers'}</p>}
    </div>}
    <footer>{api && selected && selected!=='emoji' && <button type="button" aria-label={zh ? '搜索表情包' : 'Search sticker pack'} title={zh ? '搜索表情包' : 'Search sticker pack'} aria-pressed={searchOpen} onClick={() => { setSearchOpen(value => !value); setQuery(''); }}><BotIcon name="search" /></button>}
      <nav aria-label={zh ? '表情包分类' : 'Sticker packs'}>{tab==='common' && <button type="button" aria-label={zh?'常用表情':'Common emoji'} aria-pressed={selected==='emoji'} onClick={()=>setChoice('emoji')}><BotIcon name="smile"/></button>}{packs.map(pack => <button key={pack.id} type="button" aria-label={pack.name} title={`${pack.name} · ${pack.count}`} aria-pressed={selected === pack.id} onClick={() => setChoice(pack.id)}>{pack.cover ? <img src={pack.cover.previewUrl ?? pack.cover.url} alt="" /> : <BotIcon name="sticker" />}<span className="bot-sr-only">{pack.name}</span></button>)}</nav>
      {api && tab==='personal' && <button className="bot-expression-import" type="button" disabled={busy} aria-label={zh ? '导入表情包' : 'Import pack'} title={zh ? '导入表情包' : 'Import pack'} onClick={() => void importPack()}><BotIcon name="plus" /></button>}
    </footer>
  </section>;
}
function StickerButton({ media, onSelect, disabled }: { media: BotMediaRef; onSelect(media: BotMediaRef): void; disabled?: boolean }) {
  const [playing, setPlaying] = useState(false);
  return <button type="button" disabled={disabled} title={[media.id.startsWith('sticker_') ? media.name : media.originalName ?? media.name, media.description].filter(Boolean).join('\n')} aria-label={media.name} onPointerEnter={() => setPlaying(true)} onPointerLeave={() => setPlaying(false)} onFocus={() => setPlaying(true)} onBlur={() => setPlaying(false)} onClick={() => onSelect(media)}>
    <img src={playing ? media.url : media.previewUrl ?? media.url} alt={media.name} loading="lazy" draggable={false} /><span className="bot-sticker-caption">{media.id.startsWith('sticker_') ? media.name : media.originalName?.replace(/\.[^.]+$/, '') ?? media.name}</span>
  </button>;
}
