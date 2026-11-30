import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// Desktop DOM/input acceptance only. Never attach to a user's Chrome profile.
// Run serially with visual/performance QA: this script launches its own Chrome.
const options = {};
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i];
  if (key === '--help') {
    console.log('node scripts/e-accessibility-qa.mjs [--file dist/single.html] [--out docs/acceptance/E-accessibility] [--case dynamic-reduced-motion] [--width 390] [--diagnostic true]');
    process.exit(0);
  }
  if (!['--file', '--out', '--case', '--width', '--diagnostic'].includes(key) || !process.argv[i + 1]) throw Error('Invalid option: ' + key);
  options[key] = process.argv[++i];
}
const file = resolve(options['--file'] || 'dist/single.html');
const out = resolve(options['--out'] || 'docs/acceptance/E-accessibility');
const STORAGE = 'catshop-desk-c-v2';
const caseNames=['keyboard-dialog','touch','reduced-motion','in-flight-resize','dynamic-reduced-motion','background-visibility','storage-denied'];
if(options['--case']&&!caseNames.includes(options['--case']))throw Error('Unknown --case');
if(options['--width']&&!['320','390'].includes(options['--width']))throw Error('--width must be 320 or 390');
if(options['--diagnostic']&&options['--diagnostic']!=='true')throw Error('--diagnostic must be true');
if(options['--diagnostic']&&options['--case']!=='dynamic-reduced-motion')throw Error('--diagnostic requires --case dynamic-reduced-motion');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const READY = "document.readyState==='complete'&&document.querySelectorAll('#queue>button').length===4&&typeof globalThis.__catshopQA?.snapshot==='function'";
const IDLE = "document.getElementById('desk').getAttribute('aria-busy')==='false'";
const campaign = () => ({version: 2, currentLevel: 0, levels: {}, stickers: {}, noteDismissed: true,
  settings: {speed: 1, vibration: false, sound: false, volume: .35}});

class CDP {
  constructor(ws) {
    this.ws = ws; this.next = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id) { this.events.push(message); return; }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(message.id);
      if (message.error) pending.reject(Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('CDP connection timed out')), 10000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, {once: true});
      ws.addEventListener('error', error => { clearTimeout(timer); reject(error); }, {once: true});
    });
    return new CDP(ws);
  }
  send(method, params = {}, timeout = 20000) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error(method + ' timed out')); }, timeout);
      this.pending.set(id, {resolve, reject, timer});
      this.ws.send(JSON.stringify({id, method, params}));
    });
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  close() {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(Error('CDP closed')); }
    this.pending.clear(); this.ws.close();
  }
}
async function wait(c, expression, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await c.eval(expression);
    if (value) return value;
    await sleep(25);
  }
  throw Error('Timed out waiting for: ' + expression);
}
async function screenshot(c, name) {
  await c.eval('document.fonts.ready');
  const {data} = await c.send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
  await writeFile(join(out, name), Buffer.from(data, 'base64'));
  return name;
}

// Read-only event observers. The animate wrapper records and delegates unchanged;
// it never forces animation timing, input acceptance, counters, or engine state.
const observers = `(() => {
  globalThis.__eAccess = {inputs: [], visibility: [], animate: [], storage: {get: 0, set: 0}, pageErrors: [], raf: {count:0,lastT:null,samples:[]}};
  let lastFrameSample=-Infinity;
  function observeFrame(t){__eAccess.raf.count++;__eAccess.raf.lastT=t;if(t-lastFrameSample>=50){__eAccess.raf.samples.push({t,count:__eAccess.raf.count});lastFrameSample=t;}requestAnimationFrame(observeFrame);}
  requestAnimationFrame(observeFrame);
  window.addEventListener('error',event=>__eAccess.pageErrors.push({at:performance.now(),kind:'error',message:event.message,file:event.filename,line:event.lineno,column:event.colno,stack:event.error?.stack}));
  window.addEventListener('unhandledrejection',event=>__eAccess.pageErrors.push({at:performance.now(),kind:'unhandledrejection',message:String(event.reason),stack:event.reason?.stack}));
  const originalAnimate = Element.prototype.animate;
  if (originalAnimate) Element.prototype.animate = function(...args) {
    __eAccess.animate.push({at: performance.now(), id: this.id, className: String(this.className), options: args[1]});
    return originalAnimate.apply(this, args);
  };
  for (const type of ['keydown', 'keypress', 'keyup', 'click', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    document.addEventListener(type, event => {
      const target = event.target.closest?.('button,input');
      __eAccess.inputs.push({at: performance.now(), type, trusted: event.isTrusted, key: event.key,
        detail: event.detail, target: target?.id || target?.dataset.action || target?.dataset.lane || event.target.id});
    }, {capture: true, passive: true});
  }
  document.addEventListener('visibilitychange', () => {
    __eAccess.visibility.push({at: performance.now(), state: document.visibilityState, hidden: document.hidden});
  });
})();`;
const storageFailure = `(() => {
  // Deliberate QA fault injection, only in a separate, empty, temporary profile.
  Object.defineProperty(Storage.prototype, 'getItem', {configurable: true, value() {
    __eAccess.storage.get++; throw new DOMException('QA simulated read denial', 'SecurityError');
  }});
  Object.defineProperty(Storage.prototype, 'setItem', {configurable: true, value() {
    __eAccess.storage.set++; throw new DOMException('QA simulated write denial', 'QuotaExceededError');
  }});
})();`;

