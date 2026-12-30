import { spawn } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { WorkExecutor, WorkEvent } from '../../shared/topic-work';

const definition = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  label: z.string().trim().min(1).max(60),
  program: z.string().refine(path.isAbsolute),
  args: z.array(z.string().max(2048)).max(32).default([]),
  skill: z.string().max(6000).optional(),
});
export type WorkProvider = WorkExecutor & { program: string; args: string[]; skill?: string };

function codexProgram() {
  const file = process.platform === 'win32' ? 'codex.exe' : 'codex';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const full = path.join(dir, file);
    try { if (statSync(full).isFile()) return full; } catch { /* try next PATH entry */ }
  }
}

/** Configuration belongs to the application profile. Neither the project, the
 * renderer nor a model can pass a program, flag, or environment on dispatch. */
export function readProviders(root: string) {
  const config = path.join(root,'executors.json');
  const providers: WorkProvider[] = [];
  const codex = codexProgram();
  if (codex) providers.push({ id:'cli:codex', label:'Codex', protocol:'codex', program:codex, args:[] });
  try {
    if ((statSync(config).mode & 0o002) && process.platform !== 'win32') throw Error('配置文件允许其他用户写入');
    const entries = z.array(definition).max(24).parse(JSON.parse(readFileSync(config,'utf8').replace(/^\uFEFF/u,'')));
    const adapters: WorkProvider[] = [];
    for (const entry of entries) {
      const id = 'cli:' + entry.id;
      if (entry.id === 'codex' || adapters.some(item => item.id === id)) throw Error('执行者 ID 重复');
      if (!statSync(entry.program).isFile()) throw Error('找不到执行程序');
      adapters.push({...entry, id, program:realpathSync(entry.program), protocol:'acp'});
    }
    providers.push(...adapters);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || (error as NodeJS.ErrnoException).path !== config)
      return {config, providers, warning:'请检查 executors.json 中的程序路径和配置。'};
  }
  return {config, providers};
}

const environment = () => {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH','SystemRoot','WINDIR','PATHEXT','ComSpec','APPDATA','LOCALAPPDATA','HOME','USERPROFILE',
    'HOMEDRIVE','HOMEPATH','LANG','TMP','TEMP','TMPDIR','CODEX_HOME','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','XDG_CONFIG_HOME']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const bin = codexProgram();
  if (bin) env.CODEX_PATH = bin;
  return env;
};

export class UnconfirmedExit extends Error {}

export type WorkProgressEvent = Pick<WorkEvent, 'kind' | 'title' | 'detail' | 'state'>;

/** One process and one terminal receipt per attempt. No shell interpolation or
 * implicit worktree trust. Failure never turns a streamed draft into a result. */
