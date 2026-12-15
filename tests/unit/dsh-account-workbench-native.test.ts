import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import { revealWorkbenchLogin } from '../../src/main/dsh/workbench-browser';

const program = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM;
const chromiumPath = process.env.WORLDLINEBOX_WORKBENCH_CHROMIUM;
it.runIf(!!program && !!chromiumPath)('reaches the real DSH Web account service in an isolated world without submitting an authorization', async () => {
  const bridge = await mkdtemp(path.join(tmpdir(), 'wlb-login-client-'));
  if (path.dirname(bridge) !== path.resolve(tmpdir()) || !path.basename(bridge).startsWith('wlb-login-client-')) throw Error('Unexpected test path');
  try {
    // Keep the installed workbench and Cordis registry. Stub only the final
    // sign-in call so this acceptance test cannot create an OAuth request.
    await cp(path.resolve('resources/dsh-bridge'),bridge,{recursive:true});
    const file = path.join(bridge,'client.js');
    const source = await readFile(file,'utf8');
    expect(source).toContain('service.open();');
    await writeFile(file,source.replace('service.open();',
      "document.documentElement.dataset.accountEntry = typeof service.open;"));
    const native = await createBotNativeHost(program!,{bridgePackagePath:bridge});
    try {
      const client = await native.instances.ensureHost(native.instance.id);
      expect(await client.request('/account/status',{})).toEqual({status:'signed-out'});
      const {chromium} = await import('playwright');
      const browser = await chromium.launch({executablePath:chromiumPath});
      try {
        const page = await browser.newPage();
        const url = new URL(native.instances.getUrl(native.instance.id)!);
        await page.goto(url.href);
        const devtools = await page.context().newCDPSession(page);
        const {frameTree} = await devtools.send('Page.getFrameTree');
        const {executionContextId} = await devtools.send('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'login-fixture'});
        const contents = {
          getURL:()=>page.url(),
          executeJavaScriptInIsolatedWorld:async (_:number,scripts:Electron.WebSource[]) => {
            const {result} = await devtools.send('Runtime.evaluate',{expression:scripts[0]!.code,contextId:executionContextId,returnByValue:true,userGesture:true});
            return result.value;
          },
        };
        expect(await revealWorkbenchLogin(contents,url.origin,AbortSignal.timeout(15000))).toBe(true);
        expect(await page.locator('html').getAttribute('data-account-entry')).toBe('function');
      } finally { await browser.close(); }
    } finally { await native.close(); }
  } finally {
    await rm(bridge,{recursive:true,force:true});
  }
},120000);
