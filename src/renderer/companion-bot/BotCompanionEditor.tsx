import { centeredPortrait, type PortraitDraft } from '../../shared/companion-portrait';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BotCompanion, BotParticipationMode, BotResponse, WorldlineBoxBotApi } from '../../shared/companion-bot';
import { BOT_GROUP_MEMBER_LIMIT, BOT_WORKER_CONCURRENCY_DEFAULT, BOT_WORKER_CONCURRENCY_MIN, BOT_WORKER_CONCURRENCY_MAX } from '../../shared/companion-bot';
import type { WorldlineBoxDshLauncherApi } from '../../shared/dsh-launcher';
import { builtinBotCompanion, DEFAULT_BOT_COMPANION_ID } from '../../shared/builtin-bot-companions';
import { BotPersonLabel, BotSourceTag, companionName } from './BotCompanionSource';
import { BotAvatar, botAssetUrl } from './BotAvatar';
import { BotTextField } from './BotTextField';
import { BotCharacterPicker } from './BotCharacterPicker';
import { BotGrowthJournal } from './BotGrowthJournal';
import { BotRelationshipsPanel } from './BotRelationshipsPanel';
import { BotPersonaTemplates } from './BotPersonaTemplates';
import { BotCompanionAppearance } from './BotCompanionAppearance';
import { BotCompanionPerformance } from './BotCompanionPerformance';
import { BotIcon } from './BotIcon';
import { BotCompanionDataClear } from './BotCompanionDataClear';
import { portraitFromFile } from './portrait-file';
import { BotDeleteCompanion } from './BotDeleteCompanion';
import { BotPortraitDialog, PortraitActions } from './BotCustomProfile';
import { BotCompanionFigures } from './BotCompanionFigures';
import { BotCompanionSchedules } from './BotCompanionSchedules';
import './bot-editor.css';
import './bot-growth.css';
import './bot-character-sheet.css';

const words = {
  'zh-CN': { edit: '角色卡', add: '新伙伴', group: '新群聊', world: '世界频道', name: '名字', persona: '人格与相处方式', title: '聊天名称', members: '参与伙伴',
    mode: '群聊回应', automatic: '智能参与', all: '全体讨论', mentions: '仅点名回应', hint: '@姓名 点名，@所有人 邀请全体', reference: '形象设定',
    identity: '两种形象，同一位大肥鱼。聊天与记忆始终相连。', templates: '人格模板', basics: '基本资料', close: '关闭', templateHint: '为同一位伙伴保留不同的相处方式，聊天与记忆始终相连。', cancel: '取消', save: '保存', create: '创建', error: '操作失败，请稍后重试。' },
  en: { edit: 'Character card', add: 'New companion', group: 'New group', world: 'World channel', name: 'Name', persona: 'Personality and relationship', title: 'Chat name', members: 'Participants',
    mode: 'Group replies', automatic: 'Smart participation', all: 'Everyone', mentions: 'Mentions only', hint: '@Name to address someone · @all for everyone', reference: 'Character reference',
    identity: 'Two appearances, one companion. Your conversation and memories stay together.', templates: 'Persona templates', basics: 'Profile', close: 'Close', templateHint: 'Different ways to be together, with the same conversation and memories.', cancel: 'Cancel', save: 'Save', create: 'Create', error: 'The operation failed. Try again.' },
};
export type BotCompanionSettingsSection = 'growth' | 'relationships' | 'templates' | 'basics' | 'appearance' | 'performance' | 'execution' | 'schedule' | 'settings';
import type { ApprovalMode } from '../../shared/dsh-approval';
import { ApprovalChoices, ApprovalSettings } from './BotAccessSettings';
export interface BotCompanionEditorDraft { approvalMode?:ApprovalMode; workspacePath?:string; workspaceParent?:string; name: string; persona?: string; portrait?: PortraitDraft; members: string[]; groupMode: BotParticipationMode; workerConcurrency?: number }

