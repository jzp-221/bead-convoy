import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {GameEngine} from '../dist/engine.js';
import {LEVELS} from '../dist/levels.js';

const flags={};
for(let i=2;i<process.argv.length;i++){
  const key=process.argv[i];
  if(key==='--help'){console.log('node scripts/e2-persistence-qa.mjs [--file dist/single.html] [--url https://bead-convoy-1103.jiazepin.chatgpt.site/] [--target local|published|both] [--out path]');process.exit(0);}
  if(!['--file','--url','--out','--target'].includes(key)||!process.argv[i+1])throw Error('Invalid option '+key);
  flags[key]=process.argv[++i];
}
const file=resolve(flags['--file']||'dist/single.html');
const live=flags['--url']||'https://bead-convoy-1103.jiazepin.chatgpt.site/';
const out=resolve(flags['--out']||'../../outputs/猫掌柜-E.2/验收/存档');
const targetGroup=flags['--target']||'both';if(!['local','published','both'].includes(targetGroup))throw Error('--target must be local, published or both');
const STORAGE='catshop-desk-c-v2',sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=value=>createHash('sha256').update(value).digest('hex');
const READY="document.readyState==='complete'&&document.querySelectorAll('#queue>button').length===4&&typeof __catshopQA?.snapshot==='function'";

// Every cell, queue, capacity, dispatch and removal is produced by the real
// engine. Stop before the final removal; no won/completed/pasted injection.
function nearWin(){
  const game=new GameEngine({grid:LEVELS[0].rows.map(row=>[...row].map(color=>color==='.'?null:color)),lanes:4,slots:5,maxCapacity:28,seed:7});
  const actions=[];
  outer:for(const lane of game.solution){
    const sent=game.dispatch(lane);assert.equal(sent.ok,true);actions.push({type:'dispatch',lane,carId:sent.car.id});
    for(let n=0;n<2000;n++){
      if(game.state.remaining===1)break outer;
      const tick=game.tick(1);if(!tick.removed.length)break;
      const person=tick.removed[0];actions.push({type:'tick',x:person.x,y:person.y,color:person.color,carId:person.carId});
    }
  }
  assert.equal(game.state.remaining,1);assert.equal(game.state.status,'playing');
  assert.equal(game.state.queues.flat().length,0);assert.equal(game.state.slots.filter(Boolean).length,1);
  assert.equal(game.state.slots.filter(Boolean)[0].remaining,1);
  return{snapshot:game.snapshot(),actions};
}
const fixture=nearWin();
const seed={version:2,currentLevel:0,settings:{speed:1,vibration:false,sound:false,volume:.35},levels:{0:{snapshot:fixture.snapshot,elapsed:240,history:[]}},stickers:{},noteDismissed:true};

