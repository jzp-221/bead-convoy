import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Run serially after visual/accessibility QA. This is a stability workload,
// not an FPS benchmark, a full-campaign solution, or physical phone evidence.
const flags={};
for(let i=2;i<process.argv.length;i++){
  const key=process.argv[i];
  if(key==='--help'){
    console.log('node scripts/e-stability-qa.mjs [--file dist/single.html] [--duration 100000] [--out docs/acceptance/E-stability]');
    process.exit(0);
  }
  if(!['--file','--duration','--out'].includes(key)||!process.argv[i+1])throw Error('Invalid option: '+key);
  flags[key]=process.argv[++i];
}
const file=resolve(flags['--file']||'dist/single.html'),out=resolve(flags['--out']||'docs/acceptance/E-stability');
const duration=Number(flags['--duration']||100000);
if(!Number.isFinite(duration)||duration<90000||duration>110000)throw Error('--duration must be 90000–110000 milliseconds; default 100000 plus bounded final input check');
const fileBytes=await readFile(file),STORAGE=/^const STORAGE = '([^']+)'/m.exec(fileBytes.toString())?.[1],LEVEL_DATA=JSON.parse(/const LEVELS = ([\s\S]*?);\n/.exec(fileBytes.toString())[1]),TOTAL=LEVEL_DATA[0].rows.reduce((n,row)=>n+[...row].filter(c=>c!=='.').length,0),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
if(!STORAGE)throw Error('No declared campaign key');
const READY="document.readyState==='complete'&&document.querySelectorAll('#queue>button').length===4&&typeof globalThis.__catshopQA?.snapshot==='function'";
const IDLE="document.getElementById('desk').getAttribute('aria-busy')==='false'";

// Same small standalone CDP client as E's browser and accessibility harnesses.
class CDP{
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=[];
    ws.addEventListener('message',event=>{
      const message=JSON.parse(event.data);
      if(!message.id){this.events.push(message);return;}
      const pending=this.pending.get(message.id);if(!pending)return;
      clearTimeout(pending.timer);this.pending.delete(message.id);
      message.error?pending.reject(Error(JSON.stringify(message.error))):pending.resolve(message.result);
    });
  }
  static async open(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('CDP connection timed out')),10000);
    ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    ws.addEventListener('error',error=>{clearTimeout(timer);reject(error);},{once:true});
  });return new CDP(ws);}
  send(method,params={},timeout=20000){const id=++this.next;return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(method+' timed out'));},timeout);
    this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}));
  });}
  async eval(expression){const result=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result.value;}
  close(){for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(Error('CDP closed'));}this.pending.clear();this.ws.close();}
}
async function wait(c,expression,timeout=12000){const start=Date.now();while(Date.now()-start<timeout){const result=await c.eval(expression);if(result)return result;await sleep(30);}throw Error('Timed out: '+expression);}
async function screenshot(c,name){const{data}=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(data,'base64'));return name;}
async function click(c,selector,{disabled=false}={}){
  const target=await c.eval(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});if(!node||(!${disabled}&&node.disabled))return null;const r=node.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  if(!target)return false;
  await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',...target});
  await c.send('Input.dispatchMouseEvent',{type:'mousePressed',...target,button:'left',clickCount:1});
  await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',...target,button:'left',clickCount:1});
  return true;
}
const observers=`(()=>{
  globalThis.__eStability={clicks:[],visibility:[],startup:null,longTasks:[],longTaskObserver:{supported:false,error:null}};
  document.addEventListener('click',event=>{const node=event.target.closest?.('button');if(node)__eStability.clicks.push({at:performance.now(),trusted:event.isTrusted,id:node.id,lane:node.dataset.lane,action:node.dataset.action});},{capture:true,passive:true});
  document.addEventListener('visibilitychange',()=>__eStability.visibility.push({at:performance.now(),state:document.visibilityState}));
  try{
    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
      const collect=entries=>{for(const entry of entries)if(entry.duration>50){
        const end=entry.startTime+entry.duration,inputs=__eStability.clicks;
        __eStability.longTasks.push({start:entry.startTime,duration:entry.duration,name:entry.name,
          precedingInput:inputs.filter(input=>input.at<entry.startTime).at(-1)||null,
          overlappingInputs:inputs.filter(input=>input.at>=entry.startTime&&input.at<=end),
          attribution:[...(entry.attribution||[])].map(value=>({name:value.name,containerType:value.containerType,containerName:value.containerName,containerId:value.containerId}))});
      }};
      const observer=new PerformanceObserver(list=>collect(list.getEntries()));observer.observe({type:'longtask',buffered:true});
      __eStability.longTaskObserver.supported=true;
      globalThis.__eStabilityFlushLongTasks=()=>collect(observer.takeRecords());
    }
  }catch(error){__eStability.longTaskObserver.error=String(error);}
  document.addEventListener('DOMContentLoaded',()=>{
    // A read-only load observation before the first animation frame. This does
    // not pause collection or change restored state to make persistence pass.
    let stored=null;try{stored=JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)})||'null');}catch{}
    __eStability.startup={at:performance.now(),qa:globalThis.__catshopQA?.snapshot()||null,stored};
  },{once:true});
})();`;

