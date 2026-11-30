import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {GameEngine} from '../dist/engine.js';
import {LEVELS} from '../dist/levels.js';

const flags={};
for(let i=2;i<process.argv.length;i++){
  if(!['--file','--out'].includes(process.argv[i])||!process.argv[i+1])throw Error('Unknown option: '+process.argv[i]);
  flags[process.argv[i]]=process.argv[++i];
}
const file=resolve(flags['--file']||'dist/single.html'),out=resolve(flags['--out']||'docs/acceptance/D-browser');
const STORAGE='catshop-desk-c-v2',sleep=ms=>new Promise(r=>setTimeout(r,ms));
const makeEngine=()=>new GameEngine({grid:LEVELS[0].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:7});
const campaign=snapshot=>({version:2,currentLevel:0,settings:{speed:1,vibration:false,sound:false,volume:.35},levels:snapshot?{0:{snapshot,elapsed:0,history:[]}}:{},stickers:{},noteDismissed:true});

function legalLostFixture(){
  // Use only dispatch/tick on the unchanged level, never edit its board or cars.
  for(const preferredLane of [1,0,3,2]){
    const e=makeEngine(),actions=[];
    for(let n=0;n<120&&e.state.status==='playing';n++){
      const lane=e.state.queues[preferredLane]?.length?preferredLane:e.state.queues.findIndex(q=>q.length);
      if(lane<0)break;
      const dispatch=e.dispatch(lane);assert.equal(dispatch.ok,true);actions.push({action:'dispatch',lane,car:dispatch.car.id});
      const step=e.tick(2000);actions.push({action:'tick',removed:step.removed.length,status:step.status});
    }
    if(e.state.status==='lost'&&e.state.slots.filter(Boolean).length===5){
      const snapshot=e.snapshot(),check=new GameEngine({grid:LEVELS[0].rows.map(r=>[...r]),lanes:4,slots:5,maxCapacity:28,seed:7});
      check.restore(snapshot);assert.equal(check.state.status,'lost');assert.equal(check.state.slots.filter(Boolean).length,5);
      return{campaign:campaign(snapshot),actions};
    }
  }
  throw Error('No legal five-car loss found through the current rules');
}

class CDP{
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=[];
    ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=this.pending.get(m.id);if(!p)return;clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else this.events.push(m);});
  }
  static async open(url){const ws=new WebSocket(url);await new Promise((r,j)=>{const timer=setTimeout(()=>j(Error('WebSocket timeout')),10000);ws.addEventListener('open',()=>{clearTimeout(timer);r();},{once:true});ws.addEventListener('error',j,{once:true});});return new CDP(ws);}
  send(method,params={},timeout=20000){const id=++this.next;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(method+' timed out'));},timeout);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
  close(){for(const p of this.pending.values())clearTimeout(p.timer);this.pending.clear();this.ws.close();}
}
const ready="document.readyState==='complete'&&document.querySelectorAll('#queue button').length===4";
async function wait(c,expression,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await c.eval(expression))return;await sleep(50);}throw Error('Timed out: '+expression);}
async function shot(c,name){const r=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(r.data,'base64'));return name;}
async function inspect(c){return c.eval(`(()=>{
  const rect=b=>{const r=b.getBoundingClientRect();return{width:r.width,height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom};};
  return{status:document.getElementById('desk').dataset.status,busy:document.getElementById('desk').getAttribute('aria-busy'),width:innerWidth,height:innerHeight,
    overflowX:document.documentElement.scrollWidth>innerWidth,scrollWidth:document.documentElement.scrollWidth,canvas:document.querySelectorAll('#board-canvas').length,svgBeads:document.querySelectorAll('#board use').length,
    slots:document.querySelectorAll('#parking>button').length,lanes:document.querySelectorAll('#queue>button').length,parked:document.querySelectorAll('#parking .parked').length,
    targets:[...document.querySelectorAll('#queue>button,#parking>button')].map(rect),tools:['undo','rescue','restart'].map(id=>({id,...rect(document.getElementById(id))})),
    previews:[...document.querySelectorAll('#queue>button')].map(b=>{const n=b.querySelector(':scope > .next-car'),front=b.querySelector(':scope > .car');return{lane:Number(b.dataset.lane),front:front?.dataset.carId,frontColor:front?.dataset.color,next:n?.querySelector('.car')?.dataset.carId,nextColor:n?.querySelector('.car')?.dataset.color,previewCount:b.querySelectorAll('.next-car').length,carCount:b.querySelectorAll('.car').length,opacity:n?Number(getComputedStyle(n).opacity):null,matrix:n?getComputedStyle(n).transform:null,rect:n?rect(n):null};}),
    labels:[...document.querySelectorAll('.car-name,.prop-label,.bay-number,.garage-lip,.garage-copy,.queue-depth')].filter(b=>b.getBoundingClientRect().width&&b.getBoundingClientRect().height).map(b=>({text:b.textContent,fontSize:parseFloat(getComputedStyle(b).fontSize)})),
    remaining:document.getElementById('remaining').textContent,fullVisible:!document.getElementById('full-sign').hidden,rescueNeeded:document.getElementById('rescue').classList.contains('needed'),
    timing:globalThis.__dTiming||null,fxFrame:globalThis.__dFrames?.at(-1)||null,maxWalkers:Math.max(0,...(globalThis.__dFrames||[]).map(f=>f.people))};
})()`);}
function checkLayout(s){
  assert.equal(s.overflowX,false);assert.equal(s.canvas,1);assert.equal(s.svgBeads,0);assert.equal(s.slots,5);assert.equal(s.lanes,4);assert.equal(s.targets.length,9);assert.equal(s.tools.length,3);
  for(const t of [...s.targets,...s.tools])assert.ok(t.width>=43.9&&t.height>=43.9&&t.left>=-.1&&t.right<=s.width+.1&&t.top>=-.1&&t.bottom<=s.height+.1,'controls stay inside viewport with >=44px targets');
  assert.ok(s.labels.every(l=>l.fontSize>=10),'key labels stay >=10px');
}
const observeCanvas=`(()=>{
  globalThis.__dFrames=[];const proto=CanvasRenderingContext2D.prototype,clear=proto.clearRect,draw=proto.drawImage;
  proto.clearRect=function(...args){if(this.canvas.id==='fx'){globalThis.__dFrames.push({at:performance.now(),people:0});if(globalThis.__dFrames.length>1500)globalThis.__dFrames.shift();}return clear.apply(this,args);};
  proto.drawImage=function(...args){if(this.canvas.id==='fx'){const frame=globalThis.__dFrames.at(-1);if(frame)frame.people++;}return draw.apply(this,args);};
})();`;

