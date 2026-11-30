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
  if(['--baseline','--candidate','--out'].includes(key))flags[key]=process.argv[++i];
  else throw Error('Unknown option: '+key);
}
const out=resolve(flags['--out']||'/tmp/catshop-c4-perf/visual-qa');
const variants=[{name:'baseline-C3',path:resolve(flags['--baseline']||'/tmp/catshop-c4-perf/baseline-C3.html')},{name:'candidate-C4',path:resolve(flags['--candidate']||'dist/single.html')}];
await mkdir(out,{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const STORAGE='catshop-desk-c-v2';
const campaign=snapshot=>({version:2,currentLevel:0,settings:{speed:1,vibration:true,sound:false,volume:.35},levels:snapshot?{0:{snapshot,elapsed:0,history:[]}}:{},stickers:{},noteDismissed:true});
const fixtureEngine=new GameEngine({grid:LEVELS[0].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:7});
const fixtureActions=[];
for(let n=0;n<100&&fixtureEngine.state.status==='playing';n++){
  const lane=fixtureEngine.state.queues.findIndex(q=>q.length);assert.notEqual(lane,-1);
  const dispatch=fixtureEngine.dispatch(lane);assert.equal(dispatch.ok,true);fixtureActions.push({action:'dispatch',lane});
  const tick=fixtureEngine.tick(2000);fixtureActions.push({action:'tick',removed:tick.removed.length,status:tick.status});
}
assert.equal(fixtureEngine.state.status,'lost');assert.equal(fixtureEngine.state.slots.filter(Boolean).length,5);
const lostSeed=campaign(fixtureEngine.snapshot());
class CDP{
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=[];ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else this.events.push(m);});}
  static async open(url){const ws=new WebSocket(url);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});return new CDP(ws);}
  send(method,params={}){const id=++this.next;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
}
async function wait(c,expression,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await c.eval(expression))return;await sleep(60);}throw Error('Timed out: '+expression);}
const ready="document.readyState==='complete'&&document.querySelectorAll('#queue button').length===4";
async function shot(c,name){await c.eval('document.fonts.ready');const r=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(r.data,'base64'));return name;}
async function pseudoBox(c){
  const {root}=await c.send('DOM.getDocument',{depth:1});
  const {nodeId}=await c.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.cat'});
  const {node}=await c.send('DOM.describeNode',{nodeId,depth:1,pierce:true});
  const after=node.pseudoElements?.find(x=>x.pseudoType==='after');
  if(!after)return null;
  try{const {model}=await c.send('DOM.getBoxModel',{backendNodeId:after.backendNodeId});return{width:model.width,height:model.height,content:model.content,border:model.border};}
  catch(error){return{unavailable:String(error)};}
}
async function inspect(c){
  const result=await c.eval(`(()=>{const cat=document.querySelector('.cat'),p=getComputedStyle(cat,'::after'),r=cat.getBoundingClientRect();return{
    status:document.querySelector('#desk').dataset.status,viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,
    canvas:document.querySelectorAll('#board-canvas').length,svgBeads:document.querySelectorAll('#board use').length,
    parked:document.querySelectorAll('#parking .parked').length,targets:[...document.querySelectorAll('#queue button,#parking button')].map(b=>{const r=b.getBoundingClientRect();return{width:r.width,height:r.height,left:r.left,right:r.right};}),
    phone:{content:p.content,visibility:p.visibility,fontFamily:p.fontFamily,fontSize:p.fontSize,fontWeight:p.fontWeight,lineHeight:p.lineHeight,color:p.color,position:p.position,right:p.right,top:p.top,transform:p.transform},
    catRect:{x:r.x,y:r.y,width:r.width,height:r.height},overflowX:document.documentElement.scrollWidth>innerWidth,
    nativePhone:false};})()`);
  result.phoneBox=await pseudoBox(c);return result;
}
function checkLayout(s){assert.equal(s.overflowX,false);assert.equal(s.canvas,1);assert.equal(s.svgBeads,0);assert.equal(s.targets.length,9);assert.ok(s.targets.every(t=>t.width>=43.9&&t.height>=43.9&&t.left>=-.1&&t.right<=s.viewport+.1),'queue/parking touch targets remain >=44px inside viewport');}
async function run(variant,width,height){
  const profile=await mkdtemp(join(tmpdir(),'catshop-c4-visual-'));
  const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
    '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size='+width+','+height,'about:blank',
  ],{stdio:['ignore','ignore','pipe']});
  let log='',c;chrome.stderr.on('data',b=>log+=b);
  try{
    let port;for(let n=0;n<100;n++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}}
    assert.ok(port,'Chrome started: '+log.slice(-500));
    const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();c=await CDP.open(target.webSocketDebuggerUrl);
    await c.send('Page.enable');await c.send('Runtime.enable');await c.send('DOM.enable');
    await c.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true});
    // Observe native-speed startup; this is not the throttled FPS benchmark.
    await c.send('Page.addScriptToEvaluateOnNewDocument',{source:"globalThis.__startupLongTasks=[];new PerformanceObserver(list=>{for(const e of list.getEntries())globalThis.__startupLongTasks.push({start:e.startTime,duration:e.duration})}).observe({type:'longtask'});"});
    const init=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(campaign()))});localStorage.removeItem('catshop-desk-b-v1');`});
    await c.send('Page.navigate',{url:pathToFileURL(variant.path).href});await c.send('Page.bringToFront');await wait(c,ready);await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:init.identifier});
    await c.eval('document.fonts.ready');await sleep(1000);
    const startup=await c.eval("({navigation:performance.getEntriesByType('navigation')[0].toJSON(),paints:performance.getEntriesByType('paint').map(e=>({name:e.name,start:e.startTime})),longTasks:globalThis.__startupLongTasks,observedAtMs:performance.now(),cpuRate:1})");
    const playing=await inspect(c);checkLayout(playing);assert.equal(playing.status,'playing');
    if(variant.name==='baseline-C3')assert.equal(playing.phone.content,'none');
    else{assert.ok(playing.phone.content.includes('☎'));assert.equal(playing.phone.visibility,'hidden');}
    const playingShot=await shot(c,variant.name+'-'+width+'-playing.png');
    // Seed on this reload, after the old document's pagehide save, then remove the hook.
    const lostInit=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(lostSeed))})`});
    const oldOrigin=await c.eval('performance.timeOrigin');await c.send('Page.reload');await wait(c,`performance.timeOrigin!==${oldOrigin}&&(${ready})&&document.querySelector('#desk').dataset.status==='lost'`);
    await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:lostInit.identifier});
    await c.eval('document.fonts.ready');await sleep(1100);const lost=await inspect(c);checkLayout(lost);assert.equal(lost.parked,5);assert.ok(lost.phone.content.includes('☎'));assert.equal(lost.phone.visibility,'visible');
    const lostShot=await shot(c,variant.name+'-'+width+'-lost5.png');
    await c.eval("document.querySelector('#rescue').click()");await wait(c,"document.querySelector('#desk').dataset.status==='playing'&&document.querySelectorAll('#parking .parked').length===2&&document.querySelector('#desk').getAttribute('aria-busy')==='false'");
    const rescue=await inspect(c);checkLayout(rescue);assert.equal(rescue.parked,2);
    const rescueShot=await shot(c,variant.name+'-'+width+'-rescue2.png');
    const errors=c.events.filter(e=>e.method==='Runtime.exceptionThrown');assert.equal(errors.length,0);
    return{variant:variant.name,width,height,profile:'fresh temporary isolated Chrome process per variant and width',startup,playing,lost,rescue,screenshots:[playingShot,lostShot,rescueShot],errors,status:'PASS'};
  }finally{c?.ws.close();chrome.kill('SIGTERM');}
}
const report={startedAt:new Date().toISOString(),status:'RUNNING',provenance:'Same real-engine-generated synthetic valid lost state in both builds, fresh isolated Chrome process per case, native CPU with 320/390 viewport emulation. Rescue runs through the UI. This is not phone hardware, native sharing, or a full manual playthrough.',startupNote:'Persistent hidden phone glyph may move first-use font resolution to initial page layout. Record native-speed navigation/paint timings and startup long tasks; OS font caches are not reset. Startup values are observations, not a performance PASS gate.',fixture:{actions:fixtureActions,snapshot:lostSeed.levels[0].snapshot},cases:[],comparisons:[],pending:['physical iPhone/Android FPS and ten-minute QA','native share sheet','subjective audio']};
try{
  for(const variant of variants){const b=await readFile(variant.path);variant.bytes=b.length;variant.sha256=createHash('sha256').update(b).digest('hex');}
  report.artifacts=variants;
  for(const [width,height]of[[320,568],[390,844]])for(const variant of variants){const r=await run(variant,width,height);report.cases.push(r);console.log(JSON.stringify({variant:variant.name,width,status:r.status}));}
  for(const width of[320,390]){
    const baseline=report.cases.find(c=>c.width===width&&c.variant==='baseline-C3'),candidate=report.cases.find(c=>c.width===width&&c.variant==='candidate-C4');
    assert.deepEqual(candidate.lost.phone,baseline.lost.phone,'lost phone computed appearance must remain identical');
    assert.deepEqual(candidate.lost.catRect,baseline.lost.catRect,'cat geometry unchanged');
    assert.ok(baseline.lost.phoneBox&&!baseline.lost.phoneBox.unavailable,'baseline pseudo-element box available');
    assert.deepEqual(candidate.lost.phoneBox,baseline.lost.phoneBox,'lost phone glyph box unchanged');
    report.comparisons.push({width,status:'PASS',lostPhoneStyleAndBox:'IDENTICAL',playing:'baseline no pseudo; candidate same glyph hidden',rescue:'Both 5 lost slots to 2 slots through UI'});
  }
  report.status='VISUAL_LAYOUT_AND_RESCUE_PASS_DEVICE_PENDING';
}catch(error){report.status='FAILED';report.error=error.stack;process.exitCode=1;console.error(error.stack);}
finally{report.completedAt=new Date().toISOString();await writeFile(join(out,'c4-visual-qa.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,report:join(out,'c4-visual-qa.json')}));}