async function bringVisible(c,label='foreground-precondition'){
  const before=await c.eval('({at:performance.now(),hidden:document.hidden,state:document.visibilityState,url:location.href})');
  let targets=null;
  if(before.hidden){
    try{targets=(await c.send('Target.getTargets')).targetInfos;}catch(error){targets={unavailable:String(error)};}
  }
  if(!c.targetId)c.targetId=(await c.send('Target.getTargetInfo')).targetInfo.targetId;
  await c.send('Target.activateTarget',{targetId:c.targetId});await c.send('Page.bringToFront');
  await wait(c,"!document.hidden&&document.visibilityState==='visible'",3500);
  if(before.hidden)await c.eval(`__eAccess.foregroundRestores=(__eAccess.foregroundRestores||[]).concat(${JSON.stringify({label,before,currentTargetId:c.targetId,targets,cause:'Native visibility changed; cause is not exposed by the protocol. Target list recorded before real activation.'})})`);
  return before;
}
async function foreground(c,label){
  if(await c.eval('document.hidden'))await bringVisible(c,label);
  assert.equal(await c.eval("document.visibilityState==='visible'&&!document.hidden"),true,'native visible precondition: '+label);
}

async function fresh(c, label, {reduced = false, storageDenied = false} = {}) {
  await c.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference'}]});
  const seed = storageDenied ? storageFailure : `localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(campaign()))});localStorage.removeItem('catshop-desk-b-v1');`;
  const {identifier} = await c.send('Page.addScriptToEvaluateOnNewDocument', {source: observers + '\n' + seed});
  try {
    const url = pathToFileURL(file); url.searchParams.set('qa', '1'); url.searchParams.set('accessibility', label);
    await c.send('Page.navigate', {url: url.href});
    await bringVisible(c,'fresh-page');
    await wait(c, READY);
    await c.eval('document.fonts.ready');
    await wait(c, IDLE);
  } finally { await c.send('Page.removeScriptToEvaluateOnNewDocument', {identifier}); }
}
async function inspect(c, {readSave = true} = {}) {
  return c.eval(`(() => {
    const box = node => {const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const modal = document.getElementById('modal'), active = document.activeElement;
    const controls = [...modal.querySelectorAll('button:not(:disabled),input:not(:disabled),[tabindex="0"]')];
    let saved = null; ${readSave ? `try {const campaign = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)}) || 'null');saved=campaign?.levels?.[campaign.currentLevel]?.snapshot?.state || null;} catch {}` : ''}
    return {at:performance.now(),qa:__catshopQA.snapshot(),events:__catshopQA.events(),saved,
      overlay:!document.getElementById('overlay').hidden,inert:document.querySelector('.scene').inert,
      active:{id:active.id,action:active.dataset.action||null,inModal:modal.contains(active),index:controls.indexOf(active)},
      modal:{role:modal.getAttribute('role'),ariaModal:modal.getAttribute('aria-modal'),labelledby:modal.getAttribute('aria-labelledby'),
        title:document.getElementById(modal.getAttribute('aria-labelledby'))?.textContent,rect:box(modal),
        controls:controls.map(node=>({id:node.id,action:node.dataset.action||null,...box(node)}))},
      viewport:{width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth},
      counters:[...document.querySelectorAll('#parking .car')].map(node=>({id:node.dataset.carId,value:Number(node.querySelector('.car-count').textContent)})),
      fronts:[...document.querySelectorAll('#queue>button')].map(node=>({lane:Number(node.dataset.lane),id:node.querySelector(':scope>.car')?.dataset.carId,capacity:Number(node.querySelector(':scope>.car .car-count')?.textContent)})),
      reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
      animationCount:document.getAnimations().length,travelling:document.querySelectorAll('.travelling-car,.departing-car').length,
      decoration:{walking:document.getElementById('desk').classList.contains('has-walkers'),approach:document.querySelectorAll('.tin-bay.approach').length,doors:document.querySelectorAll('.car.door-open').length},
      visibility:{state:document.visibilityState,hidden:document.hidden},observations:structuredClone(__eAccess),live:document.getElementById('live').textContent};
  })()`);
}

