import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

// eslint-disable-next-line no-empty-pattern -- Electron owns the tested window.
test('custom specialist accepts a portrait at creation, restores Huan and can be removed from contacts',async({})=>{
  // A fresh packaged profile can be installing its bundled DSH runtime while this dialog is open.
  test.setTimeout(480000);
  const profile=await mkdtemp(path.join(tmpdir(),'wlb-specialist-ui-'));
  if(path.dirname(profile)!==tmpdir()||!path.basename(profile).startsWith('wlb-specialist-ui-'))throw Error('Unexpected test profile');
  const app=await electron.launch({...resolveElectronLaunchOptions(),env:electronLaunchEnv({WORLDLINEBOX_E2E:'1',WORLDLINEBOX_E2E_USER_DATA_PATH:profile,WORLDLINEBOX_E2E_LOCALE:'zh-CN',WORLDLINEBOX_E2E_PERF_OFFSCREEN:'1'})});
  try{
    const page=await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    await page.getByRole('button',{name:'稍后设置',exact:true}).click();
    await page.getByRole('button',{name:'新伙伴',exact:true}).click();
    const create=page.getByRole('dialog',{name:'新伙伴'});
    await create.getByLabel('名字',{exact:true}).fill('逐句校对');
    await create.getByLabel('人格与相处方式').fill('先核原文，再检查单位。');
    await create.locator('input[type=file]').setInputFiles(path.resolve('public/companion-bot/builtins/huan-black/portrait.png'));
    await create.getByRole('slider',{name:'缩放'}).press('ArrowRight');
    await create.getByLabel('同时执行的任务数').fill('4');
    await create.getByRole('button',{name:'创建',exact:true}).click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('逐句校对');
    const picture=page.locator('.bot-chat-identity img').first();
    await expect(picture).toHaveAttribute('src',/^data:image\/png;base64,/u);
    await page.locator('.bot-chat-header').getByRole('button',{name:'角色卡',exact:true}).click();
    const card=page.getByRole('dialog',{name:'角色卡 · 逐句校对'});
    await card.getByRole('button',{name:'资料与人格',exact:true}).click();
    await card.getByRole('button',{name:'基本资料',exact:true}).click();
    await card.getByRole('button',{name:'调整取景',exact:true}).click();
    await expect(card.getByRole('slider',{name:'缩放'})).toHaveValue('1.05');
    await card.getByRole('slider',{name:'缩放'}).press('End');
    const horizontal = card.getByRole('slider',{name:'水平位置'});
    const startX = Number(await horizontal.inputValue());
    const preview = card.locator('.bot-portrait-frame');
    await expect(horizontal).toBeEnabled();
    await preview.hover();
    const frame = (await preview.boundingBox())!;
    await page.mouse.down(); await page.mouse.move(frame.x + frame.width / 4, frame.y + frame.height / 2, {steps:4}); await page.mouse.up();
    await expect.poll(async () => Number(await horizontal.inputValue())).toBeGreaterThan(startX);
    await horizontal.press('End');
    const oldAvatar = await picture.getAttribute('src');
    await card.getByRole('button',{name:'保存头像',exact:true}).click();
    await expect(picture).not.toHaveAttribute('src',oldAvatar!);
    await card.getByRole('button',{name:'恢复幻的头像',exact:true}).click();
    await expect(picture).toHaveAttribute('src',/huan-white\/portrait\.png$/u);
    await card.locator('input[type=file]').setInputFiles(path.resolve('public/companion-bot/builtins/huan-black/portrait.png'));
    await card.getByRole('button',{name:'保存头像',exact:true}).click();
    await expect(picture).toHaveAttribute('src',/^data:image\/png;base64,/u);
    await card.getByRole('button',{name:'删除伙伴',exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button',{name:'取消',exact:true}).click();
    await card.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('tab',{name:/联系人/}).click();
    const contacts = page.locator('.bot-scroll');
    await expect(contacts.getByRole('button',{name:'删除伙伴 · 大肥鱼',exact:true})).toHaveCount(0);
    const builtinContact = contacts.locator('.bot-contact').filter({has:page.getByText('大肥鱼',{exact:true})});
    const dot = builtinContact.locator('.bot-presence-dot');
    await expect(dot).toHaveCSS('border-top-width','0px');
    await expect(dot).toHaveCSS('border-radius','50%');
    await expect(dot).toHaveCSS('width','8px');
    await expect(dot).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
    await builtinContact.focus();
    await builtinContact.press('Shift+F10');
    const builtinMenu = page.getByRole('menu',{name:'大肥鱼'});
    await expect(builtinMenu.getByRole('menuitem',{name:'编辑资料'})).toBeVisible();
    await expect(builtinMenu.getByRole('menuitem',{name:'删除伙伴'})).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(builtinContact).toBeFocused();
    const contact=contacts.locator('.bot-contact').filter({hasText:'逐句校对'});
    await contact.click({button:'right'});
    await page.getByRole('menuitem',{name:'编辑资料',exact:true}).click();
    await expect(card.getByLabel('名字',{exact:true})).toHaveValue('逐句校对');
    await card.getByRole('button',{name:'关闭',exact:true}).click();
    await contact.click({button:'right'});
    await page.getByRole('menuitem',{name:'管理人格模板',exact:true}).click();
    await expect(card.getByRole('button',{name:'基本资料',exact:true})).toBeVisible();
    await card.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(contact.getByRole('button',{name:'删除'})).toHaveCount(0);
    await contact.click({button:'right'});
    await page.getByRole('menuitem',{name:'删除伙伴',exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button',{name:'确认永久删除',exact:true}).click();
    await expect(contact).toHaveCount(0,{timeout:60000});
    await expect(page.locator('.bot-chat-header h2')).not.toHaveText('逐句校对');
    await expect.poll(()=>page.evaluate(async()=>{
      const api=(Reflect.get(window,'worldlinebox') as {companionBot:WorldlineBoxBotApi}).companionBot;
      const state=(await api.request({type:'state'})).snapshot;
      return !!state && state.companions.some(p=>p.id==='builtin-dafeiyu') && !state.companions.some(p=>p.name==='逐句校对');
    }),{timeout:60000}).toBe(true);
  }finally{await app.close();await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

// eslint-disable-next-line no-empty-pattern -- Electron owns the tested window.
test('profile clears only WorldlineBox companion history and VCP memory through the native background cleanup',async({},testInfo)=>{
  test.setTimeout(480000);
  const profile=await mkdtemp(path.join(tmpdir(),'wlb-clear-ui-'));
  if(path.dirname(profile)!==tmpdir()||!path.basename(profile).startsWith('wlb-clear-ui-'))throw Error('Unexpected cleanup fixture root');
  const app=await electron.launch({...resolveElectronLaunchOptions(),env:electronLaunchEnv({...process.env,WORLDLINEBOX_E2E:'1',WORLDLINEBOX_E2E_USER_DATA_PATH:profile,WORLDLINEBOX_E2E_LOCALE:'zh-CN'})});
  try{
    const page=await app.firstWindow();await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('大肥鱼');
    await page.getByRole('button',{name:'稍后设置',exact:true}).click();
    const fixture=await page.evaluate(async()=>{
      const api=(Reflect.get(window,'worldlinebox') as {companionBot:WorldlineBoxBotApi}).companionBot;
      const response=await api.request({type:'state'}),room=response.snapshot!.conversations[0]!;
      return {roomId:room.id,companionId:room.memberIds.find(id=>id!=='user')!};
    });
    const memoryHome=await app.evaluate(async({app},input)=>{
      const path=process.getBuiltinModule('node:path'),fs=process.getBuiltinModule('node:fs/promises'),{createHash}=process.getBuiltinModule('node:crypto');
      if(path.resolve(app.getPath('userData'))!==path.resolve(input.profile))throw Error('Must use the isolated fixture profile');
      const require=process.getBuiltinModule('node:module').createRequire(path.join(app.getAppPath(),'package.json'));
      const Database=require('better-sqlite3') as {new(file:string):{prepare(sql:string):{run(...values:unknown[]):void;get(...values:unknown[]):unknown};close():void}};
      const root=path.join(input.profile,'companion-bot-v2'),db=new Database(path.join(root,'bot.sqlite'));
      let domain:string;
      try{
        domain=(db.prepare('SELECT domain_id FROM bot_conversations WHERE id=?').get(input.roomId) as {domain_id:string}).domain_id;
        db.prepare("INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at) VALUES('clear-ui','clear-event',?,'user','User','user','应被清空的旧聊天','sent','message','cleanup-ui',?)").run(input.roomId,new Date().toISOString());
      }finally{db.close();}
      const scope={companionId:input.companionId,conversationId:input.roomId,securityDomainId:domain};
      const memoryHome=path.join(root,'vcp-memory-v5',createHash('sha256').update(JSON.stringify([scope.companionId,scope.securityDomainId])).digest('hex'));
      await fs.mkdir(memoryHome,{recursive:true});await fs.writeFile(path.join(memoryHome,'worldlinebox-scope.json'),JSON.stringify(scope));await fs.writeFile(path.join(memoryHome,'old-diary.txt'),'应被清空的日记');
      await fs.mkdir(path.join(root,'workspaces','keep-dsh'),{recursive:true});await fs.writeFile(path.join(root,'workspaces','keep-dsh','KEEP.txt'),'DSH_WORKSPACE');
      return memoryHome;
    },{...fixture,profile});
    await page.reload();await page.locator('[data-application-module="companions"]').click();
    await page.getByRole('button',{name:'稍后设置',exact:true}).click();
    await expect(page.locator('.bot-transcript')).toContainText('应被清空的旧聊天');
    await page.locator('.bot-chat-header').getByRole('button',{name:'角色卡',exact:true}).click();
    const card=page.getByRole('dialog',{name:'角色卡'});
    await card.getByRole('button',{name:'资料与人格',exact:true}).click();
    await card.getByRole('button',{name:'基本资料',exact:true}).click();
    await card.getByRole('button',{name:'清空聊天与记忆',exact:true}).click();
    await expect(card.locator('.bot-data-clear-confirm')).toContainText('此操作无法撤销');
    const evidence=path.resolve('artifacts/companion-cleanup/ui');await mkdir(evidence,{recursive:true});
    await page.screenshot({path:path.join(evidence,'profile-clear-confirm.png')});
    await card.getByRole('button',{name:'取消',exact:true}).click();
    await expect(page.locator('.bot-transcript')).toContainText('应被清空的旧聊天');
    await card.getByRole('button',{name:'清空聊天与记忆',exact:true}).click();
    await card.getByRole('button',{name:'确认清空聊天与记忆',exact:true}).click();
    await expect(card.locator('.bot-data-clear-complete')).toHaveText('聊天、日记与记忆已清空',{timeout:30000});
    await expect(page.locator('.bot-transcript .bot-message')).toHaveCount(0);
    await expect(card.getByLabel('名字',{exact:true})).toHaveValue('大肥鱼');
    await expect(readFile(path.join(memoryHome,'old-diary.txt'))).rejects.toMatchObject({code:'ENOENT'});
    expect(await readFile(path.join(profile,'companion-bot-v2','workspaces','keep-dsh','KEEP.txt'),'utf8')).toBe('DSH_WORKSPACE');
    await page.screenshot({path:path.join(evidence,'profile-clear-complete.png')});
    await testInfo.attach('clear-complete',{path:path.join(evidence,'profile-clear-complete.png'),contentType:'image/png'});
    await card.getByRole('button',{name:'关闭',exact:true}).first().click();
    await expect(page.locator('.bot-error[role=alert]')).toHaveCount(0);
    await page.reload();await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-transcript .bot-message')).toHaveCount(0);
  }finally{await app.close();await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});
