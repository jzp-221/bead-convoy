import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {GameEngine} from './dist/engine.js';

const source=readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
function region(begin,end){const a=source.indexOf(begin),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,begin);return source.slice(a+begin.length,b);}
function fn(name){const m=new RegExp('(?:async\\s+)?function\\s+'+name+'\\s*\\(').exec(source);assert.ok(m,name);for(let b=source.indexOf('}',m.index);b>=0;b=source.indexOf('}',b+1)){const code=source.slice(m.index,b+1);try{new vm.Script('('+code+')');return code;}catch{}}throw Error(name);}
const plain=value=>JSON.parse(JSON.stringify(value));
const game=()=>new GameEngine({grid:[Array(32).fill('C')],slots:5,queues:Array.from({length:4},(_,lane)=>Array.from({length:3},(_,i)=>({id:`lane-${lane}-${i}`,color:'C',capacity:4})))});
function node(){const classes=new Set(),attributes=new Map();return{style:{cssText:''},textContent:'',innerHTML:'',isConnected:true,focus(){},remove(){this.removed=true;},classList:{add:(...v)=>v.forEach(c=>classes.add(c)),remove:(...v)=>v.forEach(c=>classes.delete(c)),toggle:(c,on)=>on?classes.add(c):classes.delete(c)},setAttribute:(n,v)=>attributes.set(n,String(v)),querySelector(){return null;},querySelectorAll(){return[];},getBoundingClientRect(){return{left:10,top:20,width:44,height:63};},cloneNode(){return node();}};}
function harness({reduced=false}={}){
  let now=0,context;const animations=[],events=[],feedback=[],listeners={},ghosts=[],arrivals=[];
  const desk=node();desk.append=ghost=>ghosts.push(ghost);
  const nodes={overlay:{hidden:true},modal:node(),remaining:node(),queue:node()};nodes.queue.querySelector=()=>node();
  const slotViews=Array.from({length:5},()=>({bay:node(),car:node(),counter:node(),feedback:{}}));
  const engine=game(),dispatch=engine.dispatch.bind(engine),sent=[];engine.dispatch=(...args)=>{sent.push(args);return dispatch(...args);};
  const fx={particles:[],get count(){return this.particles.length;},clear(){this.particles=[];},setPaused(){},add(p){this.particles.push(p);return{accepted:true,id:this.particles.length};}};
  context=vm.createContext({engine,visualSlots:Array(5).fill(null),slotViews,fx,desk,scene:{inert:false},board:node(),qaEvents:events,
    busy:false,presentationPaused:false,pausedAt:0,animationEpoch:0,cohortSerial:0,collectionEpoch:0,frameTime:0,lastFrame:0,lastCollect:0,terminalShown:null,lastLogicStatus:'playing',geometryDirty:false,speed:1,history:[],noteDismissed:false,returnFocus:null,modalKind:'',
    motion:{matches:reduced},activeAnimations:new Set(),performance:{now:()=>now},copy:plain,document:{hidden:false,activeElement:node(),addEventListener:(name,fn)=>listeners[name]=fn},
    geometry:{cell:10,beads:Array.from({length:38},(_,y)=>Array.from({length:32},(_,x)=>({x:x*10,y:y*10}))),slots:Array.from({length:5},(_,slot)=>({x:25+slot*55,y:450}))},PALETTE:{C:{hex:'#39d5db'}},names:{C:'薄荷'},haptic:null,
    $:id=>{assert.ok(nodes[id],id);return nodes[id];},audio:{unlock(){},setPaused(){}},syncAudioPause(){},
    renderStatus(){},renderQueue(){},updateBoardLabel(){},vibrate(){},save(){},sound(){},catGesture(){},revealResult(){},maybeRevealTerminal(){},refreshEntryNote(){},refreshCarProgress(){},entryFeedback:(...args)=>feedback.push(args),
    renderParking(slots=[0,1,2,3,4]){for(const slot of slots)slotViews[slot].counter.textContent=String(context.visualSlots[slot]?.remaining??'');},syncBoard(){},pulseArrival(){},onCarGulp(){},onCarDeparture(){},say(){},checkpoint(){context.history.push(context.engine.snapshot());},
    showPause:()=>context.openModal('pause','歇一会儿','',''),
    playMotion(element,frames,options){
      if(!element||context.motion.matches)return null;
      let resolve;const animation={end:now+(options.duration||0)+(options.delay||0),paused:false,settled:false,finished:new Promise(done=>resolve=done),
        finish(){if(this.settled)return;this.settled=true;resolve();},cancel(){this.finish();},pause(){if(!this.paused){this.paused=true;this.pauseAt=now;}},play(){if(this.paused){this.end+=now-this.pauseAt;this.paused=false;}}};
      animations.push(animation);context.activeAnimations.add(animation);animation.finished.then(()=>context.activeAnimations.delete(animation));return animation;
    },finished:animation=>animation?.finished||Promise.resolve(),
  });
  vm.runInContext([
    region('// BEGIN PARTICLE_LAYER','// END PARTICLE_LAYER'),
    ...['firstPhysicalFreeSlot','visualCar','advanceAutoCollection','setPresentationPaused','clearAutoEffects','resetPresentation','blocked','rescue','undo','focusables','openModal','closeModal'].map(fn),
    region('// BEGIN ARRIVAL_MODEL','// END ARRIVAL_MODEL'),region('// BEGIN ENTRY_REQUESTS','// END ENTRY_REQUESTS'),
    'globalThis.control=entryControl;globalThis.TestParticleLayer=ParticleLayer;',
    source.split('\n').find(line=>line.startsWith("document.addEventListener('visibilitychange'")),
  ].join('\n'),context);
  context.fx=new context.TestParticleLayer(null,{max:140,onArrival:p=>{assert.equal(context.visualSlots[p.slot]?.entering,false,'a person cannot board a car before it has parked');arrivals.push({carId:p.carId,at:now});context.receiveBead(p,now);}});
  const flush=async()=>{for(let turn=0;turn<12;turn++)await Promise.resolve();};
  const present=()=>{context.frameTime=now;context.fx.frame(now);if(!context.presentationPaused)context.processDepartures(now);};
  async function advanceTo(target){
    for(let turn=0;turn<1000;turn++){
      await flush();const times=animations.filter(a=>!a.settled&&!a.paused).map(a=>a.end);
      if(!context.presentationPaused){for(const p of context.fx.particles)times.push(p.t+p.totalDuration);for(const car of context.visualSlots)if(car?.phase==='gulp'||car?.phase==='depart')times.push(car.phaseStart+(context.motion.matches?0:car.phase==='gulp'?120:420));}
      const due=times.filter(t=>t<=target);if(!due.length){now=target;present();await flush();return;}
      now=Math.max(now,Math.min(...due));context.frameTime=now;for(const a of animations)if(!a.settled&&!a.paused&&a.end<=now)a.finish();present();
    }throw Error('entry or cohort animation failed to settle');
  }
  return{context,engine,events,feedback,animations,ghosts,nodes,slotViews,get fx(){return context.fx;},arrivals,sent,flush,advanceTo,
    async hidden(value){context.document.hidden=value;listeners.visibilitychange();await flush();},
    occupy(slot,{logical=true,phase='parked'}={}){const car={id:'old-'+slot,color:'C',remaining:4,capacity:4};if(logical)engine.state.slots[slot]={...car};context.visualSlots[slot]={...car,phase,phaseStart:0,pendingArrivals:0};return context.visualSlots[slot];},
  };
}

