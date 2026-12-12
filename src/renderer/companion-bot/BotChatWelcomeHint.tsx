import { useEffect, useState } from 'react';
import type { DshLauncherState } from '../../shared/dsh-launcher';
import { getGlobalLlmApi } from '../global-llm';
import { BotIcon } from './BotIcon';
import { hasSharedDshBinding, sharedDshInstance } from './useBotDshBindings';
import './bot-chat-welcome.css';

interface WelcomeProps {
  zh: boolean;
  active: boolean;
  state?: DshLauncherState;
  direct: boolean;
  drafting: boolean;
  onOpenLauncher?(): void;
  onOpenSettings(): void;
}

/** Check only saved preferences. Never connect to the provider or block the composer. */
function ReadyHint({ zh, direct, drafting, onOpenSettings }: Pick<WelcomeProps, 'zh' | 'direct' | 'drafting' | 'onOpenSettings'>) {
  const [issue, setIssue] = useState<'model' | 'key'>();
  useEffect(() => {
    const api = getGlobalLlmApi();
    if (!api) return;
    let live = true;
    void api.getConfig().then(result => {
      if (!live || !result.ok) return;
      const { model, apiFormat, hasKey } = result.value;
      if (!model || apiFormat !== 'openai_chat') setIssue('model');
      else if (!hasKey) setIssue('key');
    }).catch(() => {
      // A failed settings read is not evidence that the model is misconfigured.
    });
    return () => { live = false; };
  }, []);
  if (issue) return <div className="bot-welcome-model">
    <p>{issue === 'key'
      ? zh ? '全局模型尚未保存 API 密钥。如服务需要验证，请先填写密钥。' : 'No API key is saved. Add one if your provider requires it.'
      : zh ? '请在全局模型中选择支持 OpenAI Chat Completions 的模型。' : 'Choose a global model that supports OpenAI Chat Completions.'}</p>
    <button type="button" className="bot-welcome-link" onClick={onOpenSettings}>{zh ? '打开模型设置' : 'Model settings'}<BotIcon name="chevron-right" /></button>
  </div>;
  if (!direct) return <p>{zh ? '输入 @ 选择想邀请发言的伙伴。' : 'Type @ to choose who you want to hear from.'}</p>;
  if (drafting) return <p>{zh ? '按 Enter 发送，Shift + Enter 换行。' : 'Press Enter to send, or Shift + Enter for a new line.'}</p>;
  return <p>{zh ? '直接输入消息，或选一句开场白，编辑后再发送。' : 'Write your own message or pick a starter to edit before sending.'}</p>;
}

export function BotChatWelcomeHint({ zh, active, state, direct, drafting, onOpenLauncher, onOpenSettings }: WelcomeProps) {
  if (!state || !active) return null;
  if (!state.supported) return <p>{zh ? '当前系统不支持 DSH，仍可查看聊天记录。' : 'DSH is unavailable on this system. You can still read chat history.'}</p>;
  if (!hasSharedDshBinding(state)) {
    if (!state.runtimes.length) return <>
      <p>{zh ? '在启动器点击「获取运行版本」，安装 DSH 后创建实例。' : 'Select Get runtime in the launcher, install DSH and create an instance.'}</p>
      {onOpenLauncher && <button type="button" className="bot-welcome-link" onClick={onOpenLauncher}>{zh ? '前往启动器' : 'Open launcher'}<BotIcon name="external" /></button>}
    </>;
    return <p>{zh ? 'DSH 已安装。点击下方「配置 DSH」，选择所有伙伴共用的实例。' : 'DSH is installed. Select “Set up DSH” below to connect a shared instance.'}</p>;
  }
  const instance = sharedDshInstance(state);
  const readiness = state.executionReadiness;
  if (instance?.status === 'failed' || (readiness && readiness.instanceId === instance?.id && readiness.status === 'failed')) {
    return <p>{zh ? '点击顶部的 DSH 状态查看启动错误，修复后再试。' : 'Open the DSH status at the top to review the startup error, then retry.'}</p>;
  }
  if (instance?.status === 'stopped') {
    return <p>{zh ? '点击顶部「DSH 未启动」，选择「启动」。' : 'Open “DSH is stopped” at the top and select Start before sending.'}</p>;
  }
  if (instance?.status === 'stopping') {
    return <p>{zh ? 'DSH 正在关闭。再次启动后即可继续聊天。' : 'DSH is stopping. Start it again to continue chatting.'}</p>;
  }
  if (instance?.status !== 'running' || (readiness && readiness.instanceId === instance.id && readiness.status === 'warming')) {
    return <p>{zh ? '可以先写好消息，等顶部的 DSH 状态就绪后再发送。' : 'Draft a message while DSH gets ready. Wait for it to finish before sending.'}</p>;
  }
  return <ReadyHint zh={zh} direct={direct} drafting={drafting} onOpenSettings={onOpenSettings} />;
}