/** Drafts belong to this keyed editor, never to the live 400-message workspace. */
export function BotCompanionEditor({ kind, companion, companions, locale, api, initialSection = 'templates', suspended = false, onMeet, onChooseCharacter, onChat, onPersonaChanged, onSave, onCancel }: {
  kind: 'companion' | 'group' | 'world'; companion?: BotCompanion; companions: readonly BotCompanion[]; locale: keyof typeof words;
  api?: WorldlineBoxBotApi; onChooseCharacter?(person:BotCompanion, section?:'relationships'):void; onChat?():void; onPersonaChanged?(): void; onSave(draft: BotCompanionEditorDraft): Promise<BotResponse>; onCancel(): void;
  launcherApi?: WorldlineBoxDshLauncherApi; initialSection?: BotCompanionSettingsSection; suspended?: boolean; onMeet?(): void; onRuntimeChanged?(): void; onOpenLauncher?(): void;
}) {
  const t = words[locale], [name, setName] = useState(companion?.name ?? ''), [persona, setPersona] = useState(companion?.persona ?? '');
  const [members, setMembers] = useState<string[]>([]), [groupMode, setGroupMode] = useState<BotParticipationMode>('automatic');
  const [saving, setSaving] = useState(false), [error, setError] = useState(''), pending = useRef(false), composing = useRef(false);
  const [deleting, setDeleting] = useState(false), [portrait, setPortrait] = useState<PortraitDraft>(), [loadingAvatar, setLoadingAvatar] = useState(false);
  const [saved, setSaved] = useState(false);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<{ error?: string; saved?: boolean }>({});
  const initialTab = initialSection === 'execution' ? 'settings' : initialSection;
  const [tab,setTab] = useState<'character'|'schedule'|'settings'>(initialTab === 'schedule' || initialTab === 'settings' ? initialTab : 'character');
  const [templateDirty, setTemplateDirty] = useState(false);
  const [figureDirty, setFigureDirty] = useState(false);
  const [scheduleDraft, setScheduleDraft] = useState(false);
  const [profilePane,setProfilePane]=useState<'growth'|'relationships'|'templates'|'basics'|'appearance'>(initialSection==='performance'?'appearance'
    : initialSection==='growth'||initialSection==='relationships'||initialSection==='appearance'||initialSection==='basics'?initialSection:'templates');
  const [workspaceParent,setWorkspaceParent]=useState('');
  const [approvalMode,setApprovalMode]=useState<ApprovalMode>('ask'), [exact,setExact]=useState(false);
  async function selectFolder(){
    try {
      const result=await api?.request({type:'companion.workspace.pick',exact});
      if(result && !result.ok) throw Error(result.error);
      if(result?.workspace) setWorkspaceParent(result.workspace.path);
    } catch(reason){setError(String(reason));}
  }
  const manageTemplates=()=>{setProfilePane('templates');setTab('character');};
  const initialConcurrency = companion?.workerConcurrency ?? BOT_WORKER_CONCURRENCY_DEFAULT;
  const [workerConcurrency, setWorkerConcurrency] = useState(String(initialConcurrency));
  const editConcurrency = (value: string) => { setWorkerConcurrency(value); setSettingsNotice({}); };
  const concurrency = Number(workerConcurrency), validConcurrency = workerConcurrency.trim() !== '' && Number.isInteger(concurrency) && concurrency >= BOT_WORKER_CONCURRENCY_MIN && concurrency <= BOT_WORKER_CONCURRENCY_MAX;
  const managesPersonas = kind === 'companion' && !!companion && !!api;
  const title = kind === 'companion' ? companion ? t.edit : t.add : kind === 'world' ? t.world : t.group;
  const builtin = companion && builtinBotCompanion(companion.id);
  const summary = builtin?.summary ?? companion?.profile?.summary;
  const references = builtin?.referenceImages ?? (builtin?.referenceImage ? [{ label: t.reference, url: builtin.referenceImage }] : []);
  const zh = locale === 'zh-CN';
  const nameChanged = name !== (companion?.name ?? '');
  const unsaved = { character: templateDirty || nameChanged || figureDirty, schedule: scheduleDraft, settings: concurrency !== initialConcurrency };
  const submit = async (event: FormEvent, settingsOnly = false) => {
    event.preventDefault();
    if (pending.current || loadingAvatar || composing.current || (!settingsOnly && !name.trim())
      || ((settingsOnly || !managesPersonas) && kind === 'companion' && !validConcurrency) || (kind !== 'companion' && !members.length)) return;
    pending.current = true; setSaving(true);
    try {
      if (settingsOnly && companion) {
        setSettingsNotice({});
        const result = await onSave({ name:companion.name, workerConcurrency:concurrency, members, groupMode });
        setSettingsNotice(result.ok ? { saved:true } : { error:result.error || t.error });
        return;
      }
      setError(''); setSaved(false);
      const result = await onSave({ name:name.trim(), ...(approvalMode!=='ask' && {approvalMode}), ...(workspaceParent.trim() && (exact?{workspacePath:workspaceParent.trim()}:{workspaceParent:workspaceParent.trim()})), ...(portrait ? { portrait } : {}), ...(managesPersonas ? {} : { persona }), members, groupMode, ...(!managesPersonas && kind === 'companion' && concurrency !== initialConcurrency ? { workerConcurrency: concurrency } : {}) });
      if (!result.ok) setError(result.error || t.error);
      else {
        setName(name.trim()); setSaved(true);
      }
    }
    catch { if (settingsOnly) setSettingsNotice({ error:t.error }); else setError(t.error); }
    finally { pending.current = false; setSaving(false); }
  };
  const portraitLabel = companion?.linked ? (zh ? '查看头像' : 'View portrait') : (zh ? '查看和调整头像' : 'View and adjust portrait');
  if (managesPersonas) return <div className="bot-modal-backdrop" hidden={suspended}><div className="bot-modal bot-companion-editor has-personas" role="dialog" aria-modal="true" aria-label={`${title} · ${companion.name}`}>
    <header className="bot-editor-header">
      {tab === 'character' && onChooseCharacter && companions.length > 1
        ? <BotCharacterPicker companion={companion} companions={companions} zh={zh} dirty={unsaved.character || unsaved.schedule || unsaved.settings}
            onChoose={profilePane === 'relationships' ? person => onChooseCharacter(person, 'relationships') : onChooseCharacter} />
        : <><BotAvatar companion={companion} /><div><h2>{title} · {companionName(companion)} <BotSourceTag person={companion} /></h2></div></>}
      <button type="button" className="bot-editor-close" onClick={onCancel} aria-label={t.close}><BotIcon name="close" /></button>
    </header>
    <nav className="bot-editor-tabs" aria-label={title}>
      {([
        ['character', zh ? '角色' : 'Character', 'profile'],
        ['schedule', zh ? '日程' : 'Schedule', 'calendar'],
        ['settings', zh ? '设置' : 'Settings', 'settings'],
      ] as const).map(([section, label, icon]) => (
        <button type="button" key={section} className={tab === section ? 'is-active' : ''} aria-label={label}
          aria-pressed={tab === section} onClick={() => setTab(section)}
          title={unsaved[section] ? (zh ? '有未保存的修改' : 'Unsaved changes') : undefined}>
          <BotIcon name={icon} />{label}
          {unsaved[section] && <i className="bot-unsaved-dot" aria-hidden="true" />}
        </button>
      ))}
    </nav>
    {portraitOpen && !suspended && <BotPortraitDialog api={api} companion={companion} zh={zh} changed={onPersonaChanged} close={() => setPortraitOpen(false)} />}
    {deleting && <BotDeleteCompanion api={api} companion={companion} zh={locale === 'zh-CN'} onClose={() => setDeleting(false)} onDeleted={onCancel} />}
    <div className="bot-editor-tabpanel bot-editor-profile" hidden={tab !== 'character'}>
      <aside className="bot-profile-rail">
        <div className="gj-identity">
          <button type="button" className="bot-portrait-trigger" aria-label={portraitLabel} title={portraitLabel} onClick={() => setPortraitOpen(true)}>
            <BotAvatar companion={companion} large />
            {!companion.linked && <span><BotIcon name="edit" /></span>}
          </button>
          <h3 title={companionName(companion)}>{companionName(companion)}</h3>
          {summary && <p title={summary}>{summary}</p>}
        </div>
        <nav className="bot-profile-nav" aria-label={zh ? '资料管理' : 'Profile settings'}>
          {([
            ['basics', t.basics, 'journal'],
            ['growth', zh ? '人格成长' : 'Growth', 'sparkles'],
            ['relationships', zh ? '社会关系' : 'Relationships', 'users'],
            ['appearance', zh ? '形象与表演' : 'Appearance and performance', 'image'],
            ['templates', t.templates, 'copy'],
          ] as const).map(([section, label, icon]) => (
            <button type="button" key={section} aria-pressed={profilePane === section} onClick={() => setProfilePane(section)}>
              <BotIcon name={icon} />{label}
              {((section === 'basics' && (nameChanged || figureDirty)) || (section === 'templates' && templateDirty)) &&
                <i className="bot-unsaved-dot" aria-hidden="true" title={zh ? '有未保存的修改' : 'Unsaved changes'} />}
            </button>
          ))}
        </nav>
      </aside>
      <section className="bot-editor-personas" hidden={profilePane!=='templates'}><BotPersonaTemplates api={api} companionId={companion.id} locale={locale} onChanged={onPersonaChanged} onDraftChange={setTemplateDirty} /></section>
      <form className="bot-editor-basics bot-character-sheet" hidden={profilePane!=='basics'} onSubmit={event => void submit(event)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}>
        <section className="bot-sheet-page">
          <header className="bot-sheet-heading"><h3>{zh ? '角色档案' : 'Character profile'}</h3>
            {nameChanged && <button type="submit" className="bot-editor-primary" disabled={saving || !name.trim()}><BotIcon name="check" />{saving ? zh ? '正在保存…' : 'Saving…' : zh ? '保存资料' : 'Save profile'}</button>}
            {saved && !nameChanged && <small role="status"><BotIcon name="check" />{zh ? '资料已保存' : 'Profile saved'}</small>}
          </header>
          <div className="bot-sheet-fields">
            <div className="bot-sheet-cover">
              <button type="button" className="bot-portrait-trigger" onClick={() => setPortraitOpen(true)}>
                <BotAvatar companion={companion} large />{portraitLabel}
              </button>
            </div>
            <label>{t.name}<input name="name" value={companion.linked ? companionName(companion) : name} readOnly={!!companion.linked} maxLength={80} onChange={event => { setName(event.target.value); setSaved(false); }} disabled={saving} required /></label>
            <div className="bot-sheet-persona">
              <div><h4>{zh ? '当前模板的初始设定' : 'Starting persona'}</h4>
                <button type="button" onClick={manageTemplates}>{zh ? '打开人格模板' : 'Open persona templates'}<BotIcon name="edit" /></button>
              </div>
              <p>{companion.persona}</p>
              <div><button type="button" onClick={() => setProfilePane('growth')}>{zh ? '查看成长后的变化' : 'View changes over time'}<BotIcon name="arrow" /></button></div>
            </div>
          </div>
          {error && <p className="bot-error" role="alert">{error}</p>}
          {!!references.length && <div className="bot-sheet-references"><h4>{t.reference}</h4>
            {references.map(reference => <details key={reference.url}><summary><img src={botAssetUrl(reference.url)} alt="" loading="lazy" /><span>{reference.label}</span><BotIcon name="image" /></summary>
              <img alt={`${companion.name} · ${reference.label}`} src={botAssetUrl(reference.url)} loading="lazy" /></details>)}</div>}
        </section>
        {!builtin && (figureDirty || (tab === 'character' && profilePane === 'basics' && !suspended)) &&
          <BotCompanionFigures key={companion.id} api={api} companion={companion} zh={zh}
            onDraftChange={setFigureDirty} onSaved={onPersonaChanged} />}
      </form>
    {tab === 'character' && profilePane === 'growth' && <BotGrowthJournal api={api} companion={companion} locale={locale} onManage={manageTemplates} onChat={onChat ?? onCancel} />}
    {tab === 'character' && profilePane === 'relationships' && !suspended &&
      <BotRelationshipsPanel key={companion.id} api={api} companion={companion} companions={companions} locale={locale} />}
    {tab === 'character' && profilePane === 'appearance' && <div className="bot-editor-tabpanel bot-editor-meeting">
      <BotCompanionPerformance api={api} companionId={companion.id} locale={locale}>
        <BotCompanionAppearance api={api} companion={companion} locale={locale} active={!suspended} onMeet={onMeet} />
      </BotCompanionPerformance>
    </div>}
    </div>
    {tab === 'settings' && <div className="bot-editor-tabpanel bot-editor-profile-settings">
      <div className="bot-preferences">
        <h3>{zh ? '伙伴设置' : 'Companion settings'}</h3>
        <section className="bot-preferences-paper">
          <ApprovalSettings api={api} id={companion.id} zh={zh} />
          <WorkspaceSettings api={api} companion={companion} zh={zh} />
          <form className="bot-concurrency-form" onSubmit={event => void submit(event, true)}>
            <div className="bot-preference-row">
              <div>
                <h4><label htmlFor="bot-concurrency-limit">{zh ? '同时执行的任务数' : 'Concurrent tasks'}</label></h4>
                <p id="bot-concurrency-hint">{zh
                  ? `默认 ${BOT_WORKER_CONCURRENCY_DEFAULT} 项，可设 ${BOT_WORKER_CONCURRENCY_MIN}–${BOT_WORKER_CONCURRENCY_MAX} 项。保存后对新任务生效。本机私聊的不同话题独立运行，不占用此额度。`
                  : `Choose ${BOT_WORKER_CONCURRENCY_MIN}–${BOT_WORKER_CONCURRENCY_MAX} tasks. The default is ${BOT_WORKER_CONCURRENCY_DEFAULT}. Changes apply to new tasks. Local private chat topics run independently of this limit.`}</p>
              </div>
              <div className="bot-concurrency-controls">
                <div className="bot-concurrency-stepper">
                  <button type="button" aria-label={zh ? '减少任务数' : 'Decrease task limit'} disabled={saving || !validConcurrency || concurrency <= BOT_WORKER_CONCURRENCY_MIN} onClick={() => editConcurrency(String(concurrency - 1))}><BotIcon name="minus" /></button>
                  <input id="bot-concurrency-limit" name="workerConcurrency" type="number" min={BOT_WORKER_CONCURRENCY_MIN} max={BOT_WORKER_CONCURRENCY_MAX} step="1"
                    value={workerConcurrency} disabled={saving} aria-invalid={!validConcurrency} aria-describedby="bot-concurrency-hint" onChange={event => editConcurrency(event.target.value)} />
                  <button type="button" aria-label={zh ? '增加任务数' : 'Increase task limit'} disabled={saving || !validConcurrency || concurrency >= BOT_WORKER_CONCURRENCY_MAX} onClick={() => editConcurrency(String(concurrency + 1))}><BotIcon name="plus" /></button>
                </div>
                {concurrency !== initialConcurrency && <button className="bot-preference-action" type="submit" disabled={saving || !validConcurrency}>{zh ? '保存并发设置' : 'Save concurrency'}</button>}
              </div>
            </div>
            {!validConcurrency && <p className="bot-error" role="alert">{zh ? '请输入有效范围内的整数。' : 'Enter an integer within the allowed range.'}</p>}
            {settingsNotice.error && <p className="bot-error" role="alert">{settingsNotice.error}</p>}
            {settingsNotice.saved && <small role="status"><BotIcon name="check" />{zh ? '并发设置已保存' : 'Concurrency saved'}</small>}
          </form>
        </section>
        <section className="bot-preferences-paper bot-preferences-data">
          <h3><BotIcon name="database" />{zh ? '数据管理' : 'Data management'}</h3>
          <BotCompanionDataClear api={api} companionId={companion.id} name={companion.name} locale={locale} onChanged={onPersonaChanged} />
          {!builtin && <div className="bot-preference-row bot-preference-delete">
            <div><h4>{zh ? '伙伴档案' : 'Companion profile'}</h4><p>{zh ? `永久删除「${companion.name}」及其关联数据。` : `Permanently delete ${companion.name} and their associated data.`}</p></div>
            <button type="button" className="bot-data-clear-danger" onClick={() => setDeleting(true)}>{zh ? '删除伙伴' : 'Delete companion'}</button>
          </div>}
        </section>
      </div>
    </div>}
    {(tab === 'schedule' || scheduleDraft) && <div className="bot-editor-tabpanel" hidden={tab !== 'schedule'}>
      <BotCompanionSchedules api={api} companionId={companion.id} locale={locale} active={tab === 'schedule'} onDraftChange={setScheduleDraft} />
    </div>}
  </div></div>;
  return <div className="bot-modal-backdrop" hidden={suspended}><form className="bot-modal bot-companion-editor" onSubmit={event => void submit(event)} role="dialog" aria-modal="true" aria-label={title}
    onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}>
    <h2>{title}</h2>
    {companion && builtin && <div className="bot-profile-preview"><BotAvatar companion={companion} large /><div><strong>{companion.name}</strong><p>{builtin.summary}</p>{companion.id === DEFAULT_BOT_COMPANION_ID && <small>{t.identity}</small>}</div></div>}
    {kind === 'companion' && !companion && <div className="bot-new-portrait">
      <img alt={zh ? '伙伴头像' : 'Companion portrait'} src={portrait?.source ?? botAssetUrl('companion-bot/builtins/huan-white/portrait.png')} />
      <PortraitActions zh={zh} busy={loadingAvatar || saving} hasAvatar={!!portrait} onRemove={() => setPortrait(undefined)} onPick={file => {
        setLoadingAvatar(true); setError('');
        void portraitFromFile(file, zh).then(source => setPortrait({source,crop:centeredPortrait})).catch(reason => setError(reason instanceof Error ? reason.message : t.error)).finally(() => setLoadingAvatar(false));
      }} />
    </div>}
    <label>{kind === 'companion' ? t.name : t.title}<input autoFocus name="name" value={name} maxLength={80} onChange={event => setName(event.target.value)} disabled={saving} required /></label>
    {kind === 'companion' ? <BotTextField label={t.persona} name="persona" value={persona} onChange={event => setPersona(event.target.value)} maxLength={24000} minRows={10} showCount disabled={saving}
      hint={zh ? '几句话就够了。写下伙伴看重什么、怎样说话、遇到分歧会怎么做。相处中的点滴留给记忆。' : 'A few lines are enough. Describe values, voice and how they handle disagreement. Shared experiences belong in memory.'}
      placeholder={zh ? '我重视诚实，也怕伤人。遇到分歧会先听完，再轻声说出我的看法。' : 'I value honesty and kindness. When I disagree, I listen first and then speak softly but clearly.'} />
      : <fieldset disabled={saving}><legend>{t.members}</legend>{companions.map(item => <label key={item.id}><input type="checkbox" checked={members.includes(item.id)}
          disabled={!members.includes(item.id) && members.length >= (kind==='group' ? BOT_GROUP_MEMBER_LIMIT : 16)}
          onChange={event => setMembers(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))} /><BotPersonLabel person={item} /></label>)}</fieldset>}
    {kind === 'companion' && !companion && <label>{locale === 'zh-CN' ? '同时执行的任务数' : 'Concurrent tasks'}<input type="number" name="workerConcurrency" min={BOT_WORKER_CONCURRENCY_MIN} max={BOT_WORKER_CONCURRENCY_MAX} required disabled={saving} value={workerConcurrency} onChange={e => setWorkerConcurrency(e.target.value)} /></label>}
    {kind==='companion' && !companion && <>
      <div className="bot-new-location">
        <label>{exact ? zh?'项目目录':'Project folder' : zh?'工作区上级目录（可选）':'Workspace parent folder (optional)'}
          <input value={workspaceParent} disabled={saving} onChange={e=>setWorkspaceParent(e.target.value)} placeholder={zh?'使用默认位置':'Use default location'} /></label>
        <select aria-label={zh?'工作区类型':'Workspace type'} value={exact?'project':'child'} disabled={saving} onChange={e=>setExact(e.target.value==='project')}>
          <option value="child">{zh?'新建独立子目录':'Create a separate subfolder'}</option>
          <option value="project">{zh?'直接读写项目目录':'Use project folder directly'}</option>
        </select>
        {api && <button type="button" disabled={saving} onClick={()=>void selectFolder()}>{zh?'选择文件夹':'Browse'}</button>}
      </div>
      <ApprovalChoices value={approvalMode} disabled={saving} zh={zh} onChange={setApprovalMode}/>
    </>}
    {kind === 'group' && <label>{t.mode}<select value={groupMode} disabled={saving} onChange={event => setGroupMode(event.target.value as BotParticipationMode)}>
      <option value="automatic">{t.automatic}</option><option value="all">{t.all}</option><option value="mentions">{t.mentions}</option>
    </select><small>{t.hint}</small></label>}
    {!!references.length && <details className="bot-character-reference"><summary>{t.reference}</summary>{references.map(reference => <figure key={reference.url}><figcaption>{reference.label}</figcaption><img alt={`${companion?.name} · ${reference.label}`} src={botAssetUrl(reference.url)} /></figure>)}</details>}
    {error && <p className="bot-error" role="alert">{error}</p>}
    <footer><button type="button" onClick={onCancel}>{t.cancel}</button><button type="submit" className="bot-editor-primary" disabled={saving || loadingAvatar || !name.trim() || (kind === 'companion' && !validConcurrency) || (kind !== 'companion' && !members.length)}>{companion ? t.save : t.create}</button></footer>
  </form></div>;
}