test('four different lane requests 400ms apart all enter in order through the real 420ms UI entry',async()=>{
  const h=harness(),promises=[];
  for(let lane=0;lane<4;lane++){await h.advanceTo(lane*400);promises.push(h.context.dispatch(lane));}
  await h.advanceTo(2000);assert.deepEqual(await Promise.all(promises),[true,true,true,true]);
  assert.equal(h.engine.state.moves,4);assert.deepEqual(h.sent,[[0,0],[1,1],[2,2],[3,3]]);
  assert.deepEqual(h.events.filter(e=>e.type==='entry-start').map(e=>e.at),[0,420,840,1260]);
  assert.deepEqual(h.events.filter(e=>e.type==='entry-end').map(e=>e.at),[420,840,1260,1680]);
  assert.equal(h.context.control.queue.length,0);assert.equal(h.context.control.active,null);assert.equal(h.context.busy,false);
  assert.equal(h.ghosts.length,4);assert.ok(h.ghosts.every(ghost=>ghost.removed));
});

test('repeated active and pending car IDs share their completion promise without sending a replacement head',async()=>{
  const h=harness(),firstId=h.engine.state.queues[0][0].id,first=h.context.dispatch(0,firstId);
  assert.strictEqual(h.context.dispatch(0,firstId),first);
  const queuedId=h.engine.state.queues[1][0].id,queued=h.context.dispatch(1,queuedId);
  assert.strictEqual(h.context.dispatch(1,queuedId),queued);assert.equal(h.context.control.queue.length,1);
  assert.equal(await h.context.dispatch(2,'a-stale-head'),false);
  await h.advanceTo(1000);assert.deepEqual(await Promise.all([first,queued]),[true,true]);
  assert.equal(h.engine.state.moves,2);assert.equal(h.engine.state.queues[0][0].id,'lane-0-1');assert.equal(h.engine.state.queues[1][0].id,'lane-1-1');
  assert.equal(h.events.filter(e=>e.type==='entry-merged').length,2);
});