class CDP{
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=[];ws.addEventListener('message',event=>{
    const message=JSON.parse(event.data);if(!message.id){this.events.push(message);return;}
    const pending=this.pending.get(message.id);if(!pending)return;clearTimeout(pending.timer);this.pending.delete(message.id);
    message.error?pending.reject(Error(JSON.stringify(message.error))):pending.resolve(message.result);
  });}
  static async open(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP open timeout')),10000);ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});ws.addEventListener('error',error=>{clearTimeout(timer);reject(error);},{once:true});});return new CDP(ws);}
  send(method,params={},timeout=20000){const id=++this.next;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(method+' timeout'));},timeout);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const result=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result.value;}
  close(){for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(Error('CDP closed'));}this.pending.clear();this.ws.close();}
}
async function wait(c,expression,timeout=18000){const start=Date.now();while(Date.now()-start<timeout){const value=await c.eval(expression);if(value)return value;await sleep(35);}throw Error('Timed out: '+expression);}
async function front(c){await c.send('Target.activateTarget',{targetId:c.targetId});await c.send('Page.bringToFront');await wait(c,"!document.hidden&&document.visibilityState==='visible'",3500);}
async function click(c,selector){
  if(await c.eval('document.hidden'))await front(c);
  await wait(c,`(()=>{const node=document.querySelector(${JSON.stringify(selector)});return node&&!node.disabled&&node.getBoundingClientRect().width>0;})()`);
  const point=await c.eval(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await c.send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
}
const observer=`(()=>{
  globalThis.__e2SaveQA={inputs:[],startup:null};
  document.addEventListener('click',event=>{const target=event.target.closest?.('button');if(target)__e2SaveQA.inputs.push({at:performance.now(),trusted:event.isTrusted,id:target.id,action:target.dataset.action,level:target.dataset.level,replay:target.dataset.replay});},{capture:true,passive:true});
  document.addEventListener('DOMContentLoaded',()=>{
    __e2SaveQA.startup={at:performance.now(),seedApplied:globalThis.__e2SeedApplied===true,qa:globalThis.__catshopQA?.snapshot()||null,storage:localStorage.getItem(${JSON.stringify(STORAGE)})};
  },{once:true});
})();`;
async function state(c){return c.eval(`(()=>{
  const raw=localStorage.getItem(${JSON.stringify(STORAGE)}),stored=JSON.parse(raw||'null');
  return{url:location.href,at:performance.now(),origin:performance.timeOrigin,raw,stored,qa:__catshopQA.snapshot(),events:__catshopQA.events(),
    album:document.getElementById('album-label').textContent,albumCount:document.querySelector('.album-count')?.textContent||null,
    pastedCards:document.querySelectorAll('.album-sticker.pasted').length,title:document.querySelector('.tray-title').textContent,
    overlay:!document.getElementById('overlay').hidden,modalTitle:document.querySelector('#modal h1')?.textContent||null,
    seedApplied:globalThis.__e2SeedApplied===true,startup:__e2SaveQA.startup,inputs:structuredClone(__e2SaveQA.inputs),
    serviceWorker:navigator.serviceWorker?.controller?.scriptURL||null,viewport:{width:innerWidth,scrollWidth:document.documentElement.scrollWidth}};
})()`);}
async function checkpoint(c,result,label){
  const current=await state(c),name=result.kind+'-'+label;
  await writeFile(join(out,name+'.storage.json'),current.raw||'null');
  const{raw,...summary}=current;summary.storageSha256=hash(raw||'null');result.checkpoints[label]=summary;
  await writeFile(join(out,result.kind+'-checkpoints.json'),JSON.stringify(result.checkpoints,null,2)+'\n');
  return current;
}
function pasted(current){assert.equal(current.stored.stickers[0]?.completed,true);assert.equal(current.stored.stickers[0]?.pasted,true);assert.match(current.album,/1\s*\/\s*3/);assert.equal(Object.values(current.stored.stickers).filter(sticker=>sticker.pasted).length,1);}
async function shot(c,result,label){const name=result.kind+'-'+label+'.png';const{data}=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(data,'base64'));result.screenshots.push(name);return name;}
async function reload(c){const origin=await c.eval('performance.timeOrigin');await c.send('Page.reload');await front(c);await wait(c,`performance.timeOrigin!==${origin}&&(${READY})`);assert.equal(await c.eval('globalThis.__e2SeedApplied===true'),false,'the one-shot near-win fixture is not re-applied on refresh');}
async function showAlbum(c){
  if(await c.eval("!document.getElementById('overlay').hidden")){
    if(await c.eval("!!document.querySelector('#modal [data-action=album]')"))await click(c,'#modal [data-action=album]');
  }else await click(c,'#album');
  await wait(c,"!!document.querySelector('.album-sticker.pasted[data-sticker=\"0\"]')&&document.querySelector('.album-count').textContent.includes('1 / 3')");
}
async function closePaper(c){if(await c.eval("!document.getElementById('overlay').hidden"))await click(c,'#modal [data-action=resume]');await wait(c,"document.getElementById('overlay').hidden");}