const keyMeta = key => {
  const special = {Tab:['Tab',9],Escape:['Escape',27],Enter:['Enter',13],' ':['Space',32]};
  const [code, virtual] = special[key] || [/^[0-9]$/.test(key) ? 'Digit'+key : 'Key'+key.toUpperCase(), key.toUpperCase().charCodeAt(0)];
  return {key,code,windowsVirtualKeyCode:virtual};
};
async function key(c, value, {shift = false} = {}) {
  await foreground(c,'keyboard-'+value);
  const params = {...keyMeta(value),modifiers:shift?8:0};
  const text=value==='Enter'?'\r':value===' '?' ':undefined;
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',...params,...(text?{text,unmodifiedText:text}:{})});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',...params});
}
async function focus(c, selector) {
  assert.equal(await c.eval(`(() => {const node=document.querySelector(${JSON.stringify(selector)});if(!node||node.disabled)return false;node.focus();return document.activeElement===node;})()`), true, 'control accepts keyboard focus: '+selector);
}
async function center(c, selector) {
  return c.eval(`(() => {const node=document.querySelector(${JSON.stringify(selector)});if(!node||node.disabled)throw Error('Missing/disabled '+${JSON.stringify(selector)});const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function mouseClick(c, selector) {
  await foreground(c,'mouse-'+selector);
  const point = await center(c, selector);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...point});
  await c.send('Input.dispatchMouseEvent', {type:'mousePressed',...point,button:'left',clickCount:1});
  await c.send('Input.dispatchMouseEvent', {type:'mouseReleased',...point,button:'left',clickCount:1});
}
async function touch(c, selector, dx = 0, dy = 0) {
  await foreground(c,'touch-'+selector);
  const point = await center(c, selector), make = (x,y) => [{x,y,id:1,radiusX:4,radiusY:4,force:1}];
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:make(point.x,point.y)});
  for (let step = 1; step <= 3; step++) {
    await sleep(25);
    await c.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:make(point.x+dx*step/3,point.y+dy*step/3)});
  }
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
}
const walkerState = state => state.qa.walkers.map(p => [p.id,p.x,p.y,p.distance,p.stage,p.pose]);
const counts = state => state.events.reduce((acc,event) => {acc[event.type]=(acc[event.type]||0)+1;return acc;}, {});
function noOverflow(state) { assert.equal(state.viewport.scrollWidth,state.viewport.width,'viewport has no horizontal overflow'); }
function cleanPresentation(state) {
  assert.equal(state.qa.fxCount,0); assert.ok(state.qa.slots.every(car=>!car));
  assert.deepEqual(state.decoration,{walking:false,approach:0,doors:0});
}
function passengerLedger(state){
  const launches=state.events.filter(event=>event.type==='launch'),arrivals=state.events.filter(event=>event.type==='arrival');
  const sent=new Set(launches.map(event=>event.id)),received=new Set(arrivals.map(event=>event.id));
  assert.equal(sent.size,launches.length,'each passenger launches once');assert.equal(received.size,arrivals.length,'each passenger arrives once');
  assert.ok(arrivals.every(event=>sent.has(event.id)),'arrival belongs to a real launch');
  assert.ok(state.qa.walkers.every(person=>sent.has(person.id)&&!received.has(person.id)),'active walkers are neither lost nor already counted');
  assert.equal(launches.length,arrivals.length+state.qa.fxCount,'every launched passenger is walking or has arrived');
  assert.equal(state.qa.slots.filter(Boolean).reduce((sum,car)=>sum+car.pendingArrivals,0),state.qa.fxCount,'pending car counts agree with actual people');
  return{launched:launches.length,arrived:arrivals.length,walking:state.qa.fxCount};
}
function carCountFollowsArrivals(state,model){
  const arrivals=state.events.filter(event=>event.type==='arrival'&&event.carId===model.id),counter=state.counters.find(counter=>counter.id===model.id);
  if(counter)assert.equal(counter.value,model.capacity-arrivals.length,'counter follows the actual arrival callbacks');
  return arrivals;
}
const passengerRecord=state=>({at:state.at,viewport:state.viewport,qa:state.qa,counters:state.counters,events:counts(state)});
async function finishCar(c,model,{timeout=22000,reduced=false,cap=4}={}){
  const samples=[],start=Date.now();let done=false;
  while(Date.now()-start<timeout){
    const state=await inspect(c);passengerLedger(state);const arrivals=carCountFollowsArrivals(state,model);samples.push(passengerRecord(state));
    assert.ok(state.qa.fxCount<=cap,'original concurrent-passenger cap survives the environment change');
    if(reduced){assert.equal(state.qa.fxCount,0);assert.equal(state.animationCount,0);}
    if(arrivals.length===model.capacity&&!state.qa.slots.some(car=>car?.id===model.id)){done=true;break;}
    await sleep(30);
  }
  assert.equal(done,true,'all original passengers finish and the full vehicle leaves');
  const final=await inspect(c),arrivals=carCountFollowsArrivals(final,model);assert.equal(arrivals.length,model.capacity);assert.equal(arrivals.at(-1).remaining,0);
  return{samples,final};
}

async function keyboardDialogCase(c, width) {
  await fresh(c, width+'-keyboard-dialog');
  await key(c,'1');
  await wait(c, IDLE+"&&__catshopQA.snapshot().fxCount>0");
  let state = await inspect(c);
  assert.equal(state.saved.moves,1,'a trusted digit key dispatches exactly one vehicle');
  assert.equal(state.qa.slots.filter(Boolean).length,1);
  await foreground(c,'keyboard-radio-before-focus');await focus(c,'#radio');await key(c,'Enter');
  await wait(c,"!document.getElementById('overlay').hidden");
  await foreground(c,'keyboard-radio-after-activation');
  const paused = await inspect(c); noOverflow(paused);
  assert.ok(paused.observations.inputs.some(event=>event.type==='click'&&event.target==='radio'&&event.trusted),'keyboard activation produces a real trusted radio button click');
  assert.equal(paused.visibility.hidden,false,'keyboard dialog is verified in the native foreground');
  assert.equal(paused.modal.role,'dialog'); assert.equal(paused.modal.ariaModal,'true');
  assert.equal(paused.modal.labelledby,'paper-title'); assert.ok(paused.modal.title?.trim());
  assert.equal(paused.inert,true); assert.equal(paused.qa.paused,true); assert.ok(paused.active.inModal);
  assert.ok(paused.modal.controls.length>=5);
  assert.ok(paused.modal.controls.every(control=>control.width>=43.9&&control.height>=43.9),'dialog controls have real 44px DOM hit areas');
  const tabs=[];
  // openModal initially focuses its first visible control. Check both wrap ends
  // through trusted Tab keys, then visit every focusable control twice.
  assert.equal(paused.active.index,0);
  await key(c,'Tab',{shift:true}); let tab=await inspect(c);tabs.push(tab.active);
  assert.equal(tab.active.index,paused.modal.controls.length-1,'Shift+Tab wraps to last dialog control');
  await key(c,'Tab');tab=await inspect(c);tabs.push(tab.active);assert.equal(tab.active.index,0,'Tab wraps to first');
  for(let i=0;i<paused.modal.controls.length*2;i++){await key(c,'Tab');tab=await inspect(c);tabs.push(tab.active);assert.equal(tab.active.inModal,true,'Tab never reaches background');}
  for(const value of ['u','p','1','2','3','4','h','U','P','H'])await key(c,value);
  await sleep(250);
  const guarded=await inspect(c);
  assert.equal(guarded.overlay,true);assert.equal(guarded.modal.title,paused.modal.title);
  assert.deepEqual(guarded.saved,paused.saved,'background engine does not respond to guarded keys');
  assert.deepEqual(walkerState(guarded),walkerState(paused),'paused walkers stay still during keyboard guard checks');
  assert.deepEqual(counts(guarded),counts(paused),'paused keys neither launch nor deliver passengers');
  await screenshot(c,`e-${width}-pause-keyboard.png`);
  await key(c,'Escape');const closed=await inspect(c);
  assert.equal(closed.overlay,false);assert.equal(closed.inert,false);assert.equal(closed.active.id,'radio','Escape restores the exact trigger focus');
  assert.ok(closed.observations.inputs.filter(event=>event.type==='keydown').every(event=>event.trusted),'keyboard events were browser-trusted CDP input');
  return {status:'PASS',singleDigitMoves:state.saved.moves,dialog:paused.modal,tabFocusSequence:tabs,guardedKeys:['U','P','1','2','3','4','H'],escapeFocus:closed.active,screenshot:`e-${width}-pause-keyboard.png`};
}

async function touchCase(c,width){
  const gestures=[];
  for(const [name,dx,dy,expected]of[['tap',0,0,1],['five-pixel-jitter',3,4,1],['short-scroll-gesture',0,-26,0]]){
    await fresh(c,`${width}-${name}`);
    await touch(c,'#queue>button[data-lane="0"]',dx,dy);
    await sleep(650);await wait(c,IDLE);
    const state=await inspect(c);noOverflow(state);
    assert.equal(state.saved?.moves??0,expected,`${name} dispatches exactly ${expected} vehicle(s)`);
    assert.equal(state.qa.slots.filter(Boolean).length,expected);
    const inputs=state.observations.inputs.filter(event=>event.type.startsWith('touch')||event.type==='click');
    assert.ok(inputs.some(event=>event.type==='touchstart'&&event.trusted),'real emulated touch was delivered');
    assert.ok(inputs.every(event=>event.trusted),'no dispatchEvent/click() input substitute');
    if(expected)assert.equal(inputs.filter(event=>event.type==='click').length,1,'one native compatibility click, never a double dispatch');
    gestures.push({name,dx,dy,expectedMoves:expected,moves:state.saved?.moves??0,inputs});
  }
  return {status:'PASS',method:'Desktop Chrome trusted touch emulation; 26px gesture checks cancellation, not physical phone scrolling.',gestures};
}

async function reducedMotionCase(c,width){
  await fresh(c,width+'-reduced-motion',{reduced:true});
  const initial=await inspect(c),model=initial.fronts[0];assert.equal(initial.reduced,true);assert.ok(model.capacity>0);
  await key(c,'1');const samples=[],start=Date.now();let done=false;
  while(Date.now()-start<12000){
    const state=await inspect(c);samples.push(state);
    assert.equal(state.qa.fxCount,0,'reduced motion does not display moving passengers');
    assert.equal(state.travelling,0,'reduced motion does not create a travelling vehicle');
    assert.equal(state.animationCount,0,'no CSS or Web Animations are running');
    assert.equal(state.observations.animate.length,0,'complex Web Animations are not merely missed between samples');
    const arrivals=state.events.filter(event=>event.type==='arrival'&&event.carId===model.id);
    const counter=state.counters.find(counter=>counter.id===model.id);
    if(counter)assert.equal(counter.value,model.capacity-arrivals.length,'counter follows actual arrival callbacks in reduced motion');
    if(arrivals.length===model.capacity&&!state.qa.slots.some(car=>car?.id===model.id)){done=true;break;}
    await sleep(25);
  }
  assert.equal(done,true,'the last arrival still releases the vehicle with reduced motion');
  const final=samples.at(-1),arrivals=final.events.filter(event=>event.type==='arrival'&&event.carId===model.id);
  assert.equal(arrivals.length,model.capacity);assert.equal(arrivals.at(-1).remaining,0);assert.equal(new Set(arrivals.map(event=>event.id)).size,model.capacity);
  cleanPresentation(final);
  await screenshot(c,`e-${width}-reduced-motion.png`);
  // Undo and restart remain real input operations; no engine or clock override.
  await fresh(c,width+'-reduced-cancel',{reduced:true});await key(c,'1');
  await wait(c,"__catshopQA.snapshot().remaining<1216&&"+IDLE);
  await key(c,'u');let canceled=await inspect(c);assert.equal(canceled.qa.remaining,1216);cleanPresentation(canceled);
  const undoEvents=canceled.events.length;await sleep(1100);canceled=await inspect(c);assert.equal(canceled.events.length,undoEvents,'no canceled arrival appears later');
  await key(c,'1');await wait(c,"__catshopQA.snapshot().remaining<1216&&"+IDLE);
  await mouseClick(c,'#restart');await wait(c,"!document.getElementById('overlay').hidden");await mouseClick(c,'[data-action="restart-confirm"]');
  await wait(c,IDLE);const restarted=await inspect(c);assert.equal(restarted.qa.remaining,1216);cleanPresentation(restarted);
  const restartEvents=restarted.events.length;await sleep(1100);assert.equal((await inspect(c)).events.length,restartEvents,'restart cannot deliver a canceled reduced-motion passenger');
  await writeFile(join(out,`e-${width}-reduced-samples.json`),JSON.stringify(samples.map(state=>({at:state.at,qa:state.qa,counters:state.counters,events:counts(state),animationCount:state.animationCount})),null,2)+'\n');
  return{status:'PASS',capacity:model.capacity,arrivals:arrivals.length,allCountsFollowArrivals:true,noComplexAnimations:true,undoCancels:true,restartCancels:true,samples:`e-${width}-reduced-samples.json`,screenshot:`e-${width}-reduced-motion.png`};
}

async function resizeWhileWalkingCase(c,width,height){
  await fresh(c,width+'-in-flight-resize');
  const initial=await inspect(c),model=initial.fronts[0];await key(c,'1');
  await wait(c,IDLE+"&&__catshopQA.snapshot().fxCount>=3");
  const changes=[],samples=[];
  const other=width===390?[320,568]:[390,844];
  try{
    for(const [nextWidth,nextHeight]of[other,[width,height]]){
      await foreground(c,'in-flight-resize-'+nextWidth);
      const before=await inspect(c);passengerLedger(before);assert.ok(before.qa.fxCount>0,'resize happens during actual walking');
      const oldPeople=new Map(before.qa.walkers.map(person=>[person.id,person]));
      await c.send('Emulation.setDeviceMetricsOverride',{width:nextWidth,height:nextHeight,deviceScaleFactor:2,mobile:true});
      await wait(c,`innerWidth===${nextWidth}&&Math.abs(__catshopQA.snapshot().geometry.boardRect.width-${before.qa.geometry.boardRect.width})>1&&__catshopQA.snapshot().walkers.every(person=>Math.abs(person.size-Math.max(12,__catshopQA.snapshot().geometry.boardRect.width/32*1.65))<.000001)`);
      const after=await inspect(c);noOverflow(after);const ledger=passengerLedger(after),cell=after.qa.geometry.boardRect.width/32,expectedSize=Math.max(12,cell*1.65);
      assert.ok(after.qa.fxCount<=4);assert.equal(after.qa.speed,before.qa.speed,'resizing does not change collection speed');
      const received=new Set(after.events.filter(event=>event.type==='arrival').map(event=>event.id));
      for(const id of oldPeople.keys())assert.ok(after.qa.walkers.some(person=>person.id===id)||received.has(id),'every pre-resize person remains active or arrives exactly once');
      const retained=after.qa.walkers.filter(person=>oldPeople.has(person.id));
      assert.ok(retained.length>0,'the test observed existing walkers after the actual viewport resize');
      for(const person of after.qa.walkers)assert.ok(Math.abs(person.size-expectedSize)<.000001,'every active person uses the new cell-derived size');
      for(const person of retained)assert.equal(person.totalDuration,oldPeople.get(person.id).totalDuration,'resize retains the original walking/arrival duration');
      changes.push({from:before.viewport,to:after.viewport,oldCell:before.qa.geometry.boardRect.width/32,newCell:cell,expectedSize,retainedIds:retained.map(person=>person.id),ledger});
      samples.push(passengerRecord(before),passengerRecord(after));
    }
    const finished=await finishCar(c,model);samples.push(...finished.samples);cleanPresentation(finished.final);
    await screenshot(c,`e-${width}-resize-finished.png`);
    await writeFile(join(out,`e-${width}-resize-samples.json`),JSON.stringify(samples,null,2)+'\n');
    return{status:'PASS',method:'Real CDP viewport changes during in-flight walking; no synthetic resize event or game-state mutation. This is desktop viewport emulation, not physical device rotation.',changes,capacity:model.capacity,allOriginalArrivals:true,cap:4,samples:`e-${width}-resize-samples.json`,screenshot:`e-${width}-resize-finished.png`};
  }finally{
    await c.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true});
  }
}

async function dynamicReducedMotionCase(c,width){
  await fresh(c,width+'-dynamic-reduced-motion');const initial=await inspect(c),model=initial.fronts[0];assert.equal(initial.reduced,false);
  await key(c,'1');await wait(c,IDLE+"&&__catshopQA.snapshot().fxCount>=3");
  await foreground(c,'dynamic-media-before-radio');await mouseClick(c,'#radio');await wait(c,"!document.getElementById('overlay').hidden");
  await foreground(c,'dynamic-media-before-preference');
  const paused=await inspect(c);passengerLedger(paused);assert.ok(paused.qa.fxCount>=1);const ids=paused.qa.walkers.map(person=>person.id);
  assert.ok(paused.observations.inputs.some(event=>event.type==='click'&&event.target==='radio'&&event.trusted),'dynamic preference test opens pause through one real mouse click');
  assert.equal(paused.visibility.hidden,false);
  const checkpoints={paused};
  const checkpointFile=join(out,`e-${width}-dynamic-reduce-checkpoints.json`);
  await writeFile(checkpointFile,JSON.stringify(checkpoints,null,2)+'\n');
  await c.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await wait(c,"matchMedia('(prefers-reduced-motion: reduce)').matches");await foreground(c,'dynamic-media-after-preference');
  await wait(c,'__catshopQA.snapshot().walkers.every(person=>person.totalDuration===0)');await sleep(1100);await foreground(c,'dynamic-media-paused-observation');
  const changedWhilePaused=await inspect(c);passengerLedger(changedWhilePaused);
  checkpoints.changedWhilePaused=changedWhilePaused;await writeFile(checkpointFile,JSON.stringify(checkpoints,null,2)+'\n');
  assert.equal(changedWhilePaused.qa.paused,true);assert.equal(changedWhilePaused.overlay,true);
  assert.deepEqual(changedWhilePaused.qa.walkers.map(person=>person.id),ids,'turning reduce on during pause does not silently discard people');
  assert.deepEqual(counts(changedWhilePaused),counts(paused),'changing the preference during pause cannot launch or deliver passengers');
  assert.deepEqual(changedWhilePaused.counters,paused.counters);assert.deepEqual(changedWhilePaused.saved,paused.saved);
  assert.equal(changedWhilePaused.animationCount,0,'existing visual animations stop when reduce is enabled');
  const animateCount=changedWhilePaused.observations.animate.length;
  await key(c,'Escape');
  checkpoints.immediatelyAfterEscape=await inspect(c);await writeFile(checkpointFile,JSON.stringify(checkpoints,null,2)+'\n');
  if(options['--diagnostic']){
    const start=Date.now(),frameStart=checkpoints.immediatelyAfterEscape.observations.raf.count,samples=[];
    while(Date.now()-start<1600){
      const state=await inspect(c),elapsed=Date.now()-start;samples.push({elapsedMs:elapsed,state});
      if(!checkpoints.afterTwoObservedFrames&&state.observations.raf.count-frameStart>=2)checkpoints.afterTwoObservedFrames={elapsedMs:elapsed,state};
      if(!checkpoints.after500ms&&elapsed>=500)checkpoints.after500ms={elapsedMs:elapsed,state};
      if(!checkpoints.after1500ms&&elapsed>=1500)checkpoints.after1500ms={elapsedMs:elapsed,state};
      await writeFile(checkpointFile,JSON.stringify({...checkpoints,diagnosticSamples:samples,runtimeExceptions:c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails)},null,2)+'\n');
      await sleep(50);
    }
    const final=samples.at(-1).state,delivered=ids.every(id=>final.events.some(event=>event.type==='arrival'&&event.id===id));
    if(!checkpoints.afterTwoObservedFrames)checkpoints.afterTwoObservedFrames={notObserved:true};
    await writeFile(checkpointFile,JSON.stringify({...checkpoints,diagnosticSamples:samples,runtimeExceptions:c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails)},null,2)+'\n');
    await screenshot(c,`e-${width}-dynamic-reduce-diagnostic.png`);
    return{status:'DIAGNOSTIC_ONLY',originalIds:ids,originalDeliveriesObserved:delivered,fxCount:final.qa.fxCount,paused:final.qa.paused,slots:final.qa.slots,reduced:final.reduced,visibility:final.visibility,raf:final.observations.raf,pageErrors:final.observations.pageErrors,checkpointFile:`e-${width}-dynamic-reduce-checkpoints.json`,screenshot:`e-${width}-dynamic-reduce-diagnostic.png`};
  }
  await wait(c,`!__catshopQA.snapshot().paused&&__catshopQA.snapshot().fxCount===0&&${JSON.stringify(ids)}.every(id=>__catshopQA.events().some(event=>event.type==='arrival'&&event.id===id))`);
  const resumed=await inspect(c);passengerLedger(resumed);carCountFollowsArrivals(resumed,model);
  assert.equal(resumed.qa.speed,paused.qa.speed);assert.equal(resumed.observations.animate.length,animateCount,'reduce-mode resume adds no complex Web Animations');
  for(const id of ids)assert.equal(resumed.events.filter(event=>event.type==='arrival'&&event.id===id).length,1,'each original paused person is delivered exactly once after resume');
  const finished=await finishCar(c,model,{reduced:true});cleanPresentation(finished.final);
  assert.equal(finished.final.observations.animate.length,animateCount);await screenshot(c,`e-${width}-dynamic-reduce-finished.png`);
  await c.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  await wait(c,"!matchMedia('(prefers-reduced-motion: reduce)').matches");
  await c.eval('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const beforeNew=await inspect(c),nextLane=await c.eval(`(()=>{const saved=JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)})),snapshot=saved.levels[saved.currentLevel].snapshot;return snapshot.solution[snapshot.state.moves];})()`);
  assert.ok(Number.isInteger(nextLane)&&nextLane>=0&&nextLane<4,'next real generated-solution step selects a collecting vehicle');
  const next=beforeNew.fronts[nextLane];assert.ok(next?.id);await key(c,String(nextLane+1));
  await wait(c,IDLE+"&&__catshopQA.snapshot().fxCount>0");const animated=await inspect(c);passengerLedger(animated);
  assert.equal(animated.reduced,false);assert.equal(animated.qa.speed,paused.qa.speed);assert.ok(animated.observations.animate.length>beforeNew.observations.animate.length,'new vehicle again uses actual Web Animations after reduce is switched off');
  assert.ok(animated.qa.walkers.some(person=>person.carId===next.id&&person.totalDuration>=900),'new passengers again use the normal slow walking duration');assert.ok(animated.qa.fxCount<=4);
  await wait(c,`__catshopQA.events().some(event=>event.type==='arrival'&&event.carId===${JSON.stringify(next.id)})`);
  const arrived=await inspect(c);passengerLedger(arrived);carCountFollowsArrivals(arrived,next);
  const firstLaunch=arrived.events.find(event=>event.type==='launch'&&event.carId===next.id),firstArrival=arrived.events.find(event=>event.type==='arrival'&&event.carId===next.id);
  assert.ok(firstArrival.at-firstLaunch.at>=850,'restored normal motion is visible over time rather than an immediate arrival');
  await writeFile(join(out,`e-${width}-dynamic-reduce-samples.json`),JSON.stringify({paused:passengerRecord(paused),changedWhilePaused:passengerRecord(changedWhilePaused),resumed:passengerRecord(resumed),reducedFinish:finished.samples,normalAgain:passengerRecord(animated),normalArrival:passengerRecord(arrived)},null,2)+'\n');
  return{status:'PASS',method:'Real prefers-reduced-motion media change during a real paused trip, then switched off again; no reload or game flag override.',pausedIds:ids,noPausedArrivals:true,originalPassengersDeliveredOnce:true,reducedCarFinished:true,normalVehicleRestored:next.id,normalFirstArrivalDelayMs:firstArrival.at-firstLaunch.at,samples:`e-${width}-dynamic-reduce-samples.json`,screenshot:`e-${width}-dynamic-reduce-finished.png`};
}

async function backgroundCase(c,width,port){
  await fresh(c,width+'-background');await key(c,'1');
  await wait(c,IDLE+"&&__catshopQA.snapshot().fxCount>=2");
  let other;
  try{
    const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT',signal:AbortSignal.timeout(10000)})).json();
    other=await CDP.open(target.webSocketDebuggerUrl);await other.send('Page.enable');await other.send('Page.bringToFront');
    let hidden;
    try{hidden=await wait(c,"document.hidden&&document.visibilityState==='hidden'",3500);}catch{
      return{status:'NOT_VERIFIED',reason:'This desktop headless Chrome did not generate a real hidden state after bringing another target to front. No document.hidden or visibility event was forged.',observed:await c.eval('({state:document.visibilityState,events:__eAccess.visibility})')};
    }
    assert.equal(hidden,true);
    await wait(c,"__catshopQA.snapshot().paused&&!document.getElementById('overlay').hidden");
    const paused=await inspect(c);assert.ok(paused.qa.walkers.length>=1,'real in-flight passengers were present when hidden');
    await sleep(1100);const still=await inspect(c);
    assert.deepEqual(walkerState(still),walkerState(paused),'real background visibility freezes existing people');
    assert.deepEqual(counts(still),counts(paused));assert.equal(still.saved.moves,paused.saved.moves);
    await c.send('Page.bringToFront');await wait(c,"document.visibilityState==='visible'");
    const visible=await inspect(c);assert.equal(visible.qa.paused,true);assert.equal(visible.overlay,true,'returning from background requires explicit resume');
    assert.deepEqual(walkerState(visible),walkerState(paused));
    await key(c,'Escape');await sleep(150);const resumed=await inspect(c);
    assert.equal(resumed.qa.paused,false);assert.equal(resumed.saved.moves,paused.saved.moves);
    const beforeArrivals=counts(paused).arrival||0;assert.equal(counts(resumed).arrival||0,beforeArrivals,'old passengers do not instantly jump to the car after hidden time');
    assert.ok((counts(resumed).launch||0)-(counts(paused).launch||0)<=2,'resume does not flush a hidden-time launch backlog');
    assert.ok(resumed.qa.walkers.some(person=>paused.qa.walkers.some(old=>old.id===person.id)),'existing walkers continue instead of being replaced');
    await screenshot(c,`e-${width}-background-resume.png`);
    return{status:'PASS',method:'Real second Chrome target brought to front; observed native visibilitychange, no document visibility override.',backgroundMs:1100,pausedCounts:counts(paused),resumeCounts:counts(resumed),visibility:resumed.observations.visibility,screenshot:`e-${width}-background-resume.png`};
  }finally{if(other){await other.send('Page.close').catch(()=>{});other.close();}await c.send('Page.bringToFront');}
}

async function deniedStorageCase(c,width){
  await fresh(c,width+'-storage-denied',{storageDenied:true});
  const initial=await inspect(c,{readSave:false});assert.equal(initial.qa.status,'playing');assert.equal(initial.qa.remaining,1216);
  await key(c,'1');await wait(c,IDLE+"&&__catshopQA.snapshot().remaining<1216&&__catshopQA.events().some(event=>event.type==='arrival')");
  const playing=await inspect(c,{readSave:false});assert.equal(playing.qa.slots.filter(Boolean).length,1);assert.ok(playing.observations.storage.get>0&&playing.observations.storage.set>0,'application encountered both simulated read and write failures');
  await mouseClick(c,'#radio');await wait(c,"!document.getElementById('overlay').hidden");await key(c,'Escape');
  await key(c,'u');const undone=await inspect(c,{readSave:false});assert.equal(undone.qa.remaining,1216);cleanPresentation(undone);noOverflow(undone);
  await screenshot(c,`e-${width}-storage-denied.png`);
  return{status:'PASS',simulation:'Storage.prototype.getItem throws SecurityError and setItem throws QuotaExceededError before game code, in this dedicated empty temporary profile only. This is fault injection, not a real full-disk or private-mode measurement.',attempts:undone.observations.storage,coreDispatchCollectionPauseUndo:true,warning:playing.live,screenshot:`e-${width}-storage-denied.png`};
}

async function run(width,height,{storageDenied=false}={}){
  const profile=await mkdtemp(join(tmpdir(),'catshop-e-accessibility-'));
  const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
    '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--window-size='+width+','+height,'about:blank'],{stdio:['ignore','ignore','pipe']});
  let log='',c;chrome.stderr.on('data',buffer=>log+=buffer);
  const result={width,height,profile:'New mkdtemp Chrome profile; never a user profile',storageDenied,cases:[],status:'RUNNING'};
  const deadline=setTimeout(()=>chrome.kill('SIGKILL'),150000);
  try{
    let port;
    for(let i=0;i<150;i++){
      if(chrome.exitCode!==null)throw Error('Chrome exited: '+log.slice(-1500));
      try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}
    }
    assert.ok(port,'Chrome starts with an isolated profile');
    const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT',signal:AbortSignal.timeout(10000)})).json();
    c=await CDP.open(target.webSocketDebuggerUrl);c.targetId=target.id;await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');
    await c.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true});
    await c.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    const allCases=storageDenied?[['storage-denied',()=>deniedStorageCase(c,width)]]:[['keyboard-dialog',()=>keyboardDialogCase(c,width)],['touch',()=>touchCase(c,width)],['reduced-motion',()=>reducedMotionCase(c,width)],['in-flight-resize',()=>resizeWhileWalkingCase(c,width,height)],['dynamic-reduced-motion',()=>dynamicReducedMotionCase(c,width)],['background-visibility',()=>backgroundCase(c,width,port)]];
    const cases=allCases.filter(([name])=>!options['--case']||options['--case']===name);
    for(const [name,execute]of cases){
      const eventStart=c.events.length;let evidence;
      try{evidence=await execute();}catch(error){
        evidence={status:'FAILED',error:error.stack};
        try{
          evidence.failureSnapshot=await inspect(c);
          evidence.browserState=await c.eval("({at:performance.now(),hidden:document.hidden,visibility:document.visibilityState,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,overlayHidden:document.getElementById('overlay').hidden,readyState:document.readyState})");
          const failureFile=`e-${width}-${name}-failure-state.json`;
          await writeFile(join(out,failureFile),JSON.stringify({error:error.stack,snapshot:evidence.failureSnapshot,browserState:evidence.browserState,runtimeExceptions:c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails)},null,2)+'\n');
          evidence.failureStateFile=failureFile;
        }catch(diagnosticError){evidence.diagnosticError=String(diagnosticError);}
        try{evidence.screenshot=await screenshot(c,`e-${width}-${name}-failed.png`);}catch{}
      }
      evidence.name=name;evidence.errors=c.events.slice(eventStart).filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails);
      if(evidence.errors.length){evidence.status='FAILED';evidence.error=(evidence.error||'')+'\nUncaught Runtime exception(s)';}
      result.cases.push(evidence);console.log(JSON.stringify({width,case:name,status:evidence.status,error:evidence.error}));
      await writeFile(join(out,`e-${width}-${storageDenied?'storage':'normal'}-run.json`),JSON.stringify(result,null,2)+'\n');
    }
    result.externalRequests=c.events.filter(event=>event.method==='Network.requestWillBeSent'&&/^https?:/.test(event.params.request.url)).map(event=>event.params.request.url);
    result.runtimeExceptions=c.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails);
    assert.equal(result.externalRequests.length,0,'file test requests no external resources');
    result.status=result.cases.some(value=>value.status==='FAILED')?'FAILED':result.cases.some(value=>value.status==='NOT_VERIFIED')?'INCOMPLETE':'PASS';
  }catch(error){result.status='FAILED';result.error=error.stack;}
  finally{
    clearTimeout(deadline);c?.close();
    if(chrome.exitCode===null){
      const exited=new Promise(resolve=>chrome.once('exit',resolve));chrome.kill('SIGTERM');await Promise.race([exited,sleep(2000)]);
      if(chrome.exitCode===null){chrome.kill('SIGKILL');await Promise.race([exited,sleep(1500)]);}
    }
    try{await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150});result.temporaryProfileRemoved=true;}
    catch(error){result.temporaryProfileRemoved=false;result.cleanupWarning=String(error);result.retainedTemporaryProfile=profile;}
    await writeFile(join(out,`e-${width}-${storageDenied?'storage':'normal'}-run.json`),JSON.stringify(result,null,2)+'\n');
  }
  return result;
}

await mkdir(out,{recursive:true});
const bytes=await readFile(file);
const report={version:'E',startedAt:new Date().toISOString(),status:'RUNNING',file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
  environment:'Installed desktop Chrome with 320x568/390x844 mobile viewport and trusted CDP keyboard/touch input. Every process has a disposable new profile. All game QA APIs are read-only; no game state, clock, visibility property or rule overrides.',
  excluded:'This is not screen-reader certification, physical iPhone/Android QA, OS haptics, a subjective motion review, or a performance benchmark. Storage denial is explicitly simulated; background visibility is verified only if native hidden/visible events occur.',
  runs:[],pending:['physical phone touch/scroll, safe areas, system text scaling and assistive-technology behavior','native share, audio quality and platform haptics']};
try{
  for(const [width,height]of[[390,844],[320,568]]){
    if(options['--width']&&Number(options['--width'])!==width)continue;
    if(options['--case']!=='storage-denied')report.runs.push(await run(width,height));
    if(!options['--case']||options['--case']==='storage-denied')report.runs.push(await run(width,height,{storageDenied:true}));
    await writeFile(join(out,'e-accessibility-qa.json'),JSON.stringify(report,null,2)+'\n');
  }
  report.status=report.runs.some(value=>value.status==='FAILED')?'FAILED':report.runs.some(value=>value.status==='INCOMPLETE')?'DESKTOP_CASE_NOT_VERIFIED':'DESKTOP_ACCESSIBILITY_INPUT_RESILIENCE_PASS_DEVICE_PENDING';
  if(options['--diagnostic']&&report.status!=='FAILED')report.status='DIAGNOSTIC_ONLY';
  if(report.status==='FAILED')process.exitCode=1;
  else if(report.status==='DESKTOP_CASE_NOT_VERIFIED')process.exitCode=2;
}catch(error){report.status='ERROR';report.error=error.stack;process.exitCode=1;}
finally{
  report.completedAt=new Date().toISOString();
  await writeFile(join(out,'e-accessibility-qa.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({status:report.status,report:join(out,'e-accessibility-qa.json')}));
}