test('physical occupancy plus accepted reservations never exceeds five, including a logical hole with the old car still receiving passengers',async()=>{
  const h=harness(),old=h.occupy(0,{logical:false});old.pendingArrivals=4;old.logicalDone=true;
  for(let i=0;i<4;i++)h.context.fx.add({fromX:i*10,fromY:0,toX:25,toY:450,t:0,duration:5000,size:12,slot:0,carId:old.id,epoch:0,color:'#39d5db',paletteColor:'C',route:[{x:i*10,y:0},{x:i*10,y:400},{x:25,y:400},{x:25,y:450}]});
  const accepted=[h.context.dispatch(0),h.context.dispatch(1),h.context.dispatch(2),h.context.dispatch(3)];
  assert.equal(h.context.visualSlots.filter(Boolean).length+h.context.control.queue.length,5);
  const nextId=h.engine.state.queues[0][0].id;assert.equal(await h.context.dispatch(0,nextId),false);
  assert.equal(h.engine.state.moves,1);assert.equal(h.context.control.queue.length,3);
  await h.advanceTo(2000);assert.ok((await Promise.all(accepted)).every(Boolean));assert.equal(h.engine.state.moves,4);
  assert.equal(h.context.visualSlots.filter(Boolean).length,5);assert.equal(h.engine.state.queues[0][0].id,nextId);assert.deepEqual(h.sent,[[0,1],[1,2],[2,3],[3,4]]);
});

test('a changed queued head is cancelled without quietly sending its successor',async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1),old=h.engine.state.queues[1][0].id;
  h.engine.state.queues[1].shift();const successor=h.engine.state.queues[1][0].id;
  await h.advanceTo(1000);assert.equal(await active,true);assert.equal(await queued,false);assert.equal(h.engine.state.moves,1);
  assert.equal(h.engine.state.queues[1][0].id,successor);assert.ok(h.events.some(e=>e.type==='entry-cancelled'&&e.carId===old));
});

for(const status of ['lost','won'])test(`a ${status} state cancels accepted waiting entries before any further engine dispatch`,async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1);h.engine.state.status=status;
  await h.advanceTo(1000);assert.equal(await active,true);assert.equal(await queued,false);assert.equal(h.engine.state.moves,1);assert.equal(h.sent.length,1);assert.equal(h.context.control.queue.length,0);
  assert.equal(await h.context.dispatch(2),false);
});

test('opening a modal during entry cancels only waiting cars, pauses the active entry and never replays cancelled taps',async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1);await h.advanceTo(100);
  h.context.openModal('pause','歇一会儿','','');assert.equal(await queued,false);assert.ok(h.nodes.modal.innerHTML.includes('待入位的1辆已取消'));
  assert.equal(h.context.presentationPaused,true);assert.equal(h.context.control.active.carId,'lane-0-0');
  await h.advanceTo(1000);assert.equal(h.engine.state.moves,1);assert.equal(h.context.control.active.carId,'lane-0-0');
  assert.equal(await h.context.dispatch(2),false);h.context.closeModal();await h.advanceTo(2000);
  assert.equal(await active,true);assert.equal(h.engine.state.moves,1);assert.equal(h.context.control.queue.length,0);
});

test('native visibility handling cancels waiting entries, retains the active physical car and needs explicit resume',async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1);await h.advanceTo(100);await h.hidden(true);
  assert.equal(await queued,false);assert.equal(h.nodes.overlay.hidden,false);assert.equal(h.context.presentationPaused,true);
  await h.advanceTo(1000);await h.hidden(false);assert.equal(h.context.presentationPaused,true);assert.equal(h.engine.state.moves,1);
  h.context.closeModal();await h.advanceTo(2000);assert.equal(await active,true);assert.equal(h.engine.state.moves,1);assert.equal(h.context.control.queue.length,0);
});