async function saved(c){return c.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)})||'null')`);}
async function inspect(c){return c.eval(`(()=>{
  const qa=__catshopQA.snapshot(),all=[...document.querySelectorAll('#desk *')];
  const transient='#modal,#queue>button,.car-holder,.travelling-car,.departing-car';
  return{at:performance.now(),origin:performance.timeOrigin,qa,busy:document.getElementById('desk').getAttribute('aria-busy')==='true',
    overlay:!document.getElementById('overlay').hidden,visible:document.visibilityState==='visible',
    elements:all.length,staticElements:all.filter(node=>!node.closest(transient)).length,
    canvases:document.querySelectorAll('canvas').length,boardCanvases:document.querySelectorAll('#board-canvas').length,fxCanvases:document.querySelectorAll('#fx').length,
    svgBeads:document.querySelectorAll('#board use').length,personDom:document.querySelectorAll('.flying-bead,.walking-person,.person-particle').length,
    parkingButtons:document.querySelectorAll('#parking>button').length,queueButtons:document.querySelectorAll('#queue>button').length,
    queueCars:document.querySelectorAll('#queue .car').length,parkingCars:document.querySelectorAll('#parking .car').length,
    travellingCars:document.querySelectorAll('.travelling-car,.departing-car').length,
    counters:[...document.querySelectorAll('#parking .car-count')].map(node=>Number(node.textContent)),
    controls:Object.fromEntries(['undo','rescue','restart','speed','radio'].map(id=>[id,{disabled:document.getElementById(id).disabled}])),
    enabledLanes:[...document.querySelectorAll('#queue>button:not(:disabled)')].map(node=>Number(node.dataset.lane)),
    viewport:{width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth},
    eventCounts:__catshopQA.events().reduce((result,event)=>{result[event.type]=(result[event.type]||0)+1;return result;},{}),
    input:{count:__eStability.clicks.length,allTrusted:__eStability.clicks.every(event=>event.trusted)},visibility:structuredClone(__eStability.visibility),
    longTaskObserver:structuredClone(__eStability.longTaskObserver),longTasks:structuredClone(__eStability.longTasks)};
})()`);}

// The app alone produces every snapshot through ordinary UI actions. Validate
// its public saved data, without constructing grids or touching engine internals.
function validSave(campaign){
  assert.equal(campaign?.version,2);assert.equal(campaign.currentLevel,0);assert.ok([1,2].includes(campaign.settings.speed));
  const level=campaign.levels[0];assert.ok(level);assert.ok(Array.isArray(level.history)&&level.history.length<=40);
  const snapshot=level.snapshot,state=snapshot.state;
  assert.equal(snapshot.version,1);assert.equal(snapshot.config.slots,5);assert.equal(snapshot.config.lanes,4);
  assert.equal(state.grid.length,LEVEL_DATA[0].rows.length);assert.ok(state.grid.every(row=>row.length===LEVEL_DATA[0].rows[0].length));
  const colors=new Map(),quotas=new Map(),seen=new Set();let remaining=0;
  for(const row of state.grid)for(const color of row)if(color!==null){remaining++;colors.set(color,(colors.get(color)||0)+1);}
  assert.equal(state.total,TOTAL);assert.equal(state.remaining,remaining);assert.equal(state.collected+remaining,state.total);
  assert.equal(state.slots.length,5);assert.equal(state.queues.length,4);
  for(const car of [...state.queues.flat(),...state.slots].filter(Boolean)){
    assert.equal(typeof car.id,'string');assert.ok(!seen.has(car.id));seen.add(car.id);
    assert.ok(Number.isInteger(car.remaining)&&car.remaining>0&&car.remaining<=car.capacity);
    quotas.set(car.color,(quotas.get(car.color)||0)+car.remaining);
  }
  for(const color of new Set([...colors.keys(),...quotas.keys()]))assert.equal(colors.get(color)||0,quotas.get(color)||0,'saved colors remain conserved: '+color);
  assert.ok(Number.isInteger(state.moves)&&state.moves>=0);assert.ok(['playing','lost','won'].includes(state.status));
  return{moves:state.moves,remaining:state.remaining,rescued:state.rescued,status:state.status,history:level.history.length,speed:campaign.settings.speed};
}
function summary(values){return{first:values[0],last:values.at(-1),min:Math.min(...values),max:Math.max(...values)};}

await mkdir(out,{recursive:true});
const bytes=fileBytes,profile=await mkdtemp(join(tmpdir(),'catshop-e-stability-'));
const report={version:'E',startedAt:new Date().toISOString(),status:'RUNNING',file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),requestedWorkloadMs:duration,
  environment:'Installed desktop Chrome, 390x844/DPR2/mobile viewport, new disposable private profile, trusted CDP mouse input only; no attach to user browser/profile.',
  method:'Real UI dispatches (prefer lane4), slow/fast changes, naturally reached five-slot loss/rescue, pause/resume, undo, confirmed restart, real reload, then more play. Read-only __catshopQA and localStorage observations. No grid, queue, engine, rule, time, or visibility overrides; no storage seed.',
  heapInterpretation:'Heap usage and browser DOM counters are recorded as trends only. No forced GC, arbitrary heap threshold, or memory-leak conclusion. This harness is not a performance benchmark.',
  longTaskInterpretation:'100-second soak PerformanceObserver entries over 50ms are diagnostics with page time origin and real input/action context. They are separate from the 20-second/CPU4x performance gates and do not impose another threshold. Harness observation itself adds work.',
  actions:[],samples:[],memory:[],longTasks:[],checks:[],screenshots:[],pending:['physical phone sustained play/touch/FPS','screen-reader and native platform behavior']};
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
  '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0',
  '--user-data-dir='+profile,'--window-size=390,844','about:blank'],{stdio:['ignore','ignore','pipe']});
let c,chromeLog='',spawnError=null,baseline,slowCarryIds=new Set(),lastSpeed=1,started,busySince=null,lastAction=0,lastMemory=0;
const observedLongTasks=new Set();
chrome.stderr.on('data',buffer=>chromeLog+=buffer);chrome.on('error',error=>spawnError=error);
const deadline=setTimeout(()=>chrome.kill('SIGKILL'),duration+60000);
function checkSample(state){
  assert.equal(state.visible,true,'stability workload stays in the foreground');assert.equal(state.viewport.scrollWidth,state.viewport.width);
  assert.equal(state.canvases,baseline.canvases,'attached Canvas count stays constant');assert.equal(state.boardCanvases,1);assert.equal(state.fxCanvases,1);
  assert.equal(state.staticElements,baseline.staticElements,'DOM outside documented mutable subtrees stays constant');
  assert.equal(state.parkingButtons,5);assert.equal(state.queueButtons,4);assert.equal(state.svgBeads,0);assert.equal(state.personDom,0,'people remain Canvas sprites, not accumulating DOM nodes');
  assert.ok(state.queueCars<=8&&state.parkingCars<=5&&state.travellingCars<=1,'only current vehicles and one dispatch ghost are attached');
  assert.ok(state.qa.fxCount<=140,'at most five actual carloads remain in flight');assert.equal(state.qa.fxCount,state.qa.walkers.length);
  assert.equal(state.qa.slots.filter(Boolean).reduce((sum,car)=>sum+car.pendingArrivals,0),state.qa.fxCount,'every pending passenger has one real walker');
  assert.ok(state.counters.every(value=>Number.isInteger(value)&&value>=0));
  const cars=new Set(state.qa.slots.filter(Boolean).map(car=>car.id));assert.ok(state.qa.walkers.every(person=>cars.has(person.carId)));
  // E.3 retains complete carloads at both speeds; changing pace cannot remove
  // an existing person. The destination-seat ledger above covers every group.
  if(state.busy){busySince??=Date.now();assert.ok(Date.now()-busySince<10000,'busy resolves within a generous bound beyond a complete rescue animation');}else busySince=null;
  assert.equal(state.input.allTrusted,true);
  const errors=c.events.filter(event=>event.method==='Runtime.exceptionThrown');assert.equal(errors.length,0,'no uncaught JavaScript exception during continued play');
}
async function takeSample(phase='play'){
  const state=await inspect(c);checkSample(state);
  for(const task of state.longTasks){const key=state.origin+':'+task.start+':'+task.duration;if(observedLongTasks.has(key))continue;observedLongTasks.add(key);report.longTasks.push({origin:state.origin,observedElapsedMs:Date.now()-started,phaseAtObservation:phase,...task});}
  const{longTasks,...sample}=state;report.samples.push({elapsedMs:Date.now()-started,phase,...sample});
  if(Date.now()-lastMemory>=5000){
    const heap=await c.send('Runtime.getHeapUsage'),dom=await c.send('Memory.getDOMCounters').catch(error=>({unavailable:String(error)}));
    report.memory.push({elapsedMs:Date.now()-started,phase,origin:state.origin,...heap,dom});lastMemory=Date.now();
  }
  return state;
}
async function action(name,selector,extra={}){
  const before=await inspect(c),clicked=await click(c,selector);
  assert.equal(clicked,true,'available UI action: '+name);lastAction=Date.now();
  report.actions.push({atMs:Date.now()-started,pageOrigin:before.origin,atPerformanceMs:before.at,name,selector,before:{remaining:before.qa.remaining,slots:before.qa.slots.filter(Boolean).length,speed:before.qa.speed,busy:before.busy},...extra});
}
async function speed(name,expected){
  await action(name,'#speed');const state=await inspect(c);assert.equal(state.qa.speed,expected,'speed control changes the actual scheduler mode');
  assert.equal((await saved(c)).settings.speed,expected,'speed setting is saved');
  report.checks.push({name,speed:expected});
}
async function pause(ms,name){
  await action(name,'#radio');await wait(c,"!document.getElementById('overlay').hidden");
  const before=await takeSample('paused'),stored=await saved(c);validSave(stored);assert.equal(before.qa.paused,true);
  await sleep(ms);const after=await takeSample('paused');
  assert.equal(after.qa.remaining,before.qa.remaining);assert.deepEqual(after.qa.walkers,before.qa.walkers);assert.deepEqual(after.eventCounts,before.eventCounts);
  await action(name+'-resume','[data-action="resume"]');await wait(c,"document.getElementById('overlay').hidden");
  report.checks.push({name,pausedMs:ms,frozen:true,saved:validSave(stored)});
}
async function undo(){
  const before=await saved(c);validSave(before);const expected=before.levels[0].history.at(-1);assert.ok(expected,'undo has a real prior UI checkpoint');
  await action('undo','#undo');await wait(c,IDLE);const after=await saved(c);validSave(after);
  assert.equal(after.levels[0].snapshot.state.moves,expected.state.moves);assert.equal(after.levels[0].history.length,before.levels[0].history.length-1);
  report.checks.push({name:'undo',movesBefore:before.levels[0].snapshot.state.moves,movesAfter:after.levels[0].snapshot.state.moves,checkpointMoves:expected.state.moves});
}
async function restart(requestSelector='#restart',trigger='scheduled'){
  await action('restart-request',requestSelector,{trigger});await wait(c,"!document.getElementById('overlay').hidden&&!!document.querySelector('[data-action=restart-confirm]')");
  await action('restart-confirm','[data-action="restart-confirm"]');await wait(c,IDLE);
  const state=await takeSample('restarted'),stored=await saved(c),check=validSave(stored);
  assert.equal(check.moves,0);assert.equal(check.remaining,TOTAL);assert.equal(check.history,0);assert.equal(state.qa.fxCount,0);assert.ok(state.qa.slots.every(car=>!car));
  report.checks.push({name:'restart',trigger,saved:check});report.screenshots.push(await screenshot(c,'e-stability-restart.png'));
}
async function reload(){
  await action('save-before-reload','#radio');await wait(c,"!document.getElementById('overlay').hidden");
  const before=await saved(c);validSave(before);const origin=await c.eval('performance.timeOrigin');
  await c.eval('globalThis.__eStabilityFlushLongTasks?.()');await takeSample('before-reload');
  await c.send('Page.reload');await wait(c,`performance.timeOrigin!==${origin}&&(${READY})&&!!__eStability.startup`);
  const startup=await c.eval('__eStability.startup');assert.ok(startup.qa,'read-only DOMContentLoaded observer saw the restored game before its first animation frame');
  assert.deepEqual(startup.stored,before,'refresh preserves exact saved campaign, board, history and settings');
  const state=before.levels[0].snapshot.state;
  assert.equal(startup.qa.remaining,state.remaining);assert.equal(startup.qa.status,state.status);assert.equal(startup.qa.speed,before.settings.speed);
  assert.deepEqual(startup.qa.slots.map(car=>car?{id:car.id,color:car.color,remaining:car.remaining}:null),state.slots.map(car=>car?{id:car.id,color:car.color,remaining:car.remaining}:null));
  assert.equal(startup.qa.fxCount,0,'reload restores logical occupancy without old callbacks');
  lastSpeed=startup.qa.speed;slowCarryIds.clear();await wait(c,IDLE);
  report.checks.push({name:'reload',exactCampaignPreserved:true,restoredBeforeFirstFrame:true,saved:validSave(startup.stored)});
  report.actions.push({atMs:Date.now()-started,name:'real-page-reload',oldOrigin:origin,newOrigin:await c.eval('performance.timeOrigin')});
  report.screenshots.push(await screenshot(c,'e-stability-reloaded.png'));
}
async function rescue(){
  const before=await takeSample('five-slot-loss');assert.equal(before.qa.status,'lost');assert.equal(before.qa.slots.filter(Boolean).length,5);assert.equal(before.qa.fxCount,0);
  if(!report.screenshots.includes('e-stability-real-lost5.png'))report.screenshots.push(await screenshot(c,'e-stability-real-lost5.png'));
  await action('rescue-real-five-slot-loss','#rescue');
  // Native clicks on disabled tools must not open a dialog or interrupt rescue.
  await click(c,'#undo',{disabled:true});await click(c,'#restart',{disabled:true});await click(c,'#rescue',{disabled:true});
  assert.equal((await inspect(c)).overlay,false,'busy rescue ignores unrelated UI attempts');
  await wait(c,IDLE+"&&__catshopQA.snapshot().slots.filter(Boolean).length===2");
  const after=await takeSample('rescued');assert.equal(after.qa.slots.filter(Boolean).length,2);assert.equal(after.qa.status,'playing');
  validSave(await saved(c));report.checks.push({name:'real-five-slot-rescue',before:5,after:2});
}

try{
  let port;
  for(let i=0;i<150;i++){
    if(spawnError)throw spawnError;if(chrome.exitCode!==null)throw Error('Chrome exited: '+chromeLog.slice(-1500));
    try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}
  }
  assert.ok(port,'isolated Chrome starts');
  const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT',signal:AbortSignal.timeout(10000)})).json();
  c=await CDP.open(target.webSocketDebuggerUrl);await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await c.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  await c.send('Page.addScriptToEvaluateOnNewDocument',{source:observers});
  const url=pathToFileURL(file);url.searchParams.set('qa','1');await c.send('Page.navigate',{url:url.href});await c.send('Page.bringToFront');await wait(c,READY);await c.eval('document.fonts.ready');
  const noExistingSave=await saved(c);assert.equal(noExistingSave,null,'temporary profile begins without any seeded or user progress');
  await click(c,'#got-it');baseline=await inspect(c);started=Date.now();lastAction=started;lastMemory=0;
  report.initial={...baseline,saved:validSave(await saved(c))};report.screenshots.push(await screenshot(c,'e-stability-initial.png'));
  const plans=[
    [.12,'fast',async()=>speed('speed-fast',2)],
    [.20,'pause-one',async()=>pause(1100,'pause-one')],
    [.30,'undo',undo],
    [.38,'slow',async()=>speed('speed-slow',1)],
    [.46,'restart',restart],
    [.62,'reload',reload],
    [.74,'fast-again',async()=>speed('speed-fast-again',2)],
    [.82,'pause-two',async()=>pause(900,'pause-two')],
    [.90,'slow-again',async()=>speed('speed-slow-again',1)],
  ];
  let planIndex=0;
  while(Date.now()-started<duration){
    const state=await takeSample();
    if(state.qa.status==='won'){
      await wait(c,"!document.getElementById('overlay').hidden&&!!document.querySelector('#modal [data-action=restart]')");
      report.checks.push({name:'natural-completion',saved:validSave(await saved(c))});await restart('#modal [data-action=restart]','natural-completion');continue;
    }
    assert.equal(state.overlay,false,'no unexpected or stranded modal during the driver');
    if(!state.busy){
      if(state.qa.status==='lost'&&state.qa.fxCount===0){await rescue();lastAction=Date.now();}
      else if(planIndex<plans.length&&Date.now()-started>=plans[planIndex][0]*duration){
        const[,name,run]=plans[planIndex];
        if(name!=='undo'||!state.controls.undo.disabled){await run();planIndex++;}
      }else if(Date.now()-lastAction>=650&&state.enabledLanes.length&&state.qa.slots.some(car=>!car)){
        const lane=state.enabledLanes.includes(3)?3:state.enabledLanes[0];
        const before=await saved(c),moves=before?.levels?.[0]?.snapshot?.state?.moves??0;
        await action('dispatch',`#queue>button[data-lane="${lane}"]`,{lane});
        const stored=await saved(c);const savedState=validSave(stored);report.actions.at(-1).savedAfter=savedState;assert.equal(stored.levels[0].snapshot.state.moves,moves+1,'each real UI click accepts exactly one vehicle');
      }
    }
    await sleep(180);
  }
  report.measuredWorkloadMs=Date.now()-started;assert.equal(planIndex,plans.length,'all scheduled operations ran during the continued-play workload');
  if((await inspect(c)).qa.status==='won'){
    await wait(c,"!document.getElementById('overlay').hidden&&!!document.querySelector('#modal [data-action=restart]')");await restart('#modal [data-action=restart]','final-after-natural-completion');
  }
  await wait(c,IDLE+"&&((__catshopQA.snapshot().status==='lost'&&__catshopQA.snapshot().fxCount===0)||(__catshopQA.snapshot().slots.some(car=>!car)&&document.querySelectorAll('#queue>button:not(:disabled)').length>0))");let final=await takeSample('final-preflight');
  if(final.qa.status==='lost'){await wait(c,'__catshopQA.snapshot().fxCount===0');await rescue();}
  await wait(c,IDLE+"&&__catshopQA.snapshot().slots.some(car=>!car)&&document.querySelectorAll('#queue>button:not(:disabled)').length>0");
  const before=await saved(c),state=await inspect(c),lane=state.enabledLanes[0];
  await action('final-accepted-dispatch',`#queue>button[data-lane="${lane}"]`,{lane});await wait(c,IDLE);
  const after=await saved(c);assert.equal(after.levels[0].snapshot.state.moves,before.levels[0].snapshot.state.moves+1);
  await action('final-pause','#radio');await wait(c,"!document.getElementById('overlay').hidden");final=await takeSample('final-paused');
  assert.equal(final.busy,false);assert.equal(final.qa.paused,true);assert.equal(final.controls.radio.disabled,false);report.final={...final,saved:validSave(await saved(c))};
  report.screenshots.push(await screenshot(c,'e-stability-final.png'));
  assert.ok(report.checks.some(check=>check.name==='real-five-slot-rescue'),'a five-slot loss was actually reached and rescued through normal play');
  assert.ok(report.actions.filter(action=>action.name==='dispatch').length>=20,'the driver exercised repeated play rather than idling');
  assert.ok(report.actions.some(action=>action.name==='dispatch'&&action.atMs>duration*.62),'ordinary dispatch continued after the real save/reload');
  report.errors=c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails);
  report.consoleErrors=c.events.filter(event=>event.method==='Runtime.consoleAPICalled'&&event.params.type==='error').map(event=>event.params);
  report.externalRequests=c.events.filter(event=>event.method==='Network.requestWillBeSent'&&/^https?:/.test(event.params.request.url)).map(event=>event.params.request.url);
  assert.equal(report.errors.length,0);assert.equal(report.externalRequests.length,0);
  report.metrics={samples:report.samples.length,dispatches:report.actions.filter(action=>action.name==='dispatch').length,rescues:report.checks.filter(check=>check.name==='real-five-slot-rescue').length,
    peakWalkers:Math.max(...report.samples.map(sample=>sample.qa.fxCount)),canvasCount:baseline.canvases,staticElements:baseline.staticElements,
    domElements:summary(report.samples.map(sample=>sample.elements)),heapUsedBytes:summary(report.memory.map(sample=>sample.usedSize)),
    soakLongTasks:{count:report.longTasks.length,longestMs:Math.max(0,...report.longTasks.map(task=>task.duration)),diagnosticOnly:true},finalInputAccepted:true};
  report.status='DESKTOP_CONTINUED_PLAY_STABILITY_PASS_DEVICE_PENDING';
}catch(error){
  report.status='FAILED';report.error=error.stack;process.exitCode=1;
  try{if(c){report.failure=await inspect(c);report.errors=c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails);report.screenshots.push(await screenshot(c,'e-stability-failed.png'));}}catch{}
}finally{
  report.finishedAt=new Date().toISOString();if(started)report.totalObservedMs=Date.now()-started;
  clearTimeout(deadline);c?.close();
  if(chrome.exitCode===null){const exited=new Promise(resolve=>chrome.once('exit',resolve));chrome.kill('SIGTERM');await Promise.race([exited,sleep(2000)]);if(chrome.exitCode===null){chrome.kill('SIGKILL');await Promise.race([exited,sleep(1500)]);}}
  try{await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150});report.temporaryProfileRemoved=true;}
  catch(error){report.temporaryProfileRemoved=false;report.cleanupWarning=String(error);report.retainedTemporaryProfile=profile;}
  await writeFile(join(out,'e-stability-qa.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,observedMs:report.totalObservedMs,metrics:report.metrics,error:report.error,report:join(out,'e-stability-qa.json')}));
}
