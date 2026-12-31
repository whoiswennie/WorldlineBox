import { useState } from 'react';
import { boxDestinations } from '../../shared/companion-computer';
import type { BotAppStep } from '../../shared/companion-app-workbench';
import { ComputerAppearance } from './ComputerAppearance';
import { ComputerPlaylist } from './ComputerPlaylist';
import { BotAvatar } from './BotAvatar';
import { BotIcon } from './BotIcon';
import { Artwork } from './BotAppArtwork';
import { actionLabel, boxModule, problemLabel } from './app-workbench-labels';
import type { ComputerDesktop } from './BotPersonalComputer';

type Destination = typeof boxDestinations[number];
const destinations = {
  launcher:['启动器','Launcher','apps'], companions:['通讯录','Contacts','users'],
  newCompanion:['创建伙伴','New companion','profile'], newGroup:['创建群聊','New group','chat'],
  network:['全局网络','Network','world'], settings:['设置','Settings','settings'],
  schedule:['伙伴日程','Schedule','calendar'], world:['伙伴世界','Worlds','constellation'],
  player:['全局播放器','Global player','music'], plugins:['插件管理','Plugins','workbench'],
  capture:['截图','Screenshot','frame'],record:['录屏','Record','video'],
  appearance:['外观','Appearance','sparkles'],assets:['资产管理','Assets','assets'],
} as const;
const navigation:Destination[]=['launcher','player','assets','network','plugins','appearance','settings'];
const shortcuts:Destination[]=['newCompanion','newGroup','schedule','world','capture','record'];
export function boxDestination(step: BotAppStep):Destination {
  if (step.tool==='box' && boxDestinations.includes(step.action as Destination)) return step.action as Destination;
  switch (step.tool) {
    case 'music_global_player': return 'player';
    case 'global_network': return 'network';
    case 'box_capture': return step.action==='screenshot'?'capture':'record';
    case 'companion_desktop_capture': return 'capture';
    case 'box_appearance': return 'appearance';
    case 'world': return 'world';
    case 'dsh_launcher': return 'launcher';
    case 'dsh_plugins_read': case 'dsh_plugins_edit':return 'plugins';
    case 'companion_manage': return step.action==='create'?'newCompanion':'companions';
    case 'companion_group': return step.action==='create'?'newGroup':'companions';
    case 'companion_schedule':return 'schedule';
    default: return 'companions';
  }
}

export function ComputerBox({pc,zh,step,interactive}:{pc:ComputerDesktop;zh:boolean;step:BotAppStep;interactive:boolean}) {
  const [filter,setFilter]=useState('');
  const owner=pc.people.find(person=>person.id===pc.state.companionId);
  const contacts=pc.people.filter(person=>person.enabled!==false && person.id!==owner?.id);
  const results=contacts.filter(person=>person.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const current=boxDestination(step);
  const acting=step.tool!=='box';
  const player=current==='player';
  const appearance=current==='appearance';
  const button=(key:Destination)=>{
    const [cn,en,icon]=destinations[key];
    return <button type="button" key={key} data-module={key} aria-pressed={current===key && (acting || player || appearance)}
      onClick={()=>pc.visit(key)}>
      <span><BotIcon name={icon}/></span>{zh?cn:en}
    </button>;
  };
  const overview=()=>pc.command({action:'inspect',app:'box'});
  const goToContacts=()=>pc.visit('companions');
  return <section className="bot-pc-box" data-player={player}>
    <nav className="pc-box-side">
      <button type="button" aria-pressed={!acting&&!player&&!appearance} onClick={overview}><span><BotIcon name="box"/></span>{zh?'工作区':'Home'}</button>
      <small>{zh?'我的应用':'Apps'}</small>
      {navigation.slice(0,4).map(button)}
      <small>{zh?'系统':'System'}</small>
      {navigation.slice(4).map(button)}
    </nav>
    {appearance ? <ComputerAppearance key={step.id} zh={zh} background={/background|wallpaper/.test(step.action)}/> : player ? <div className="pc-box-player">
      <div><button type="button" onClick={overview}><BotIcon name="arrow-left"/>{zh?'工作区':'Home'}</button>
      <strong>{zh?'全局播放器':'Global player'}</strong></div>
      <ComputerPlaylist key={step.id} playlistId={step.playlistId} zh={zh} interactive={interactive}/>
    </div> : <>
      <main className="pc-box-center">
        <div className="pc-box-banner">
          <Artwork app="video" landscape item={{title:'港湾'}}/>
          <div><small>WORLDLINE BOX</small><strong>{owner?.name || (zh?'伙伴':'Companion')}</strong>
            <span>{zh?'个人工作区':'Workspace'}<i/>{zh?pc.state.opened.length+' 个应用已打开':pc.state.opened.length+' apps open'}</span>
          </div>
        </div>
        <div className="pc-box-title"><strong>{zh?'快捷操作':'Shortcuts'}</strong></div>
        <div className="bot-pc-commands">{shortcuts.map(button)}</div>
        {acting && <section className="pc-box-output" data-working={step.status==='running'}>
          <div className="pc-box-title"><strong>{actionLabel(step,zh)}</strong>
            <button type="button" onClick={()=>pc.visit(current)}>{zh?'接手':'Take over'}<BotIcon name="chevron-right"/></button>
          </div>
          {step.subject && <p>{step.subject}</p>}
          {step.problem && <p role="alert">{problemLabel(step,zh)}</p>}
          {step.items?.map((item,i)=><button key={i} type="button" className="pc-box-detail" onClick={()=>pc.visit(current)}>
            <BotIcon name={boxModule(step.tool,zh).icon}/><strong>{item.title}</strong><small>{item.subtitle}</small>
          </button>)}
        </section>}
      </main>
      <aside className="bot-pc-contacts">
        <div className="pc-box-title"><strong>{zh?'伙伴':'Companions'}</strong><small>{contacts.length}</small>
          <button type="button" aria-label={zh?'通讯录':'Contacts'} data-module="companions" onClick={goToContacts}><BotIcon name="users"/></button>
        </div>
        <label><BotIcon name="search"/><input type="search" placeholder={zh?'查找伙伴':'Find a companion'} value={filter} onChange={e=>setFilter(e.target.value)}/></label>
        <div>{results.map(person=><button type="button" data-person={person.name} key={person.id} onClick={()=>{
          pc.command({action:'visit',destination:'companions'});pc.dismiss();pc.chat(person.id);
        }}><BotAvatar companion={person} name={person.name}/><span>{person.name}</span><BotIcon name="chat"/></button>)}
        {!results.length && <small>{zh?'没有找到伙伴':'No companions found'}</small>}</div>
      </aside>
    </>}
  </section>;
}