test('reset cancels both entry promises and stale entry continuations cannot unlock a newer rescue or entry',async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1);await h.advanceTo(100);
  h.context.clearAutoEffects();h.context.busy=true;await h.flush();
  assert.equal(await active,false);assert.equal(await queued,false);assert.equal(h.context.busy,true,'old worker cannot clear a new rescue lock');
  h.context.busy=false;h.context.engine=game();h.context.visualSlots=Array(5).fill(null);
  const next=h.context.dispatch(2);assert.equal(h.context.busy,true);await h.advanceTo(1000);
  assert.equal(await next,true);assert.equal(h.context.engine.state.moves,1);assert.equal(h.context.visualSlots[0].id,'lane-2-0');
  assert.equal(h.events.filter(e=>e.type==='entry-end'&&e.carId==='lane-0-0').length,0);
});

test('rescue work rejects requests without consuming or replaying them later',async()=>{
  const h=harness();h.context.busy=true;assert.equal(h.context.entryControlBusy(),true);assert.equal(await h.context.dispatch(0),false);
  h.context.busy=false;await h.advanceTo(1000);assert.equal(h.engine.state.moves,0);assert.equal(h.context.control.queue.length,0);
});


test('undo during entry cancels queued work and an old continuation cannot release the replacement entry',async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1);await h.advanceTo(100);h.context.undo();
  assert.equal(await active,false);assert.equal(await queued,false);assert.equal(h.engine.state.moves,0);assert.equal(h.context.control.active,null);
  const replacement=h.context.dispatch(2);assert.equal(h.context.busy,true);await h.flush();assert.equal(h.context.busy,true);
  await h.advanceTo(1000);assert.equal(await replacement,true);assert.equal(h.engine.state.moves,1);assert.equal(h.context.visualSlots[0].id,'lane-2-0');
  assert.equal(h.events.filter(e=>e.type==='entry-end'&&e.carId==='lane-0-0').length,0);
});

test('rescue requested during entry cancels waiting cars, waits for parking and only then rescues exactly three',async()=>{
  const h=harness();for(let slot=0;slot<3;slot++)h.occupy(slot);
  const rescues=[],rescue=h.engine.rescue.bind(h.engine);h.engine.rescue=count=>{rescues.push({count,at:h.events.filter(e=>e.type==='entry-end').at(-1)?.at});return rescue(count);};
  const active=h.context.dispatch(0),queued=h.context.dispatch(1);await h.advanceTo(100);const towing=h.context.rescue();
  assert.equal(await queued,false);assert.equal(h.context.control.rescuePending,true);assert.equal(rescues.length,0);assert.equal(await h.context.dispatch(2),false);
  await h.advanceTo(2000);await towing;assert.equal(await active,true);assert.deepEqual(rescues,[{count:3,at:420}]);
  assert.equal(h.engine.state.moves,1);assert.equal(h.engine.state.slots.filter(Boolean).length,1);assert.equal(h.context.visualSlots.filter(Boolean).length,1);
  assert.equal(h.context.control.rescuePending,false);assert.equal(h.context.control.queue.length,0);assert.equal(h.context.busy,false);
});

test('hiding while rescue waits for an entering car cancels the tow intent and does not tow on resume',async()=>{
  const h=harness(),active=h.context.dispatch(0),queued=h.context.dispatch(1);await h.advanceTo(100);let rescues=0;const rescue=h.engine.rescue.bind(h.engine);h.engine.rescue=count=>{rescues++;return rescue(count);};
  const towing=h.context.rescue();assert.equal(h.context.control.rescuePending,true);assert.equal(await queued,false);
  await h.hidden(true);assert.equal(h.context.control.rescuePending,false);await h.advanceTo(1000);await h.hidden(false);h.context.closeModal();
  await h.advanceTo(2000);await towing;assert.equal(await active,true);assert.equal(rescues,0);assert.equal(h.engine.state.slots.filter(Boolean).length,0,'resumed parked car has reserved its cohort');assert.equal(h.context.visualSlots.filter(Boolean).length,1);assert.equal(h.engine.state.moves,1);
  assert.equal(h.context.control.queue.length,0);assert.equal(h.context.busy,false);
});


