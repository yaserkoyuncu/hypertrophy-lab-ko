// Run with node --test. The page and its real handlers run with fake Google endpoints.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = file => readFileSync(join(__dirname, '..', file), 'utf8');
const html = source('index.html');
const script = html.split('<script>')[1].split('</script>')[0];
const clientId = 'test.apps.googleusercontent.com';
const scope = 'https://www.googleapis.com/auth/drive.file';
const key = 'hypertrophy-lab-drive-v1', sessionKey = 'hypertrophy-lab-drive-session-v1';
const account = {clientId, accountId:'user-1', accountEmail:'a@example.test', auto:true, sync:false};
const fields = 'Date,Meal,Description,Calories,Protein_g';
const storage = () => {
  const m = new Map();
  return {getItem:k=>m.get(k) ?? null, setItem:(k,v)=>m.set(k,v), removeItem:k=>m.delete(k)};
};

function page({linked=account, session=true, local=storage(), tab=storage(), online=true}={}) {
  const now = Date.now();
  let clock = now;
  const timers = new Map(), events = {}, requests = [], grants = [];
  const el = () => ({innerHTML:'', remove(){}, querySelector(){return null}});
  const dom = Object.fromEntries(['app','nav','driveNotice'].map(k=>[k,el()]));
  const listen = (name,fn) => (events[name] ??= []).push(fn);
  const api = {accountId:'user-1',kcal:350,deny:'', uploads:0};
  local.setItem(key, JSON.stringify(linked));
  if (session === true) tab.setItem(sessionKey,JSON.stringify({clientId,accountId:'user-1',token:'fixture-A',expiry:now+3600000}));
  const ctx = vm.createContext({
    Date: class extends Date {constructor(...args){super(...(args.length ? args : [clock]))} static now(){return clock}},
    localStorage:local, sessionStorage:tab, navigator:{onLine:online}, location:{protocol:'file:'},
    URLSearchParams, queueMicrotask, console, confirm:()=>true,
    document:{visibilityState:'visible',getElementById:id=>dom[id]||null, createElement:el,
      addEventListener:listen,head:{append(){}},body:{append(){}},querySelectorAll:()=>[]},
    window:{scrollTo(){}, addEventListener:listen},
    setTimeout(fn,ms){const id=Symbol();timers.set(id,{fn,at:clock+ms});return id},
    clearTimeout(id){timers.delete(id)},setInterval(){},
    google:{accounts:{oauth2:{
      initTokenClient(options){return {requestAccessToken(extra){grants.push({...options,...extra})}}},
      hasGrantedAllScopes:(r,s)=>r.scope===s, revoke(){}
    }}},
    async fetch(url,options={}) {
      const u = new URL(url);
      const path = u.pathname;
      requests.push([path, options.headers.Authorization]);
      if (api.deny && path.endsWith(api.deny)) return new Response('',{status:401});
      if (path.endsWith('/about')) return Response.json({user:{permissionId:api.accountId,emailAddress:'a@example.test'}});
      if (path.endsWith('/files/log/export')) return new Response(fields+'\n'+run('istanbulDay()')+',Lunch,Example meal,'+api.kcal+',28');
      if (path.startsWith('/upload/')) {api.uploads++;return Response.json({id:'backup'})}
      if (path.endsWith('/files')) {
        const q=u.searchParams.get('q')||'';
        const id=q.includes("'nutrition'")?'log':q.includes("'folder'")?'dir':null;
        return Response.json({files:id?[{id}]:[]});
      }
      throw Error('Unexpected request '+path);
    }
  });
  const run=code=>vm.runInContext(code,ctx);
  run(source('nutrition.js'));
  run(script);
  const view=()=>dom.driveNotice.innerHTML+dom.app.innerHTML;
  const visit=async()=>{run("go('Nutrition')");await new Promise(resolve=>setImmediate(resolve))};
  const advance=async ms=>{
    clock+=ms;
    for (const [id,t] of timers) if (clock>=t.at && timers.delete(id)) await t.fn();
    for (const fn of events.visibilitychange||[]) await fn();
    await new Promise(resolve=>setImmediate(resolve));
  };
  const grant=async(extra={})=>grants.at(-1).callback({scope,expires_in:3600,access_token:'fixture-B',...extra});
  return {run,view,visit,advance,grant,grants,requests,api,local,tab,ctx};
}

test('same-tab reload reuses valid access and never prompts on startup or resume', async()=>{
  const p=page();
  await p.advance(5000);
  await p.visit();
  assert.match(p.view(),/350 kcal/);
  assert.equal(p.grants.length,0);
  assert.equal(p.requests.at(-1)[1],'Bearer fixture-A');
});