async function run(kind,url){
  const result={kind,url,status:'RUNNING',checkpoints:{},screenshots:[],cases:[],seedWrites:1,seedHookRemoved:false};
  const profile=await mkdtemp(join(tmpdir(),'catshop-e2-save-'+kind+'-'));
  const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
    '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=390,844','about:blank'],{stdio:['ignore','ignore','pipe']});
  let log='',c;chrome.stderr.on('data',buffer=>log+=buffer);const deadline=setTimeout(()=>chrome.kill('SIGKILL'),90000);
  try{
    let port;for(let i=0;i<150;i++){if(chrome.exitCode!==null)throw Error(log.slice(-1000));try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}}
    assert.ok(port,'temporary private Chrome profile started');
    const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();c=await CDP.open(target.webSocketDebuggerUrl);c.targetId=target.id;
    await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await c.send('Page.addScriptToEvaluateOnNewDocument',{source:observer});
    const hook=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`globalThis.__e2SeedApplied=true;localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(seed))});`});
    const address=new URL(url);address.searchParams.set('qa','1');await c.send('Page.navigate',{url:address.href});await front(c);await wait(c,READY);
    await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:hook.identifier});result.seedHookRemoved=true;
    const startup=await checkpoint(c,result,'startup-near-win');
    assert.equal(startup.startup.qa.remaining,1);assert.equal(startup.startup.qa.status,'playing');assert.deepEqual(JSON.parse(startup.startup.storage).stickers,{});
    await wait(c,"!!document.querySelector('[data-action=\"paste-current\"]')&&__catshopQA.snapshot().status==='won'&&__catshopQA.snapshot().fxCount===0");
    const won=await checkpoint(c,result,'real-win-before-paste');assert.equal(won.stored.stickers[0].pasted,false);assert.match(won.album,/0\s*\/\s*3/);
    assert.equal(won.events.filter(event=>event.type==='launch').length,1);assert.equal(won.events.filter(event=>event.type==='arrival').length,1);
    await click(c,'[data-action="paste-current"]');
    const immediate=await checkpoint(c,result,'ui-paste-immediate');pasted(immediate);assert.ok(immediate.inputs.some(input=>input.trusted&&input.action==='paste-current'));
    await wait(c,"!!document.querySelector('.album-sticker.pasted[data-sticker=\"0\"]')");await checkpoint(c,result,'ui-paste-animation-finished');
    await reload(c);pasted(await checkpoint(c,result,'after-first-reload'));await showAlbum(c);await shot(c,result,'01-reload-album-1of3');
    result.cases.push({path:'Real final arrival → win → trusted UI paste → reload',status:'PASS'});

    await click(c,'#modal [data-action="postcards"]');await click(c,'#modal [data-level="1"]');await wait(c,"document.querySelector('.tray-title').textContent.includes('02')&&document.getElementById('overlay').hidden");
    const second=await checkpoint(c,result,'switched-to-02');pasted(second);assert.equal(second.stored.currentLevel,1);
    await click(c,'#postcards');await click(c,'#modal [data-level="0"]');
    await wait(c,"!!document.querySelector('#modal [data-replay=\"0\"]')");pasted(await checkpoint(c,result,'return-01-confirmation'));
    await click(c,'#modal [data-replay="0"]');await wait(c,"document.querySelector('.tray-title').textContent.includes('01')&&document.getElementById('overlay').hidden");
    const returned=await checkpoint(c,result,'returned-to-01');pasted(returned);assert.equal(returned.stored.currentLevel,0);
    await reload(c);pasted(await checkpoint(c,result,'return-01-after-reload'));await showAlbum(c);await shot(c,result,'02-switch-return-album-1of3');
    result.cases.push({path:'Reload → select02 → select01/replay confirmation → reload',status:'PASS'});

    await closePaper(c);await click(c,'#restart');await click(c,'#modal [data-action="restart-confirm"]');await wait(c,"document.getElementById('overlay').hidden");
    const restarted=await checkpoint(c,result,'new-paper-confirmed');pasted(restarted);assert.equal(restarted.stored.levels[0].snapshot.state.remaining,1216);assert.equal(restarted.stored.levels[0].snapshot.state.moves,0);
    await reload(c);pasted(await checkpoint(c,result,'new-paper-after-reload'));await showAlbum(c);await shot(c,result,'03-new-paper-reload-album-1of3');
    result.cases.push({path:'Reload → new-paper UI request/confirm → reload',status:'PASS'});
    const last=await checkpoint(c,result,'final');pasted(last);assert.ok(last.inputs.every(input=>input.trusted));
    result.executedAssets=[];
    for(const event of c.events.filter(event=>event.method==='Network.responseReceived'&&/(?:game|engine|levels)\.js(?:\?|$)/.test(event.params.response.url))){
      if(result.executedAssets.some(asset=>asset.url===event.params.response.url))continue;
      try{const body=await c.send('Network.getResponseBody',{requestId:event.params.requestId});const bytes=Buffer.from(body.body,body.base64Encoded?'base64':'utf8');result.executedAssets.push({url:event.params.response.url,status:event.params.response.status,fromServiceWorker:event.params.response.fromServiceWorker,bytes:bytes.length,sha256:hash(bytes)});}catch(error){result.executedAssets.push({url:event.params.response.url,error:String(error)});}
    }
    result.errors=c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails);assert.equal(result.errors.length,0);result.status='PASS';
  }catch(error){result.status='FAILED';result.error=error.stack;try{if(c){await checkpoint(c,result,'failure');await shot(c,result,'failure');result.errors=c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails);}}catch{}}
  finally{
    clearTimeout(deadline);c?.close();if(chrome.exitCode===null){const exited=new Promise(resolve=>chrome.once('exit',resolve));chrome.kill('SIGTERM');await Promise.race([exited,sleep(2000)]);if(chrome.exitCode===null){chrome.kill('SIGKILL');await Promise.race([exited,sleep(1500)]);}}
    try{await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150});result.temporaryProfileRemoved=true;}catch(error){result.cleanupWarning=String(error);result.temporaryProfileRemoved=false;}
    await writeFile(join(out,kind+'-result.json'),JSON.stringify(result,null,2)+'\n');
  }
  console.log(JSON.stringify({kind,status:result.status,cases:result.cases,error:result.error}));return result;
}