async function run(width,height,fixture){
  const profile=await mkdtemp(join(tmpdir(),'catshop-d-browser-'));
  const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
    '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size='+width+','+height,'about:blank',
  ],{stdio:['ignore','ignore','pipe']});
  let log='',c;chrome.stderr.on('data',b=>log+=b);const evidence={width,height,status:'RUNNING',screenshots:[]};
  try{
    let port;for(let n=0;n<150;n++){if(chrome.exitCode!==null)throw Error('Chrome exited: '+log.slice(-500));try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}}
    assert.ok(port,'Chrome started: '+log.slice(-500));
    const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT',signal:AbortSignal.timeout(10000)})).json();c=await CDP.open(target.webSocketDebuggerUrl);
    await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');await c.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true});
    await c.send('Page.addScriptToEvaluateOnNewDocument',{source:observeCanvas});
    const init=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(campaign()))});localStorage.removeItem('catshop-desk-b-v1');`});
    await c.send('Page.navigate',{url:pathToFileURL(file).href});await c.send('Page.bringToFront');await wait(c,ready);await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:init.identifier});
    await c.eval('document.fonts.ready');await sleep(1000);
    evidence.initial=await inspect(c);checkLayout(evidence.initial);assert.equal(evidence.initial.status,'playing');
    const original=makeEngine();for(const p of evidence.initial.previews){assert.equal(p.previewCount,1);assert.equal(p.carCount,2,'only first and second car are rendered');assert.equal(p.front,original.state.queues[p.lane][0].id);assert.equal(p.next,original.state.queues[p.lane][1].id);assert.equal(p.nextColor,original.state.queues[p.lane][1].color);assert.ok(p.opacity>0&&p.opacity<1);assert.ok(p.matrix.startsWith('matrix(0.698'),'preview scale remains 0.7 with a small rotation');assert.ok(p.rect.left>=0&&p.rect.right<=width);}
    evidence.screenshots.push(await shot(c,`d-${width}-initial.png`));
    await c.eval(`(()=>{
      const b=document.querySelector('#queue>button[data-lane="0"]');globalThis.__dTiming={clickAt:performance.now(),counts:[],removed:[],carRemovedAt:null};b.click();
      const t=globalThis.__dTiming,car=document.querySelector('#parking .car'),counter=car.querySelector('.car-count');t.carId=car.dataset.carId;t.initialCount=Number(counter.textContent);
      const count=new MutationObserver(()=>{const value=Number(counter.textContent);if(t.counts.at(-1)?.value!==value)t.counts.push({at:performance.now(),value});});count.observe(counter,{childList:true,characterData:true,subtree:true});
      const remaining=document.getElementById('remaining'),removed=new MutationObserver(()=>{t.removed.push({at:performance.now(),text:remaining.textContent});});removed.observe(remaining,{childList:true,characterData:true,subtree:true});
      const parking=new MutationObserver(()=>{if(t.carRemovedAt===null&&!document.querySelector('#parking .car[data-car-id="'+t.carId+'"]'))t.carRemovedAt=performance.now();});parking.observe(document.getElementById('parking'),{childList:true,subtree:true});
    })()`);
    await sleep(720);evidence.walking=await inspect(c);checkLayout(evidence.walking);assert.equal(evidence.walking.parked,1);assert.equal(evidence.walking.timing.counts.length,0,'car count does not change before the walking passenger reaches it');assert.ok(evidence.walking.fxFrame.people>0,'people are actually drawn in the walking canvas');assert.ok(evidence.walking.maxWalkers<=4);
    evidence.screenshots.push(await shot(c,`d-${width}-walking.png`));
    await wait(c,'globalThis.__dTiming.counts.length>0');
    const first=await c.eval('globalThis.__dTiming');assert.ok(first.counts[0].at-first.removed[0].at>=570,'at least 600ms walking, allowing one frame of observer scheduling');
    await wait(c,'globalThis.__dTiming.carRemovedAt!==null',20000);
    evidence.arrivalAndDeparture=await inspect(c);const timing=evidence.arrivalAndDeparture.timing,zero=timing.counts.find(x=>x.value===0);assert.ok(zero);assert.ok(timing.carRemovedAt-zero.at>=520,'visible slot remains for the full 120ms gulp + 420ms departure');assert.ok(evidence.arrivalAndDeparture.maxWalkers<=4);
    const moves=await c.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)})).levels[0].snapshot.state.moves`);assert.equal(moves,1,'one click dispatches exactly one car');
    const drag=await c.eval("(()=>{const b=document.querySelector('#queue>button:not(:disabled)'),r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()");
    await c.send('Input.dispatchMouseEvent',{type:'mousePressed',x:drag.x,y:drag.y,button:'left',buttons:1,clickCount:1});await c.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:drag.x+18,y:drag.y,buttons:1});await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:drag.x+18,y:drag.y,button:'left',buttons:0,clickCount:1});await sleep(150);
    assert.equal(await c.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)})).levels[0].snapshot.state.moves`),moves,'dragging is not a dispatch');evidence.clickOnly={oneClickMoves:moves,dragAddsMoves:0};
    // Inject only on the NEXT navigation, after the old pagehide save; then remove.
    const lostInit=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(fixture.campaign))})`});
    const origin=await c.eval('performance.timeOrigin');await c.send('Page.reload');await wait(c,`performance.timeOrigin!==${origin}&&(${ready})&&document.getElementById('desk').dataset.status==='lost'`);await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:lostInit.identifier});
    await c.eval('document.fonts.ready');await sleep(800);evidence.lost=await inspect(c);checkLayout(evidence.lost);assert.equal(evidence.lost.parked,5);assert.equal(evidence.lost.fullVisible,true);assert.equal(evidence.lost.rescueNeeded,true);
    evidence.screenshots.push(await shot(c,`d-${width}-lost5.png`));
    await c.eval("document.getElementById('rescue').click()");await wait(c,"document.getElementById('desk').dataset.status==='playing'&&document.querySelectorAll('#parking .parked').length===2&&document.getElementById('desk').getAttribute('aria-busy')==='false'");
    evidence.rescue=await inspect(c);checkLayout(evidence.rescue);assert.equal(evidence.rescue.parked,2);assert.equal(evidence.rescue.fullVisible,false);
    evidence.screenshots.push(await shot(c,`d-${width}-rescue2.png`));
    evidence.errors=c.events.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails);assert.equal(evidence.errors.length,0);
    evidence.externalRequests=c.events.filter(e=>e.method==='Network.requestWillBeSent'&&/^https?:/.test(e.params.request.url)).map(e=>e.params.request.url);assert.equal(evidence.externalRequests.length,0,'single file needs no external resources');
    evidence.status='PASS';return evidence;
  }catch(error){evidence.status='FAILED';evidence.error=error.stack;return evidence;}
  finally{c?.close();chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(1500)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');await rm(profile,{recursive:true,force:true}).catch(()=>{});}
}