test('expiry keeps the latest meal view read-only, with direct access to reconnect', async()=>{
  const p=page();
  await p.visit();
  await p.advance(3600000);
  assert.equal(p.tab.getItem(sessionKey),null);
  assert.equal(p.grants.length,0);
  assert.match(p.view(),/350 kcal/);
  assert.match(p.view(),/read.only/i);
  assert.match(p.view(),/onclick="connectDrive\(\)"/);
  assert.doesNotMatch(p.view(),/onchange="setMealDayIncomplete/);
});

test('a fresh app window uses the saved account and loads meals on successful reconnect',async()=>{
  const p=page({session:false});
  await p.visit();
  assert.match(p.view(),/onclick="connectDrive\(\)"/);
  p.run('connectDrive();connectDrive()');
  assert.equal(p.grants.length,1);
  const g=p.grants[0];
  assert.equal(g.login_hint,'a@example.test');
  assert.equal(g.prompt,'');
  assert.equal(g.scope,scope);
  assert.equal(g.include_granted_scopes,false);
  await p.grant();
  assert.match(p.view(),/350 kcal/);
  assert.doesNotMatch(p.view(),/read.only/i);
  assert.doesNotMatch(p.local.getItem(key),/fixture-B/);
  assert.equal(JSON.parse(p.tab.getItem(sessionKey)).token,'fixture-B');
});

test('a 401 during CSV export retains the prior view until reconnect fetches fresh data',async()=>{
  const p=page();
  await p.visit();
  p.api.deny='/export';
  await p.run('loadNutrition()');
  assert.equal(p.run('driveReady()'),false);
  assert.match(p.view(),/350 kcal/);
  assert.match(p.view(),/Reconnect/);
  p.api.deny='';p.api.kcal=460;
  p.run('connectDrive()');await p.grant();
  assert.match(p.view(),/460 kcal/);
  assert.doesNotMatch(p.view(),/350 kcal/);
});

test('wrong account cannot access data, chooser can retry with the linked account',async()=>{
  const p=page({session:false});
  await p.visit();
  p.api.accountId='user-2';
  p.run('connectDrive()');await p.grant();
  assert.equal(p.tab.getItem(sessionKey),null);
  assert.equal(p.requests.length,1);
  assert.match(p.view(),/different google account/i);
  assert.match(p.view(),/Choose account/i);
  p.api.accountId='user-1';
  p.run("connectDrive('',true)");
  assert.equal(p.grants.at(-1).prompt,'select_account');
  assert.equal(p.grants.at(-1).login_hint,undefined);
  await p.grant();
  assert.match(p.view(),/350 kcal/);
});

test('a paused backup can be resumed outside Settings, uploading only once',async()=>{
  const p=page({session:false});
  p.run('queueDriveBackup()');
  assert.equal(p.grants.length,0);
  assert.match(p.view(),/Backup pending/i);
  p.run('connectDrive()');await p.grant();
  assert.equal(p.api.uploads,1);
  assert.equal(JSON.parse(p.local.getItem(key)).pending,false);
  assert.doesNotMatch(p.view(),/Backup pending/i);
});

test('an offline or cancelled reconnect cannot trigger a later upload',async()=>{
  const p=page({session:false,online:false,linked:{...account,pending:true}});
  p.run('connectDrive()');
  assert.equal(p.grants.length,0);
  assert.match(p.view(),/offline/i);
  p.ctx.navigator.onLine=true;
  p.run('connectDrive();cancelDriveAuth()');
  await p.grant();
  assert.equal(p.api.uploads,0);
  assert.equal(p.tab.getItem(sessionKey),null);
  assert.equal(JSON.parse(p.local.getItem(key)).pending,true);
});

test('a rejected renewal does not discard the existing valid session',async()=>{
  const p=page();
  p.run('connectDrive()');
  await p.grant({error:'access_denied'});
  assert.equal(p.run('driveReady()'),true);
  assert.equal(JSON.parse(p.tab.getItem(sessionKey)).token,'fixture-A');
});

test('disconnect removes the session and meals and does not silently reconnect',async()=>{
  const p=page();
  await p.visit();
  p.run('disconnectDrive()');
  await p.visit();
  assert.equal(p.tab.getItem(sessionKey),null);
  assert.doesNotMatch(p.view(),/350 kcal/);
  assert.equal(p.run('mealLog.rows.length'),0);
  assert.equal(p.grants.length,0);
});

test('manual backup and manual sync can each reconnect and complete on a single tap', async()=>{
  for (const action of ['backupToDrive','syncNow']) {
    const p=page({session:false});
    p.run("go('Settings')");
    await p.run(action+'()');
    assert.equal(p.grants.length,1);
    assert.equal(p.api.uploads,0);
    await p.grant();
    assert.equal(p.api.uploads,1);
    assert.ok(p.run(action==='syncNow'?'!!syncLoad().last':'!!cloud.last'));
  }
});

test('an expired or missing lifetime never creates a replacement session', async()=>{
  for(const expires_in of [0,'invalid',undefined]) {
    const p=page({session:false});
    p.run('connectDrive()');
    await p.grant({expires_in});
    assert.equal(p.run('driveReady()'),false);
    assert.equal(p.tab.getItem(sessionKey),null);
  }
});

test('a pending backup stays local while a workout is active',async()=>{
  const p=page({linked:{...account,pending:true},session:false});
  p.run('db.active={exercises:[]};connectDrive()');
  await p.grant();
  assert.equal(p.api.uploads,0);
  assert.equal(JSON.parse(p.local.getItem(key)).pending,true);
});

test('authorization with missing Drive scope or a blocked popup has an in-place retry',async()=>{
  const p=page({session:false});
  await p.visit();
  p.run('connectDrive()');
  p.grants[0].error_callback({type:'popup_failed_to_open'});
  assert.match(p.view(),/pop.?up/i);
  p.run('connectDrive()');
  await p.grant({scope:''});
  assert.equal(p.requests.length,0);
  assert.equal(p.run('driveReady()'),false);
  assert.match(p.view(),/permission/i);
});

test('first connection still requires an explicit account selection',async()=>{
  const p=page({session:false,linked:{clientId,sync:false}});
  p.run('connectDrive()');
  assert.equal(p.grants[0].prompt,'select_account');
  assert.equal(p.grants[0].login_hint,undefined);
  await p.grant();
  assert.equal(p.run('driveReady()'),true);
});

test('a 401 for an old token does not log out a renewed session',async()=>{
  const p=page();
  await p.visit();
  let finish;
  const fetch=p.ctx.fetch;
  p.ctx.fetch=(url,opts)=>url.includes('/export?')?new Promise(resolve=>{finish=resolve}):fetch(url,opts);
  const refresh=p.run('loadNutrition()');
  await new Promise(resolve=>setImmediate(resolve));
  p.run("go('Train');connectDrive()");
  await p.grant();
  finish(new Response('',{status:401}));
  await refresh;
  assert.equal(p.run('driveReady()'),true);
  assert.equal(JSON.parse(p.tab.getItem(sessionKey)).token,'fixture-B');
});

test('a sync 401 leaves the reconnect control usable after sync finishes',async()=>{
  const p=page({linked:{...account,sync:true}});
  p.api.deny='/files';
  await p.run('syncTick()');
  assert.equal(p.tab.getItem(sessionKey),null);
  assert.match(p.view(),/onclick="connectDrive\(\)"/);
  assert.doesNotMatch(p.view(),/disabled\s+onclick="connectDrive\(\)"/);
  assert.equal(p.grants.length,0);
});

test('a delayed callback cannot attach a new account after the sign-in timeout',async()=>{
  const p=page({session:false});
  p.run("connectDrive()");
  await p.advance(91000);
  await p.grant();
  assert.equal(p.requests.length,0);
  assert.equal(p.run('driveReady()'),false);
  assert.match(p.view(),/timed out/i);
});

test('returning to a previously hidden tab after expiry keeps the active workout intact',async()=>{
  const p=page();
  p.run('db.active={exercises:[{sets:[{done:true,kg:74,reps:8}]}]}');
  const before=p.run('JSON.stringify(db.active)');
  await p.advance(3600000);
  p.run('connectDrive()');
  await p.grant();
  assert.equal(p.run('JSON.stringify(db.active)'),before);
  assert.equal(p.api.uploads,0);
});

test('a stale session for a different OAuth client is discarded',async()=>{
  const p=page({linked:{...account,clientId:'different.apps.googleusercontent.com'}});
  await p.visit();
  assert.equal(p.tab.getItem(sessionKey),null);
  assert.equal(p.requests.length,0);
});

test('fresh access resumes a pending backup even when requested from Nutrition',async()=>{
  const p=page({session:false,linked:{...account,pending:true}});
  await p.visit();
  p.run('connectDrive()');
  await p.grant();
  assert.match(p.view(),/350 kcal/);
  assert.equal(p.api.uploads,1);
  assert.equal(JSON.parse(p.local.getItem(key)).pending,false);
});

test('using Reconnect from the rendered Nutrition screen bypasses Settings',async()=>{
  const p=page({session:false});
  await p.visit();
  const button=p.view().match(/<button [^>]*onclick="([^"]+)">Reconnect Drive<\/button>/);
  assert.ok(button,'Missing reconnect button');
  p.run(button[1]);
  await p.grant();
  assert.match(p.view(),/350 kcal/);
  assert.match(p.view(),/onchange="setMealDayIncomplete/);
});

test('the first manual backup lookup resumes without creating a new backup',async()=>{
  const p=page({session:false});
  p.run("go('Settings')");
  const button=p.view().match(/<button [^>]*onclick="([^"]+)">Reconnect &amp; find backups<\/button>/);
  assert.ok(button);
  p.run(button[1]);
  await p.grant();
  assert.equal(p.run('driveListLoaded'),true);
  assert.equal(p.api.uploads,0);
});

test('a renewed session survives the next reload in the same tab', async()=>{
  const tab=storage();
  const first=page({tab,session:false});
  first.run('connectDrive()');
  await first.grant();
  const second=page({tab,session:false,local:first.local});
  await second.visit();
  assert.match(second.view(),/350 kcal/);
  assert.equal(second.grants.length,0);
  assert.equal(second.requests[0][1],'Bearer fixture-B');
});
