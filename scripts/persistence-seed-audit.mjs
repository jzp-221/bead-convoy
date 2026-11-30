import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const flags={};
for(let i=2;i<process.argv.length;i++){
  const key=process.argv[i];
  if(['--url','--out','--plan','--label'].includes(key))flags[key]=process.argv[++i];
  else throw Error('Unknown option: '+key);
}
const out=resolve(flags['--out']||'/tmp/catshop-c4-audit');
const startedAt=new Date().toISOString();
const url=flags['--url']||pathToFileURL(resolve('dist/single.html')).href;
const originalPlanPath='/Users/jiazepin/Documents/deepseek-harness/default-workspace/c-review/plan-c3-reload.json';
const planPath=resolve(flags['--plan']||'docs/acceptance/C.3-reload-plan-original.json');
const planBytes=await readFile(planPath),plan=JSON.parse(planBytes),prescript=plan.find(step=>step.prescript)?.prescript;
assert.ok(prescript,'The supplied review plan must contain its original prescript');
await mkdir(out,{recursive:true});
const downloads=join(out,'downloads');await mkdir(downloads,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'catshop-seed-audit-chrome-'));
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
const readSticker="JSON.parse(localStorage.getItem('catshop-desk-c-v2')||'null')?.stickers?.[0]??null";
async function page(mode){
  const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();
  const c=await CDP.open(target.webSocketDebuggerUrl,target.id);clients.push(c);
  await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');
  await c.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads,eventsEnabled:true});
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  const fixture=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`globalThis.__seedAudit={beforeSeed:${readSticker}};${prescript};globalThis.__seedAudit.afterSeed=${readSticker};`});
  await c.send('Page.navigate',{url});await c.send('Page.bringToFront');await wait(c,ready);
  if(mode==='once'){
    await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:fixture.identifier});
    // Read-only observation remains on later documents; the fixture no longer writes anything.
    await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`globalThis.__seedAudit={beforeStartup:${readSticker},fixtureRemoved:true};`});
  }
  return c;
}
async function close(c){if(c.closed)return;await c.send('Page.navigate',{url:'about:blank'});c.ws.close();c.closed=true;await fetch(`http://127.0.0.1:${port}/json/close/${c.id}`);}
async function reload(c){const before=await c.eval('performance.timeOrigin');await c.send('Page.reload');await wait(c,`performance.timeOrigin!==${before}&&(${ready})`);}
async function click(c,selector){await wait(c,`!!document.querySelector(${JSON.stringify(selector)})`);await c.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);}
async function shot(c,name){await c.eval('document.fonts.ready');const r=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(r.data,'base64'));return name;}
async function state(c){return c.eval(`(()=>{const stored=JSON.parse(localStorage.getItem('catshop-desk-c-v2')||'null');return{startup:globalThis.__seedAudit,sticker:stored?.stickers?.[0]??null,currentLevel:stored?.currentLevel,remaining:stored?.levels?.[stored.currentLevel]?.snapshot.state.remaining,album:document.querySelector('#album-label').textContent,canvas:document.querySelectorAll('#board-canvas').length,svgBeads:document.querySelectorAll('#board use').length,title:document.querySelector('.tray-title').textContent};})()`);}
function expectPasted(s){assert.equal(s.sticker?.pasted,true);assert.equal(s.album,'画册 1/3');assert.equal(s.canvas,1);assert.equal(s.svgBeads,0);}
async function download(c,selector){
  const dir=await mkdtemp(join(downloads,'export-'));
  await c.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir,eventsEnabled:true});
  const point=await c.eval(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
  await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
  let filename;
  for(let n=0;n<150;n++){const found=(await readdir(dir)).filter(x=>x.endsWith('.png'));if(found.length){filename=found[0];break;}await sleep(100);}
  assert.ok(filename,'PNG download completed');const data=await readFile(join(dir,filename));assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const size={width:data.readUInt32BE(16),height:data.readUInt32BE(20)};assert.deepEqual(size,{width:960,height:1280});
  return{path:join(dir,filename),filename,...size,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
}
const report={versionUnderTest:flags['--label']||'C.3',startedAt,url,planPath,originalPlanPath,planSha256:createHash('sha256').update(planBytes).digest('hex'),environment:'Installed Chrome headless with a new temporary profile; desktop viewport emulation; no user browser storage touched',provenance:'Uses the exact supplied review-plan prescript. Repeated and once-only cases run the same supplied artifact. The first case deliberately retains the fixture hook; the second removes it after initial load. This is a synthetic won-state regression test, not a real phone playthrough.',cases:[],pending:['native iPhone/Android share sheet','subjective sound','iPhone FPS and ten-minute physical-device QA'],status:'RUNNING'};
try{
  const single=await readFile(resolve('dist/single.html'));report.single={bytes:single.length,sha256:createHash('sha256').update(single).digest('hex')};
  const bad=await page('repeated');const badInitial=await state(bad);assert.equal(badInitial.sticker.pasted,false);
  await click(bad,'[data-action="paste-current"]');const badAfterPaste=await state(bad);expectPasted(badAfterPaste);
  await reload(bad);const badReload=await state(bad);
  assert.equal(badReload.startup.beforeSeed.pasted,true);assert.equal(badReload.startup.afterSeed,null);assert.equal(badReload.sticker.pasted,false);assert.equal(badReload.album,'画册 0/3');
  await click(bad,'#album');const badShot=await shot(bad,'repeated-seed-after-reload.png');
  report.cases.push({name:'Repeated original fixture',result:'LOSS_REPRODUCED_BY_TEST_SEED',initial:badInitial,afterPaste:badAfterPaste,afterReload:badReload,screenshot:badShot});await close(bad);
  const good=await page('once');const initial=await state(good);assert.equal(initial.sticker.pasted,false);
  await click(good,'[data-action="paste-current"]');const afterPaste=await state(good);expectPasted(afterPaste);
  await reload(good);const afterReload=await state(good);expectPasted(afterReload);assert.equal(afterReload.startup.beforeStartup.pasted,true);
  await click(good,'[data-action="album"]');const reloadShot=await shot(good,'one-shot-after-reload.png');
  await click(good,'[data-action="postcards"]');await click(good,'[data-level="1"]');const switchOther=await state(good);expectPasted(switchOther);assert.equal(switchOther.currentLevel,1);
  await click(good,'#postcards');await click(good,'[data-level="0"]');await click(good,'[data-replay="0"]');const switchBack=await state(good);expectPasted(switchBack);assert.equal(switchBack.currentLevel,0);
  await click(good,'#restart');await click(good,'[data-action="restart-confirm"]');const restart=await state(good);expectPasted(restart);assert.equal(restart.remaining,1216);
  await reload(good);const restartReload=await state(good);expectPasted(restartReload);
  await click(good,'#album');const restartShot=await shot(good,'one-shot-after-restart-reload.png');
  const png=await download(good,'[data-export="0"]');expectPasted(await state(good));
  // Deliberately simulate missing file-share support; this verifies only download fallback.
  await good.eval("Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false});globalThis.__unexpectedNativeShare=false;Object.defineProperty(navigator,'share',{configurable:true,value:()=>{globalThis.__unexpectedNativeShare=true;throw Error('Native sharing must not run in fallback test');}})");
  const shareFallback=await download(good,'[data-share="0"]');assert.equal(await good.eval('globalThis.__unexpectedNativeShare'),false);expectPasted(await state(good));
  report.cases.push({name:'Fixture removed after initial load',result:'PASS',initial,afterPaste,afterReload,switchOther,switchBack,restart,restartReload,png,shareFallback:{...shareFallback,capability:'Simulated navigator.canShare=false; real browser download, not native share'},screenshots:[reloadShot,restartShot]});await close(good);
  report.errors=clients.flatMap(c=>c.events.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails));assert.equal(report.errors.length,0);
  report.status='SEED_OVERWRITE_CONFIRMED_PERSISTENCE_PASSES';
}catch(error){report.status='FAILED';report.error=error.stack;console.error(error.stack);process.exitCode=1;}
finally{
  for(const c of clients)if(!c.closed){try{await close(c);}catch{c.ws.close();}}
  chrome.kill('SIGTERM');report.completedAt=new Date().toISOString();await writeFile(join(out,'seed-audit.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,cases:report.cases.map(c=>({name:c.name,result:c.result})),report:join(out,'seed-audit.json')}));
}
