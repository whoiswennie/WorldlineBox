import { afterEach, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { gatewayTestPort } from '../fixtures/companion-gateway-port';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CompanionGateway } from '../../src/main/companion-gateway/settings';
import { gatewayPath } from '../../src/main/companion-gateway/server';
import type { BotService } from '../../src/main/companion-bot/service';

const announce = vi.hoisted(() => vi.fn(() => ({ status:'published', close:vi.fn() })));
vi.mock('../../src/main/companion-bot/mobile-routes', () => ({
  isLocalPeer: (ip:string) => ip === '127.0.0.1',
  localAddresses: () => ['127.0.0.1'],
  advertiseLocalService: announce,
}));
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(lan = false) {
  const root = await mkdtemp(path.join(tmpdir(),'wlb-test-gateway-'));
  const bot = vi.fn(async () => ({
    gatewayDirectory: async () => [{ id:'proof', name:'Proof reader', connectedApps:['box'] }],
  } as unknown as BotService));
  const report = vi.fn();
  let clipboard = '';
  const options = {
    root, bot, media: async () => { throw Error('No media'); },
    encrypt: (value:string) => Buffer.from(value), decrypt: (value:Buffer) => value.toString(),
    copy: (value:string) => { clipboard=value; }, report,
  };
  const gateway = new CompanionGateway(options);
  cleanups.push(async () => { gateway.close(); await rm(root, {recursive:true,force:true}); });
  expect((await gateway.request({type:'state'})).state).toMatchObject({enabled:false,running:false,clients:[],endpoints:[]});
  const port=await gatewayTestPort(lan);
  await gateway.request({type:'configure',port,enabled:true,lan});
  expect(report).not.toHaveBeenCalled();
  const endpoint=(await gateway.request({type:'state'})).state.endpoints[lan?1:0]!;
  const {state}=await gateway.request({type:'generate',endpoint});
  const generated=JSON.parse(clipboard).mcpServers['worldlinebox-companions'];
  const id=state.clients[0]!.id;
  await gateway.request({type:'copy',endpoint,id,format:'connection'});
  const config=JSON.parse(clipboard);
  if (!lan) expect(generated).toMatchObject({type:'streamable-http',url:endpoint+'/mcp',headers:{Authorization:'Bearer '+config.token}});
  else expect(JSON.parse(generated.env.WLB_CONNECTION)).toEqual(config);
  expect(JSON.stringify(state)).not.toContain(config.token);
  return {gateway,endpoint,id,options,bot,config,clipboard:()=>clipboard,headers:{Authorization:'Bearer '+config.token}};
}

it('isolates discovery, authenticates HTTP and MCP on every request, persists and revokes a client',async()=>{
  const {gateway,endpoint,id,headers,bot,options,clipboard}=await fixture();
  const list=endpoint+'/v1/companions';
  expect(await (await fetch(endpoint+gatewayPath)).json()).toMatchObject({directory:'/v1/companions',mcp:'/mcp'});
  expect((await fetch(list)).status).toBe(401);
  expect((await fetch(endpoint+'/mcp',{method:'POST'})).status).toBe(401);
  expect((await fetch(list,{headers:{...headers, Origin:'https://example.invalid'}})).status).toBe(403);
  expect((await fetch(endpoint+'/v1/send',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{'})).status).toBe(400);
  expect(bot).not.toHaveBeenCalled();
  expect(await (await fetch(list,{headers})).json()).toMatchObject({companions:[{id:'proof'}]});
  const client=new Client({name:'client',version:'1'});
  await gateway.request({type:'copy',endpoint,id,format:'mcp'});
  const mcp=JSON.parse(clipboard()).mcpServers['worldlinebox-companions'];
  await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url),{requestInit:{headers:mcp.headers}}));
  try {
    expect((await client.listTools()).tools.map(item=>item.name)).toEqual([
      'companion_list','companion_topics','companion_history','companion_message','companion_apps','companion_send',
      'companion_task','companion_pending','companion_approval','companion_answer','companion_cancel','companion_file',
    ]);
    expect(JSON.stringify(await client.callTool({name:'companion_list'}))).toContain('Proof reader');
    expect(await client.callTool({name:'companion_send',arguments:{companionId:'proof',content:'x',senderId:'user'}}))
      .toMatchObject({isError:true});
    await gateway.request({type:'revoke',id});
    expect((await fetch(list,{headers})).status).toBe(401);
    await expect(client.listTools()).rejects.toThrow();
  } finally { await client.close(); }
  gateway.close();
  const restarted=new CompanionGateway(options);
  try {
    expect((await restarted.request({type:'state'})).state).toMatchObject({running:true,clients:[]});
    expect((await fetch(list,{headers})).status).toBe(401);
  } finally { restarted.close(); }
},20000);

it('keeps the same MCP JSON across connections, renames, stop/start and restarts, and deletes just the selected token', async()=>{
  const {gateway,options,endpoint,id,headers,clipboard} = await fixture();
  const {state} = await gateway.request({type:'generate',endpoint});
  const second = JSON.parse(clipboard()).mcpServers['worldlinebox-companions'];
  expect(second.headers).not.toEqual(headers);
  await gateway.request({type:'rename',id,name:'Reviewer'});
  await gateway.request({type:'configure',enabled:false,lan:false,port:state.port});
  await gateway.request({type:'configure',enabled:true,lan:false,port:state.port});
  const check = (credentials: typeof headers) => fetch(endpoint+'/v1/companions',{headers:credentials}).then(r=>r.status);
  expect(await check(headers)).toBe(200);
  gateway.close();
  const restarted = new CompanionGateway(options);
  try {
    const current = (await restarted.request({type:'state'})).state;
    expect(current.clients.find(item=>item.id===id)).toMatchObject({name:'Reviewer',lastUsedAt:expect.any(String)});
    const connect = async () => {
      const client = new Client({name:'test',version:'1'});
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(second.url),{requestInit:{headers:second.headers}}));
        expect((await client.listTools()).tools).toHaveLength(12);
      } finally { await client.close(); }
    };
    await Promise.all([connect(),connect(),connect()]);
    await restarted.request({type:'revoke',id});
    expect(await check(headers)).toBe(401);
    expect(await check(second.headers)).toBe(200);
    await connect();
  } finally { restarted.close(); }
},20000);

it('pins the LAN certificate in the exported standalone CLI and stdio MCP connector', async()=>{
  const {gateway,config,endpoint,clipboard,id}=await fixture(true);
  expect(announce).toHaveBeenCalledWith('wlb-agents',expect.any(Number),expect.any(String),expect.objectContaining({path:gatewayPath}));
  expect(JSON.stringify(announce.mock.calls)).not.toContain(config.token);
  const script=path.resolve('resources/wlb-companions.mjs');
  const run=(value:unknown)=>promisify(execFile)('node',[script,'list'],{
    env:{...process.env,WLB_CONNECTION:JSON.stringify(value)},windowsHide:true,
  });
  expect(JSON.parse((await run(config)).stdout).companions[0].id).toBe('proof');
  await expect(run({...config,ca:'not a certificate'})).rejects.toThrow();
  await gateway.request({type:'copy',endpoint,id,format:'mcp'});
  const mcp=JSON.parse(clipboard()).mcpServers['worldlinebox-companions'];
  const client=new Client({name:'remote',version:'1'});
  try {
    await client.connect(new StdioClientTransport(mcp));
    expect(JSON.stringify(await client.callTool({name:'companion_list'}))).toContain('Proof reader');
  } finally { await client.close(); }
},20000);
