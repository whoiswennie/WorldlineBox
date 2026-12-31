import { useState } from 'react';
import type { BotAppItem, BotAppStep } from '../../shared/companion-app-workbench';
import type { ComputerDesktop } from './BotPersonalComputer';
import { Artwork } from './BotAppArtwork';
import { BotIcon } from './BotIcon';

export function ComputerAssets({pc,step,steps,picked,zh,select,follow,choose,open}:{
  pc?:ComputerDesktop; step:BotAppStep; steps:BotAppStep[]; picked?:BotAppItem; zh:boolean;
  select(index:number):void; follow():void; choose?(item:BotAppItem):void; open?():void;
}) {
  const [grid,setGrid]=useState(true);
  const [focus,setFocus]=useState(false);
  const rows=step.items??[];
  const libraries=step.action==='library_list_open' || rows.some(item=>item.libraryId && !item.assetId);
  const library=steps.findLast(item=>item.action==='library_list_open')?.items?.find(item=>item.libraryId===step.libraryId);
  const query=step.action==='asset_search' ? step.subject : undefined;
  const total=step.total??rows.length, page=step.page||1;
  const load=(offset:number)=>{
    if (!pc || !step.libraryId) return;
    follow();
    pc.command({action:'library',app:'asset-manager',libraryId:step.libraryId,query,offset});
  };
  const inspect=(item:BotAppItem,index:number)=>{
    if (pc && item.libraryId) {
      follow();
      pc.command({action:'library',app:'asset-manager',libraryId:item.libraryId});
    } else select(index);
  };
  const layout=grid ? zh?'列表视图':'List' : zh?'网格视图':'Grid';
  return <section className="pc-assets" data-focus={focus} data-libraries={libraries}>
    <header>
      <BotIcon name={libraries?'database':'folder'}/>
      <strong>{libraries ? zh?'已打开的资产库':'Open libraries' : library?.title || (zh?'资产库':'Assets')}</strong>
      <small>{total}{zh?libraries?' 个库':' 项':' items'}</small>
      <div/>
      {pc && !libraries && step.libraryId && <>
        {total>32 && <><button type="button" title={zh?'上一页':'Previous page'} disabled={page<=1} onClick={()=>load((page-2)*32)}><BotIcon name="chevron-left"/></button>
          <small>{page} / {Math.ceil(total/32)}</small>
          <button type="button" title={zh?'下一页':'Next page'} disabled={page*32>=total} onClick={()=>load(page*32)}><BotIcon name="chevron-right"/></button></>}
        <button type="button" title={zh?'刷新资产':'Refresh'} onClick={()=>load((page-1)*32)}><BotIcon name="rotate-right"/></button>
      </>}
      <button type="button" title={layout} onClick={()=>setGrid(!grid)}><BotIcon name={grid?'list':'apps'}/></button>
      {open && <button type="button" title={zh?'打开资产管理器':'Open asset manager'} onClick={open}><BotIcon name="external"/></button>}
    </header>
    <main data-grid={grid}>
      {rows.map((item,index)=><button type="button" key={item.assetId || item.libraryId || index}
        data-asset={item.assetId || item.libraryId || index} aria-pressed={picked===item} title={item.title}
        onClick={()=>inspect(item,index)} onDoubleClick={()=>{if(item.cover) setFocus(true);}}>
        <Artwork app="asset-manager" item={item}/>
        <span><strong>{item.title}</strong>{item.subtitle && <small>{item.subtitle}</small>}</span>
      </button>)}
      {!rows.length && <div className="bot-os-empty"><BotIcon name={libraries?'database':'search'}/>
        <strong>{libraries?zh?'还没有打开的资产库':'No open library':zh?'没有匹配的资产':'No matching assets'}</strong>
        {libraries && open && <button type="button" onClick={open}>{zh?'打开资产管理器':'Open asset manager'}</button>}</div>}
    </main>
    {!libraries && picked && <aside>
      <button type="button" className="pc-asset-view" aria-label={focus?zh?'还原预览':'Restore preview':zh?'放大预览':'Enlarge preview'}
        onClick={()=>setFocus(!focus)}><Artwork app="asset-manager" item={picked}/><BotIcon name={focus?'restore-window':'fit-screen'}/></button>
      <strong>{picked.title}</strong><small>{picked.subtitle}</small>
      {choose && <button type="button" onClick={()=>choose(picked)}>{zh?'选用':'Choose'}</button>}
    </aside>}
  </section>;
}
