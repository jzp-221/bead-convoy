import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {GameEngine} from '../dist/engine.js';
import {LEVELS} from '../dist/levels.js';

const flags={};
for(let i=2;i<process.argv.length;i++){
  const key=process.argv[i];
  if(key==='--live')flags[key]=true;
  else if(['--url','--out'].includes(key))flags[key]=process.argv[++i];
  else throw Error('Unknown option: '+key);
}
const out=resolve(flags['--out']||join(tmpdir(),'catshop-c3-persistence-qa'));
const origin=flags['--url']||'http://127.0.0.1:4194/';
if(flags['--live'])assert.equal(new URL(origin).protocol,'https:');
await mkdir(out,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'catshop-c3-persistence-chrome-'));
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
  '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions',
  '--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=390,844','about:blank',
],{stdio:['ignore','ignore','pipe']});
let chromeLog='';chrome.stderr.on('data',b=>chromeLog+=b);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
class CDP{
  constructor(ws,id){this.ws=ws;this.id=id;this.next=0;this.pending=new Map();this.events=[];ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else this.events.push(m);});}
  static async open(url,id){const ws=new WebSocket(url);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});return new CDP(ws,id);}
  send(method,params={}){const id=++this.next;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
}
let port;const clients=[];
for(let n=0;n<100;n++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}}
if(!port){chrome.kill('SIGTERM');throw Error('Chrome did not start: '+chromeLog.slice(-1000));}
async function wait(c,expression,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await c.eval(expression))return;await sleep(80);}throw Error('Timed out: '+expression);}
const ready="document.readyState==='complete'&&document.querySelectorAll('#queue button').length===4";
async function page(url,fixture){
  const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();
  const c=await CDP.open(target.webSocketDebuggerUrl,target.id);clients.push(c);
  await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  let seed;
  if(fixture)seed=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.removeItem('catshop-desk-b-v1');localStorage.setItem('catshop-desk-c-v2',${JSON.stringify(JSON.stringify(fixture))});`});
  await c.send('Page.navigate',{url});await c.send('Page.bringToFront');await wait(c,ready);
  if(seed)await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:seed.identifier});
  return c;
}
async function close(c){if(c.closed)return;await c.send('Page.navigate',{url:'about:blank'});c.ws.close();c.closed=true;await fetch(`http://127.0.0.1:${port}/json/close/${c.id}`);}
async function reload(c){const before=await c.eval('performance.timeOrigin');await c.send('Page.reload');await wait(c,`performance.timeOrigin!==${before}&&(${ready})`);}
async function click(c,selector){await wait(c,`!!document.querySelector(${JSON.stringify(selector)})`);await c.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);}
async function shot(c,name){await c.eval('document.fonts.ready');const r=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(r.data,'base64'));return name;}
async function state(c){return c.eval(`({album:document.querySelector('#album-label').textContent,modal:document.querySelector('#modal').textContent,stored:JSON.parse(localStorage.getItem('catshop-desk-c-v2')),canvas:document.querySelectorAll('#board-canvas').length,uses:document.querySelectorAll('#board use').length,width:innerWidth,scrollWidth:document.documentElement.scrollWidth,HUD:document.querySelector('#phone-fps')?.textContent||null})`);}
function pasted(s){assert.equal(s.stored.stickers[0]?.pasted,true);assert.equal(s.album,'画册 1/3');assert.equal(s.canvas,1);assert.equal(s.uses,0);assert.ok(s.scrollWidth<=s.width);}
const won=new GameEngine({grid:LEVELS[0].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:7});
for(const lane of won.solution){assert.equal(won.dispatch(lane).ok,true);while(won.tick(100).removed.length){}}
assert.equal(won.state.status,'won');
const seed={version:2,currentLevel:0,settings:{speed:1,vibration:false,sound:false,volume:.35},levels:{0:{snapshot:won.snapshot(),elapsed:200,history:[]}},stickers:{0:{completed:true,pasted:false,stats:{beads:won.state.collected,moves:won.state.moves,elapsed:200},earnedAt:'2026-11-04T00:00:00.000Z'}},noteDismissed:true};
const report={version:'C.3',url:origin,mode:flags['--live']?'published HTTPS':'local HTTP',environment:'Installed Chrome headless; fresh isolated temporary profile; desktop viewport emulation, not an iPhone',provenance:'Synthetic won snapshot generated by the actual GameEngine reference solution (104 dispatches, 1216 beads). Main fixture starts pasted:false. Paste, reload, postcard navigation and restart use real UI/DOM handlers. Additional flags-only fixture intentionally seeds pasted:true to test normalization. No user browser profile/storage touched.',cases:[],pending:['iPhone FPS and 10-minute physical-device QA','native sharing','subjective sound'],status:'RUNNING'};
try{
  report.localAssets={};for(const file of ['dist/game.js','dist/single.html']){const bytes=await readFile(resolve(file));report.localAssets[file]={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};}
  const c=await page(origin,structuredClone(seed));
  await wait(c,"!!document.querySelector('[data-action=\"paste-current\"]')");
  const before=await state(c);assert.equal(before.stored.stickers[0].pasted,false);assert.equal(before.album,'画册 0/3');
  await click(c,'[data-action="paste-current"]');
  const immediate=await state(c);pasted(immediate);
  await wait(c,"!!document.querySelector('[data-sticker=\"0\"].pasted')");
  const afterPaste=await state(c);pasted(afterPaste);
  await reload(c);const afterReload=await state(c);pasted(afterReload);
  await click(c,'[data-action="album"]');await wait(c,"!!document.querySelector('[data-sticker=\"0\"].pasted')");
  const afterReloadShot=await shot(c,'c3-after-reload.png');
  await click(c,'[data-action="postcards"]');await click(c,'[data-level="1"]');
  await wait(c,"document.querySelector('.tray-title').textContent.includes('02')");
  const switched=await state(c);pasted(switched);assert.equal(switched.stored.currentLevel,1);
  await click(c,'#postcards');await click(c,'[data-level="0"]');await click(c,'[data-replay="0"]');
  await wait(c,"document.querySelector('.tray-title').textContent.includes('01')");
  const returned=await state(c);pasted(returned);assert.equal(returned.stored.currentLevel,0);
  await click(c,'#album');const afterSwitchShot=await shot(c,'c3-after-switch-return.png');
  await click(c,'[data-action="resume"]');await click(c,'#restart');await click(c,'[data-action="restart-confirm"]');
  const restarted=await state(c);pasted(restarted);assert.equal(restarted.stored.levels[0].snapshot.state.remaining,1216);
  await reload(c);const restartReload=await state(c);pasted(restartReload);
  await click(c,'#album');const afterRestartShot=await shot(c,'c3-after-restart-reload.png');
  report.cases.push({name:'UI paste -> reload -> switch/return -> restart/reload',status:'PASS',before,immediate,afterPaste,afterReload,switched,returned,restarted,restartReload,screenshots:[afterReloadShot,afterSwitchShot,afterRestartShot]});
  report.servedGame=await c.eval(`fetch(new URL('game.js',location.href)).then(async r=>{const b=await r.arrayBuffer();const hash=await crypto.subtle.digest('SHA-256',b);return{status:r.status,bytes:b.byteLength,sha256:[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')};})`);
  assert.equal(report.servedGame.status,200);assert.equal(report.servedGame.sha256,report.localAssets['dist/game.js'].sha256);
  await close(c);
  const flagsOnly=structuredClone(seed);flagsOnly.stickers[0]={completed:true,pasted:true};
  const f=await page(origin,flagsOnly);const startup=await state(f);pasted(startup);await reload(f);const flagsReload=await state(f);pasted(flagsReload);
  report.cases.push({name:'flags-only completed+pasted startup and reload',status:'PASS',startup,afterReload:flagsReload});await close(f);
  const a=await page(origin,structuredClone(seed));const b=await page(origin);
  assert.equal((await state(a)).stored.stickers[0].pasted,false);
  await a.send('Page.bringToFront');await click(a,'[data-action="paste-current"]');pasted(await state(a));
  // B retains its old in-memory unpasted sticker; actual pagehide invokes its real save handler.
  await close(b);await reload(a);const afterStaleSave=await state(a);pasted(afterStaleSave);
  report.cases.push({name:'stale second tab pagehide cannot undo first tab paste',status:'PASS',afterStaleSave});await close(a);
  for(const [kind,url]of[['file',pathToFileURL(resolve('dist/single.html')).href+'?fps=1'],['served',new URL('?fps=1',origin).href]]){
    const h=await page(url);await wait(h,"!!document.querySelector('#phone-fps')?.textContent");
    const hud=await h.eval("({url:location.href,query:location.search,text:document.querySelector('#phone-fps').textContent,rect:JSON.stringify(document.querySelector('#phone-fps').getBoundingClientRect().toJSON()),display:getComputedStyle(document.querySelector('#phone-fps')).display})");
    assert.equal(hud.query,'?fps=1');assert.notEqual(hud.display,'none');
    report.cases.push({name:kind+' ?fps=1 HUD',status:'PASS',hud});await close(h);
  }
  report.errors=clients.flatMap(c=>c.events.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails));
  assert.equal(report.errors.length,0);report.status='BROWSER_PERSISTENCE_PASS_DEVICE_PENDING';
}catch(error){report.status='FAILED';report.error=error.stack;console.error(error.stack);process.exitCode=1;}
finally{for(const c of clients)if(!c.closed){try{await close(c);}catch{c.ws.close();}}chrome.kill('SIGTERM');await writeFile(join(out,'c3-persistence.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,cases:report.cases.map(c=>({name:c.name,status:c.status})),report:join(out,'c3-persistence.json')}));}