test('each car starts its whole cohort only after entry ends while older people keep walking during later entries',async()=>{
  const h=harness(),c=h.context,first=c.dispatch(0);
  for(const time of[90,180,270,360]){await h.advanceTo(time);c.advanceAutoCollection(time);}
  assert.equal(c.fx.count,0);assert.equal(h.engine.state.slots[0].remaining,4);assert.equal(c.visualSlots[0].entering,true);
  await h.advanceTo(400);const second=c.dispatch(1);await h.advanceTo(420);
  assert.equal(await first,true);assert.equal(c.fx.count,4);assert.equal(h.engine.state.slots[0],null);assert.equal(c.visualSlots[0].pendingArrivals,4);assert.equal(c.visualSlots[1].entering,true);
  const firstPeople=c.fx.particles.filter(p=>p.carId==='lane-0-0');assert.equal(firstPeople.length,4);assert.ok(firstPeople.every(p=>p.t>=420&&p.t<=429));
  await h.advanceTo(839);c.advanceAutoCollection(839,true);assert.equal(c.fx.count,4);assert.equal(h.engine.state.slots[1].remaining,4,'an entering car cannot start a cohort');
  await h.advanceTo(840);assert.equal(await second,true);assert.equal(c.fx.count,8);assert.equal(c.visualSlots[1].pendingArrivals,4);assert.equal(h.arrivals.length,0);
  const secondPeople=c.fx.particles.filter(p=>p.carId==='lane-1-0');assert.ok(secondPeople.every(p=>p.t>=840&&p.t<=849));
  await h.advanceTo(3500);assert.deepEqual(h.arrivals.map(p=>p.carId).sort(),[...Array(4).fill('lane-0-0'),...Array(4).fill('lane-1-0')]);assert.equal(c.fx.count,0);assert.ok(c.visualSlots.every(car=>car===null));assert.equal(h.engine.state.moves,2);
});

test('an 18-person cohort remains reserved while paused and dynamic reduced motion delivers it exactly once only after resume',async()=>{
  const h=harness(),c=h.context;h.engine.state.queues[0][0].capacity=h.engine.state.queues[0][0].remaining=18;
  const entered=c.dispatch(0);await h.advanceTo(500);assert.equal(await entered,true);const car=c.visualSlots[0];assert.equal(c.fx.count,18);assert.equal(car.pendingArrivals,18);assert.equal(car.remaining,18);
  c.openModal('pause','歇一会儿','','');await h.advanceTo(3000);assert.equal(h.arrivals.length,0);assert.equal(c.fx.count,18);assert.equal(car.remaining,18);
  c.motion.matches=true;c.fx.setReducedMotion(true,c.performance.now());await h.advanceTo(4000);
  assert.equal(h.arrivals.length,0);assert.equal(c.fx.count,18);assert.equal(car.pendingArrivals,18,'preference changes cannot silently discard paused passengers');
  c.closeModal();await h.advanceTo(4001);assert.equal(h.arrivals.length,18);assert.equal(c.fx.count,0);assert.equal(car.remaining,0);assert.equal(car.pendingArrivals,0);assert.equal(c.visualSlots[0],null);
  assert.equal(new Set(h.events.filter(e=>e.type==='arrival').map(e=>e.id)).size,18);await h.advanceTo(5000);assert.equal(h.arrivals.length,18);
});

test('undo after a full cohort has departed cancels all 18 old arrivals before a new car reuses its physical bay',async()=>{
  const h=harness(),c=h.context;h.engine.state.queues[0][0].capacity=h.engine.state.queues[0][0].remaining=18;
  const first=c.dispatch(0);await h.advanceTo(500);assert.equal(await first,true);assert.equal(c.fx.count,18);assert.equal(h.engine.state.remaining,14);
  c.undo();assert.equal(c.fx.count,0);assert.equal(h.engine.state.remaining,32);assert.equal(h.engine.state.moves,0);assert.ok(c.visualSlots.every(car=>car===null));
  const replacement=c.dispatch(2);await h.advanceTo(4000);assert.equal(await replacement,true);assert.equal(h.engine.state.moves,1);assert.equal(h.engine.state.remaining,28);
  assert.deepEqual(h.arrivals.map(p=>p.carId),Array(4).fill('lane-2-0'));assert.equal(h.events.filter(e=>e.type==='arrival'&&e.carId==='lane-0-0').length,0);assert.equal(c.fx.count,0);
});
