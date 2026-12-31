/**
 * Offline design probe. Uses the Node standard library, a disposable SQLite
 * file and child processes speaking a small subset of ACP over stdio.
 * Run with Node >= 22.13. Optional --codex <absolute-path> performs only
 * initialize / initialized with the local Codex App Server in a clean home.
 * No model calls, product DB, existing conversations, or DSH modules.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { once } from 'node:events';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { mkdtempSync, realpathSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute, basename } from 'node:path';

const write = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
if (process.argv[2] === '--simulated-agent') {
  // No user-supplied command or file path is ever run by this fixture.
  let session, pending;
  for await (const line of createInterface({ input: process.stdin })) {
    const { method, params, id } = JSON.parse(line);
    if (method === 'initialize') write({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (method === 'session/new') {
      assert.equal(realpathSync(params.cwd), realpathSync(process.cwd()));
      assert.deepEqual(params.mcpServers, []);
      session = 'local-' + process.pid;
      write({ id, result: { sessionId: session } });
    } else if (method === 'session/prompt') {
      assert.equal(params.sessionId, session);
      pending = id;
      const prompt = params.prompt[0].text;
      if (prompt.startsWith('{')) {
        // A new child must be able to check the saved handoff without querying
        // the first child. Use only a fixed, disposable file in this fixture.
        const packet = JSON.parse(prompt);
        assert.deepEqual(Object.keys(packet).sort(),
          ['acceptance', 'artifact', 'goal', 'previous', 'remaining', 'step', 'topic']);
        assert.equal(packet.topic, 'A');
        assert.equal(packet.step, 'fix');
        assert.equal(packet.goal, 'Keep transparency');
        assert.equal(packet.acceptance, 'Preview passes');
        assert.equal(packet.remaining, 'Verify preview');
        assert.ok(Number.isInteger(packet.previous));
        assert.equal(packet.artifact, readFileSync('fixture.txt', 'utf8'));
      }
      write({ method: 'session/update', params: { sessionId: session, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'received ' + prompt }
      } } });
    } else if (method === 'fixture/finish') { // only this fixture uses the following control
      write({ id: pending, result: { stopReason: 'end_turn' } });
    } else if (method === 'session/cancel') {
      assert.equal(params.sessionId, session);
      write({ id: pending, result: { stopReason: 'cancelled' } });
    } else throw Error('Unknown fixture request');
  }
} else {
  await verify();
}

function connect(bin, args, root) {
  const env = { HOME: root, USERPROFILE: root, CODEX_HOME: join(root, 'codex-home'),
    APPDATA: root, LOCALAPPDATA: root, TMP: root, TEMP: root, TMPDIR: root, PATH: dirname(bin) };
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']) if (process.env[key]) env[key] = process.env[key];
  const proc = spawn(bin, args, { shell: false, cwd: root, env, windowsHide: true, stdio: ['pipe','pipe','pipe'] });
  const close = once(proc, 'close');
  const watchdog = setTimeout(() => proc.kill(), 12000);
  const send = obj => proc.stdin.write(JSON.stringify({jsonrpc:'2.0', ...obj}) + '\n');
  const reads = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  proc.stderr.resume();
  const read = async () => {
    const next = await reads.next();
    if (next.done) throw Error('Unexpected end of child output');
    return JSON.parse(next.value);
  };
  async function request(id, method, params) {
    send({ id, method, params });
    for (let n = 0; n < 32; n++) {
      const reply = await read();
      if (reply.id === id) {
        assert.ok(reply.result, 'No initialization result');
        return reply.result;
      }
    }
    throw Error('No matching response');
  }
  return { send, request, read, async dispose() {
    proc.stdin.end();
    try { const [code] = await close; assert.equal(code, 0); } finally { clearTimeout(watchdog); }
  }};
}

async function verify() {
  const { DatabaseSync } = await import('node:sqlite');
  const parent = realpathSync(tmpdir());
  const root = realpathSync(mkdtempSync(join(parent, 'wlb-topic-probe-')));
  const active = new Set();
  const dbName = join(root, 'jobs.sqlite');
  let db = new DatabaseSync(dbName);
  const get = (sql,...args) => db.prepare(sql).get(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const value=fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const state = key => get('SELECT * FROM steps WHERE id=?', key);
  const attempt = key => get('SELECT * FROM attempts WHERE id=?', key);
  function add(id, topic, lane, resource=null, role='work') {
    run('INSERT INTO steps(id,topic,lane,resource,role) VALUES (?,?,?,?,?)', id,topic,lane,resource,role);
  }
  function depends(id, parentId) {
    return tx(()=>{
      if (get(`WITH RECURSIVE lineage(id) AS (VALUES (?) UNION SELECT d.parent FROM deps d
        JOIN lineage l ON l.id=d.child) SELECT 1 FROM lineage WHERE id=?`,parentId,id)) return false;
      run('INSERT INTO deps VALUES (?,?)',id,parentId);
      return true;
    });
  }
  function admit(id, executor, token) {
    return tx(()=>{
      const prior=get('SELECT * FROM attempts WHERE token=?',token);
      if(prior) {assert.equal(prior.step,id);assert.equal(prior.executor,executor);return prior.id;}
      const step=state(id);
      if(!['ready','stopped'].includes(step.status)) return 'busy';
      if(get(`SELECT 1 FROM deps d JOIN steps s ON d.parent=s.id WHERE d.child=? AND s.status<>'verified'`,id)) return 'dependency';
      // 'uncertain' continues to own resources across a restart.
      const live="status IN ('running','uncertain')";
      if(get('SELECT 1 FROM steps WHERE '+live+' AND lane=?',step.lane))return 'lane';
      if(step.resource && get('SELECT 1 FROM steps WHERE '+live+' AND resource=?',step.resource))return 'resource';
      if(get('SELECT COUNT(*) AS n FROM steps WHERE '+live).n>=3 ||
         (step.role==='work' && get("SELECT COUNT(*) AS n FROM steps WHERE role='work' AND "+live).n>=2))return 'capacity';
      const num=run("INSERT INTO attempts(step,executor,token,previous,status) VALUES(?,?,?,?,'running')",id,executor,token,step.current).lastInsertRowid;
      run("UPDATE steps SET current=?,status='running' WHERE id=?",num,id);
      return num;
    });
  }
  function finish(n, status, receipt) {
    return tx(()=>{
      const a=attempt(n); const s=state(a.step);
      if(s.current!==n)return 'stale';
      if(a.receipt===receipt)return 'duplicate';
      if(!['running','uncertain'].includes(a.status))return 'inactive';
      assert.ok(['returned','stopped','uncertain'].includes(status));
      run('UPDATE attempts SET status=?,receipt=? WHERE id=?',status,receipt,n);
      run('UPDATE steps SET status=? WHERE id=?',status,a.step);
      return status;
    });
  }
  function verifyResult(id, num, ok, publish=false) {
    return tx(()=>{
      if(!ok||!run("UPDATE steps SET status='verified' WHERE id=? AND current=? AND status='returned'",id,num).changes)return false;
      if(publish) run("INSERT INTO outbox(attempt,topic) SELECT current,topic FROM steps WHERE id=?",id);
      return true;
    });
  }
  async function beginAgent(id) {
    const c=connect(process.execPath,[fileURLToPath(import.meta.url),'--simulated-agent'],root);
    active.add(c);
    assert.equal((await c.request(1,'initialize',{protocolVersion:1,clientCapabilities:{}})).protocolVersion,1);
    const { sessionId }=await c.request(2,'session/new',{cwd:root,mcpServers:[]});
    c.send({id:3,method:'session/prompt',params:{sessionId,prompt:[{type:'text',text:id}]}});
    const update=await c.read();
    assert.equal(update.params.sessionId,sessionId);
    assert.equal(update.params.update.content.text,'received '+id);
    return {sessionId,async end(cancel=false) {
      c.send({method:cancel?'session/cancel':'fixture/finish',params:{sessionId}});
      const reply=await c.read();
      assert.equal(reply.id,3);
      assert.equal(reply.result.stopReason,cancel?'cancelled':'end_turn');
      await c.dispose();active.delete(c);
    }};
  }
  try {
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE steps(id TEXT PRIMARY KEY,topic TEXT,lane TEXT,resource TEXT,role TEXT,status TEXT DEFAULT 'ready',current INTEGER);
      CREATE TABLE deps(child TEXT REFERENCES steps,parent TEXT REFERENCES steps,PRIMARY KEY(child,parent));
      CREATE TABLE attempts(id INTEGER PRIMARY KEY,step TEXT REFERENCES steps,executor TEXT,token TEXT UNIQUE,previous INTEGER,status TEXT,receipt TEXT);
      CREATE TABLE checkpoints(attempt INTEGER PRIMARY KEY REFERENCES attempts,
        goal TEXT,acceptance TEXT,remaining TEXT,artifact TEXT,privateNote TEXT,oldGrant TEXT);
      CREATE TABLE outbox(sequence INTEGER PRIMARY KEY,attempt INTEGER UNIQUE REFERENCES attempts,topic TEXT);
      CREATE TABLE scheduled(triggerKey TEXT PRIMARY KEY,topic TEXT);`);
    add('fix','A','A-edit','checkout');
    add('samples','A','A-read','test-copy');
    add('review','A','A-review');
    add('collision','B','B-edit','checkout');
    add('scan','B','B-scan');
    add('chat','C','C-dialog',null,'chat');
    add('next','C','C-dialog',null,'chat');
    assert.ok(depends('review','fix'));assert.ok(depends('review','samples'));assert.equal(depends('fix','review'),false);
    const a=admit('fix','mock-primary','p1'), b=admit('scan','mock-scan','p2');
    assert.equal(typeof a,'number');assert.equal(typeof b,'number');
    assert.equal(admit('fix','mock-primary','p1'),a);
    assert.equal(admit('review','qa','r0'),'dependency');
    assert.equal(admit('collision','alt','c0'),'resource');
    assert.equal(admit('samples','peer','s0'),'capacity');
    const [first,second]=await Promise.all([beginAgent('fix'),beginAgent('scan')]);
    const chat=admit('chat','owner','p3');
    assert.equal(typeof chat,'number');
    assert.equal(admit('next','owner','p4'),'lane');
    const third=await beginAgent('chat');
    assert.equal(new Set([first.sessionId,second.sessionId,third.sessionId]).size,3);
    await third.end();finish(chat,'returned','chat-reply');assert.ok(verifyResult('chat',chat,true,true));
    assert.deepEqual([state('fix').status,state('scan').status],['running','running']);
    console.log('PASS independent topics, two background jobs, reserved conversation slot, same-lane exclusion');
    console.log('PASS no duplicate dispatch, resource exclusion, blocked dependencies, cycle rejected');
    writeFileSync(join(root,'fixture.txt'),'partial change','utf8');
    run('INSERT INTO checkpoints VALUES (?,?,?,?,?,?,?)',a,'Keep transparency','Preview passes',
      'Verify preview',readFileSync(join(root,'fixture.txt'),'utf8'),'unrelated conversation','old permission');
    assert.equal(finish(a,'uncertain','transport-lost'),'uncertain');
    db.close();db=new DatabaseSync(dbName);
    assert.equal(admit('fix','mock-secondary','retry'),'busy');
    assert.equal(admit('collision','alt','c1'),'resource');
    await first.end(true);assert.equal(finish(a,'stopped','exit-confirmed'),'stopped');
    assert.equal(state('scan').status,'running');
    const again=admit('fix','mock-secondary','retry');
    assert.equal(attempt(again).previous,a);
    assert.equal(finish(a,'returned','late-success'),'stale');
    assert.equal(readFileSync(join(root,'fixture.txt'),'utf8'),'partial change');
    assert.equal(state('fix').current,again);
    console.log('PASS SQLite reopen, unknown outcome holds write lock, stopped prerequisite, handoff and stale result fence');
    const packet=get(`SELECT s.id AS step,s.topic,t.previous,c.goal,c.acceptance,c.remaining,c.artifact
      FROM attempts t JOIN steps s ON s.current=t.id JOIN checkpoints c ON c.attempt=t.previous
      JOIN attempts p ON p.id=t.previous AND p.step=t.step
      WHERE t.id=? AND p.status='stopped'`,again);
    assert.equal(packet.previous,a);
    const replacement=await beginAgent(JSON.stringify(packet));
    console.log('PASS replacement reads only handoff fields and verifies the saved file after the first worker exited');
    await second.end();finish(b,'returned','scan-list');assert.ok(verifyResult('scan',b,true,true));
    const sample=admit('samples','peer','s1');
    assert.equal(typeof sample,'number');
    const parallelSample=await beginAgent('samples');
    assert.notEqual(parallelSample.sessionId,replacement.sessionId);
    assert.equal(state('fix').status,'running');
    await parallelSample.end();
    finish(sample,'returned','samples');assert.ok(verifyResult('samples',sample,true));
    await replacement.end();finish(again,'returned','patched');
    assert.equal(finish(again,'returned','patched'),'duplicate');
    assert.equal(admit('review','qa','r1'),'dependency');
    assert.equal(verifyResult('fix',again,false),false);
    assert.equal(verifyResult('fix',again,true),true);
    const qa=admit('review','qa','r2');
    assert.equal(typeof qa,'number');finish(qa,'returned','checked');
    assert.ok(verifyResult('review',qa,true,true));assert.equal(verifyResult('review',qa,true,true),false);
    assert.deepEqual(db.prepare('SELECT topic FROM outbox ORDER BY sequence').all().map(r=>r.topic),['C','B','A']);
    assert.equal(get("SELECT topic FROM outbox WHERE attempt=?",b).topic,'B');
    assert.equal(get("SELECT topic FROM outbox WHERE attempt=?",qa).topic,'A');
    assert.equal(get("SELECT topic FROM outbox WHERE attempt=?",chat).topic,'C');
    console.log('PASS fan-out in one topic, verified join, idempotent receipt, original-topic publication');
    const trigger=()=>run("INSERT OR IGNORE INTO scheduled VALUES ('weekly:2026-12-30','D')").changes;
    assert.deepEqual([trigger(),trigger()],[1,0]);
    console.log('PASS schedule occurrence deduplication');
    if (process.argv[2]==='--codex') {
      const path=process.argv[3];
      assert.ok(path && isAbsolute(path) && /^codex(\.exe)?$/i.test(basename(path)));
      mkdirSync(join(root,'codex-home'));
      const real=connect(path,['app-server','--stdio'],root);
      active.add(real);
      const result=await real.request(10,'initialize',{clientInfo:{name:'wlb_design_probe',title:'WLB design probe',version:'0.1.0'},capabilities:{experimentalApi:false}});
      assert.equal(typeof result.userAgent,'string');
      real.send({method:'initialized',params:{}});
      await real.dispose();active.delete(real);
      console.log('PASS local Codex App Server initialized, no thread or turn started');
    }
  } finally {
    await Promise.allSettled([...active].map(c=>c.dispose()));
    if(db.isOpen)db.close();
    const resolved=realpathSync(root);
    assert.ok(resolved===root && dirname(resolved)===parent && basename(resolved).startsWith('wlb-topic-probe-'));
    rmSync(resolved,{recursive:true,force:true,maxRetries:5});
  }
}