await mkdir(out,{recursive:true});await writeFile(join(out,'legal-near-win-fixture.json'),JSON.stringify({method:'Real GameEngine solution dispatch/tick replay, stopped with one person; stickers empty. The browser must collect the final person and the actual user paste action sets pasted.',...fixture,campaign:seed},null,2)+'\n');
const bytes=await readFile(file),report={startedAt:new Date().toISOString(),source:'Current candidate under P0 persistence review; no source mutation or deployment',targetGroup,file,bytes:bytes.length,sha256:hash(bytes),fixture:{remaining:fixture.snapshot.state.remaining,moves:fixture.snapshot.state.moves,actions:fixture.actions.length,sha256:hash(JSON.stringify(fixture.snapshot)),stickers:{}},
  method:'A separate new temporary Chrome profile for each selected local-file or original published-HTTPS target. One-shot legal remaining=1 fixture is removed before any UI paste; stickers start empty, real last-person arrival wins, trusted CDP mouse click pastes. All reloads run without the seed hook. No user profile/storage touched; no pasted=true injection.',runs:[],status:'RUNNING'};
try{for(const[kind,url]of[['local',pathToFileURL(file).href],['published',live]]){if(targetGroup!=='both'&&targetGroup!==kind)continue;report.runs.push(await run(kind,url));await writeFile(join(out,'persistence-report.json'),JSON.stringify(report,null,2)+'\n');}report.status=report.runs.every(run=>run.status==='PASS')?(targetGroup==='both'?'CURRENT_LOCAL_AND_PUBLISHED_REAL_UI_PERSISTENCE_PASS':targetGroup.toUpperCase()+'_REAL_UI_PERSISTENCE_PASS'):'FAILED';if(report.status==='FAILED')process.exitCode=1;}
catch(error){report.status='ERROR';report.error=error.stack;process.exitCode=1;}
finally{report.finishedAt=new Date().toISOString();await writeFile(join(out,'persistence-report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,report:join(out,'persistence-report.json')}));}