await mkdir(out,{recursive:true});const bytes=await readFile(file);
const report={startedAt:new Date().toISOString(),status:'RUNNING',file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),provenance:'Fresh isolated desktop Chrome per size, file:// single-file build, native CPU and mobile viewport emulation. Canvas instrumentation only counts drawn people in this functional QA; this is not a performance or phone-device benchmark. The lost state is built by real dispatch/tick calls and restored once on the next navigation.',cases:[],pending:['iPhone/Android physical FPS and ten-minute play','native share','sound quality and mute switch']};
try{
  const fixture=legalLostFixture();report.fixture={actions:fixture.actions,snapshot:fixture.campaign.levels[0].snapshot};
  for(const [width,height]of[[320,568],[390,844]]){const result=await run(width,height,fixture);report.cases.push(result);console.log(JSON.stringify({width,status:result.status,error:result.error}));if(result.status!=='PASS')throw Error(result.error);}
  report.status='LAYOUT_CLICK_WALK_ARRIVAL_FILE_RESCUE_PASS_DEVICE_PENDING';
}catch(error){report.status='FAILED';report.error=error.stack;process.exitCode=1;}
finally{report.completedAt=new Date().toISOString();await writeFile(join(out,'d-browser-qa.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,report:join(out,'d-browser-qa.json')}));}