export function runWorkProcess(provider: WorkProvider, cwd: string, prompt: string, write: boolean,
  signal: AbortSignal, progress: (fact: string, event?: WorkProgressEvent) => void): Promise<string> {
  signal.throwIfAborted();
  const acp = provider.protocol === 'acp';
  const args = acp ? provider.args : ['exec','--ephemeral','--ignore-user-config','--skip-git-repo-check',
    '--config','approval_policy="never"','--config','model_reasoning_effort="low"','--sandbox',write ? 'workspace-write' : 'read-only','--json','-'];
  const input = (provider.skill ? provider.skill + '\n' : '') + prompt;
  return new Promise((resolve,reject) => {
    const child = spawn(provider.program,args,{cwd,env:environment(),windowsHide:true,shell:false,
      detached:process.platform !== 'win32',stdio:['pipe','pipe','pipe']});
    let pending = '', output = '', failure = '', sessionId = '', phase = 1, complete = false;
    let stopping = false, forced = false, settled = false;
    let killTimer: NodeJS.Timeout | undefined, lastTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => stop('执行超时，请核对工作现场。'), 30 * 60_000);
    const send = (message: object) => {
      if (child.stdin.writable) child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
    };
    const request = (id: number, method: string, params: object) => send({id,method,params});
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(killTimer); clearTimeout(lastTimer);
      signal.removeEventListener('abort',abort);
      if (error) reject(error);
      else resolve(output.trim());
    };
    function stop(reason: string) {
      if (reason && !failure) failure = reason.slice(0,500);
      if (stopping || settled) return;
      stopping = true;
      if (acp && sessionId && !complete) send({method:'session/cancel', params:{sessionId}});
      child.stdin.end();
      killTimer = setTimeout(() => {
        forced = true;
        if (child.pid && process.platform !== 'win32') {
          try { process.kill(-child.pid,'SIGTERM'); } catch { child.kill(); }
        } else child.kill();
      },2000);
      lastTimer = setTimeout(() => finish(new UnconfirmedExit('尚未确认执行进程退出，请先核查现场。')),5000);
    }
    const abort = () => stop('已请求停止');
    signal.addEventListener('abort',abort,{once:true});
    child.stderr.resume();
    child.stdin.on('error', () => { if (!stopping) stop('执行器输入通道已关闭'); });
    child.once('error',error => { if (!child.pid) finish(error); else stop(error.message); });
    const detail = (value: unknown, limit = 12000) => typeof value === 'string' ? value.slice(0,limit) : value === undefined ? undefined : JSON.stringify(value).slice(0,limit);
    // Incoming records have no authority to approve tools, launch terminals or
    // publish artifacts. Only forward assistant text and bounded progress.
    const line = (text: string) => {
      if (!text.trim() || settled || stopping) return;
      const msg = JSON.parse(text);
      if (!acp) {
        if (msg.type === 'turn.started') progress('正在执行',{kind:'status',title:'开始执行',state:'running'});
        if (msg.type === 'error' && String(msg.message).includes('Reconnecting')) progress('连接中断，正在重试',{kind:'error',title:'连接中断，正在重试',detail:detail(msg.message),state:'running'});
        if (msg.type === 'item.completed' && msg.item?.severity === 'warning' && String(msg.item.message).includes('HTTPS')) progress('已切换连接，等待回复',{kind:'status',title:'已切换连接',detail:detail(msg.item.message),state:'done'});
        if (msg.type === 'item.started' && msg.item?.type === 'command_execution') progress('正在运行命令',{
          kind:'tool',title:'运行命令',detail:detail(msg.item.command ?? msg.item.description),state:'running'});
        if (msg.type === 'item.completed' && msg.item?.type === 'command_execution') progress('命令已完成',{
          kind:'tool',title:'命令已完成',detail:detail(msg.item.aggregated_output ?? msg.item.output ?? msg.item.command),state:'done'});
        if (msg.type === 'item.completed' && msg.item?.type === 'file_change') progress('已修改文件，等待结果',{
          kind:'file',title:'已修改文件',detail:detail(msg.item.path ?? msg.item.changes ?? msg.item),state:'done'});
        if (msg.type === 'item.completed' && msg.item?.type === 'agent_message') progress('已收到执行回报',{
          kind:'message',title:'收到执行回报',state:'done'});
        if (msg.type === 'item.completed' && msg.item?.type === 'agent_message' && typeof msg.item.text === 'string') output = msg.item.text;
        if (msg.type === 'turn.completed') { complete = true; progress('执行完成',{kind:'status',title:'执行完成',state:'done'}); }
        if (msg.type === 'turn.failed') { progress('Codex 执行失败',{kind:'error',title:'执行失败',detail:detail(msg.error?.message),state:'failed'}); stop(String(msg.error?.message || 'Codex 执行失败')); }
        if (msg.type === 'error' && msg.message && !String(msg.message).includes('Reconnecting')) {
          failure = String(msg.message).slice(0,400);
          progress('执行器返回错误',{kind:'error',title:'执行器返回错误',detail:failure,state:'failed'});
        }
      } else if (msg.method) {
        if (msg.id != null) {
          if (msg.method === 'session/request_permission') {
            send({id:msg.id, result:{outcome:{outcome:'cancelled'}}});
            stop('执行者申请了额外权限，已拒绝。请核对任务范围。');
          } else send({id:msg.id,error:{code:-32601,message:'Unsupported method'}});
        } else if (msg.method === 'session/update' && sessionId && msg.params?.sessionId === sessionId) {
          const update = msg.params.update;
          if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string')
            output += update.content.text;
          if (update?.sessionUpdate === 'tool_call') {
            const call = update.toolCall ?? update;
            progress('正在调用工具',{
              kind:'tool',title:detail(call.title ?? call.name ?? '调用工具',200) || '调用工具',
              detail:detail(call.rawInput ?? call.input ?? call.arguments),state:'running'});
          }
          if (update?.sessionUpdate === 'tool_call_update') {
            const call = update.toolCallUpdate ?? update;
            const failed = String(call.status ?? '').toLowerCase() === 'failed';
            progress(failed ? '工具调用失败' : '工具调用完成',{
              kind:'tool',title:detail(call.title ?? call.name ?? '工具调用',200) || '工具调用',
              detail:detail(call.rawOutput ?? call.output ?? call.result),state:failed?'failed':'done'});
          }
        }
      } else if (msg.id === phase) {
        if (msg.error) return stop(String(msg.error.message || 'ACP 请求失败'));
        if (phase === 1 && msg.result?.protocolVersion === 1) {
          request(++phase,'session/new',{cwd,mcpServers:[]});
        } else if (phase === 2 && typeof msg.result?.sessionId === 'string' && msg.result.sessionId) {
          sessionId = msg.result.sessionId;
          progress('已建立会话');
          request(++phase,'session/prompt',{sessionId,prompt:[{type:'text',text:input}]});
        } else if (phase === 3 && msg.result?.stopReason === 'end_turn') {
          complete = true;
          stop('');
        } else stop('ACP 未正常完成 · ' + String(msg.result?.stopReason ?? '协议不兼容'));
      }
      if (output.length > 128000) stop('结果超过长度限制，请缩小任务范围');
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',(chunk: string) => {
      if (settled || stopping) return;
      try {
        pending += chunk;
        if (pending.length > 4_000_000) return stop('执行器返回的数据过长');
        const lines = pending.split('\n'); pending = lines.pop()!;
        for (const record of lines) line(record);
      } catch { stop('无法解析执行器返回的数据'); }
    });
    child.once('close',code => {
      try { line(pending); } catch { failure = '执行器返回了不完整的记录'; }
      if (forced && !complete) return finish(new UnconfirmedExit('进程被强制终止，需先核对残留进程和工作目录。'));
      if (failure || !complete || !output.trim() || (code !== 0 && !acp))
        return finish(Error(failure || '未收到有效交付 · 退出码 ' + code));
      finish();
    });
    if (acp) request(1,'initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'worldlinebox',version:'1'}});
    else child.stdin.end(input);
  });
}
