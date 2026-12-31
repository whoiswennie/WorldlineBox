import { useEffect, useState } from 'react';
import type { WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { ApprovalMode } from '../../shared/dsh-approval';
import './bot-access-settings.css';

const modes = ['ask','agent','full'] as const;
export function ApprovalChoices({zh,value,disabled,onChange}:{zh:boolean;value:ApprovalMode;disabled:boolean;onChange(mode:ApprovalMode):void}) {
  const labels = zh ? {ask:'每次询问',agent:'自动审批',full:'完全访问'} : {ask:'Ask me',agent:'Auto review',full:'Full access'};
  const hints = zh ? {
    ask:'启用应用或执行需确认的操作前，先弹窗征求你的同意。',
    agent:'由独立的模型会话核对你的要求。无法判断时会询问你。',
    full:'自动允许启用应用和执行 DSH 操作，包括本会话的应用控制、截屏和键鼠操作。仅对信任的伙伴使用。'
  } : {
    ask:'Ask before enabling apps or performing actions that need approval.',
    agent:'A separate model session reviews the request and asks you when unsure.',
    full:'Automatically approve app activation and DSH actions, including app control, screenshots, and keyboard and mouse input for the session. Use only with trusted companions.'
  };
  return <fieldset className="bot-access" disabled={disabled}>
    <legend>{zh?'操作审批':'Operation approvals'}</legend>
    <div>{modes.map(mode=><button type="button" aria-pressed={mode===value} key={mode} onClick={()=>onChange(mode)}>{labels[mode]}</button>)}</div>
    <p role="status">{hints[value]}</p>
  </fieldset>;
}

export function ApprovalSettings({api,id,zh}:{api:WorldlineBoxBotApi;id:string;zh:boolean}) {
  const [mode,setMode]=useState<ApprovalMode>('ask'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    const read=()=>void api.request({type:'companion.approval',companionId:id}).then(result=>{
      if(active && result.approvalMode) setMode(result.approvalMode);
    }).catch(reason=>{if(active)setError(String(reason));});
    read();
    const off=api.onEvent?.(event=>{if(event.type==='approval-changed'&&event.companionId===id)read();});
    return ()=>{active=false;off?.();};
  },[api,id]);
  async function update(next:ApprovalMode) {
    if(busy || mode===next)return;
    setBusy(true);setError('');
    try {
      const result=await api.request({type:'companion.approval',companionId:id,mode:next});
      if(!result.ok)throw Error(result.error);
      setMode(result.approvalMode??next);
    } catch(reason){setError(String(reason));} finally{setBusy(false);}
  }
  return <section><ApprovalChoices value={mode} zh={zh} disabled={busy} onChange={next=>void update(next)}/>
    {error && <p className="bot-error" role="alert">{error}</p>}</section>;
}