function WorkspaceSettings({api,companion,zh}:{api:WorldlineBoxBotApi;companion:BotCompanion;zh:boolean}) {
  const id = companion.id;
  const [value,setValue]=useState<BotResponse['workspace']>(), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  useEffect(()=>{
    let live=true;
    const read=()=> {void api.request({type:'companion.workspace',companionId:id}).then(result=>{
      if(live && result.workspace)setValue(result.workspace);
      else if(live && !result.ok)setError(result.error ?? '');
    }).catch(reason=>{if(live)setError(String(reason));});};
    read();
    const off=api.onEvent?.(event=>{if(event.type==='workspace-changed' && event.companionId===id)read();});
    return ()=>{live=false;off?.();};
  },[api,id]);
  const change=async(reset:boolean,exact=false)=>{
    setBusy(true);setError('');
    try {
      const result=await api.request(reset?{type:'companion.workspace',companionId:id,parent:null}:{type:'companion.workspace.pick',companionId:id,...(exact && {exact})});
      if(!result.ok)throw Error(result.error);
      if(result.workspace)setValue(result.workspace);
    } catch(reason){setError(String(reason));}finally{setBusy(false);}
  };
  return <section className="bot-workspace-location">
    <div className="bot-location-header">
      <span className="bot-location-emblem" aria-hidden="true"><BotIcon name="folder" /></span>
      <div className="bot-location-title"><h3>{zh ? 'DSH 工作区' : 'DSH workspace'}</h3>
        <p>{zh ? '更改位置后，新任务将在新的伙伴目录运行，已有文件保留在原处。' : 'New tasks use the new workspace. Existing files stay in their original folder.'}</p>
      </div>
      <div className="bot-location-actions">
        <button type="button" className="bot-preference-action" disabled={busy} onClick={() => void change(false)}>{zh ? '更改位置' : 'Change location'}</button>
        <button type="button" className="bot-preference-action" disabled={busy} onClick={() => void change(false,true)}>{zh?'直接使用项目目录':'Use project folder'}</button>
      </div>
    </div>
    {value?.path && <div className="bot-location-directory">
      <details><summary>
        <span>{value.exact ? value.path : value.parent ?? (zh ? '默认位置' : 'Default location')}</span>
        <span>{zh ? '完整路径' : 'Full path'}<BotIcon name="chevron-down" /></span>
      </summary><output>{value.path}</output></details>
      {(value.parent || value.exact) && <button type="button" disabled={busy} onClick={() => void change(true)}>{zh ? '恢复默认位置' : 'Restore default'}</button>}
    </div>}
    {error && <p className="bot-error" role="alert">{error}</p>}
  </section>;
}
