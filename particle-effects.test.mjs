import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const path = new URL('./dist/game.js', import.meta.url);
const game = fs.readFileSync(path, 'utf8');
const begin = '// BEGIN PARTICLE_LAYER', end = '// END PARTICLE_LAYER';
const start = game.indexOf(begin), stop = game.indexOf(end, start);
assert.ok(start >= 0 && stop > start, 'test must exercise the actual ParticleLayer region in dist/game.js');
const source = game.slice(start + begin.length, stop);
const context = vm.createContext({});
vm.runInContext(`${source}\nglobalThis.TestParticleLayer = ParticleLayer;`, context, { filename: path.pathname });
const ParticleLayer = context.TestParticleLayer;

function canvasMock(nullContext = false) {
  const calls = [];
  const ctx = Object.fromEntries(['setTransform','clearRect','save','restore','translate','rotate','scale','beginPath','arc','ellipse','fill','fillRect','stroke','moveTo','lineTo','drawImage'].map(name => [name, (...args) => calls.push([name, ...args])]));
  const canvas = {
    width:0, height:0,
    getContext(name) { assert.equal(name, '2d'); return nullContext ? null : ctx; },
    getBoundingClientRect() { throw new Error('particle rendering must not read layout'); },
  };
  return { canvas, ctx, calls };
}

// Timing unit tests explicitly choose 300ms. Production's actual sender is
// exercised separately below and must keep a readable 750–1200ms walk.
const bead = (overrides = {}) => ({ fromX:0, fromY:0, toX:100, toY:100, color:'#48D5E3', paletteColor:'C', route:[{x:0,y:0},{x:0,y:100},{x:100,y:100}], t:0, duration:300, size:10, slot:2, carId:'car-1', remainingAfter:8, last:false, ...overrides });

test('people canvas caps DPR at two and one frame clears once for all active walkers', () => {
  const mock = canvasMock(), layer = new ParticleLayer(mock.canvas);
  layer.resize(390,844,3);
  assert.equal(mock.canvas.width,780);assert.equal(mock.canvas.height,1688);
  assert.deepEqual(mock.calls[0],['setTransform',2,0,0,2,0,0]);
  layer.add(bead());layer.add(bead({carId:'car-2'}));layer.add(bead({carId:'car-3'}));
  mock.calls.length=0;
  layer.frame(100);
  assert.equal(mock.calls.filter(call=>call[0]==='clearRect').length,1);
  assert.equal(layer.count,3);
});

test('a walking passenger cannot arrive early and delivers its counter metadata exactly once', () => {
  const arrivals=[], layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p)});
  const result=layer.add(bead({remainingAfter:0,last:true}));assert.equal(result.accepted,true);
  layer.frame(0);layer.frame(170);layer.frame(299);
  assert.equal(arrivals.length,0);assert.equal(layer.count,1);
  layer.frame(300);layer.frame(301);layer.frame(1000);
  assert.equal(arrivals.length,1);assert.equal(layer.count,0);
  assert.equal(arrivals[0].slot,2);assert.equal(arrivals[0].carId,'car-1');
  assert.equal(arrivals[0].remainingAfter,0);assert.equal(arrivals[0].last,true);
});

test('pause freezes arrivals and resume offsets the entire frozen interval once', () => {
  const arrivals=[], layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p)});
  layer.add(bead());layer.frame(100);layer.setPaused(true,100);
  layer.frame(500);layer.setPaused(true,500);layer.frame(1000);
  assert.equal(arrivals.length,0);assert.equal(layer.count,1);
  layer.setPaused(false,1000);layer.frame(1199);
  assert.equal(arrivals.length,0);
  layer.frame(1200);layer.frame(1300);
  assert.equal(arrivals.length,1);
});

test('clear cancels in-flight beads and impact effects without firing arrival', () => {
  const arrivals=[], layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p)});
  layer.add(bead());layer.add(bead({t:20}));layer.frame(100);layer.clear();layer.frame(1000);
  assert.equal(arrivals.length,0);assert.equal(layer.count,0);assert.equal(layer.impacts.length,0);
});

test('slow and fast concurrency caps reject excess flights without advancing any old counter', () => {
  for(const max of [4,6]) {
    const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{max,onArrival:p=>arrivals.push(p)});
    for(let i=0;i<max;i++)assert.equal(layer.add(bead({carId:`car-${i}`})).accepted,true);
    const original=[...layer.particles],before=JSON.stringify(layer.particles);
    const overflow=layer.add(bead({carId:'overflow'}));
    assert.equal(overflow.accepted,false);assert.equal(overflow.reason,'capacity');
    assert.equal(layer.count,max);assert.equal(arrivals.length,0);
    assert.equal(JSON.stringify(layer.particles),before,'rejection cannot shorten or reposition existing walkers');
    original.forEach((person,i)=>assert.equal(layer.particles[i],person));
    layer.frame(299);assert.equal(arrivals.length,0);
    layer.frame(300);assert.equal(arrivals.length,max);assert.equal(layer.count,0);
    assert.ok(arrivals.every(p=>p.carId!=='overflow'));
  }
});

test('an explicit zero-duration snap never prematurely completes an existing flight', () => {
  const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{max:1,onArrival:p=>arrivals.push(p.carId)});
  layer.add(bead({carId:'flying'}));
  assert.equal(layer.add(bead({carId:'snap',duration:0})).instant,true);
  assert.deepEqual(arrivals,['snap']);assert.equal(layer.count,1);
  layer.frame(299);assert.deepEqual(arrivals,['snap']);
  layer.frame(300);assert.deepEqual(arrivals,['snap','flying']);
});

test('reduced motion delivers immediately, and a missing canvas context remains safe and timed', () => {
  const instant=[], reduced=new ParticleLayer(canvasMock().canvas,{reducedMotion:true,onArrival:p=>instant.push(p)});
  reduced.add(bead());reduced.frame(1000);assert.equal(instant.length,1);assert.equal(reduced.count,0);
  const delayed=[], empty=new ParticleLayer(canvasMock(true).canvas,{onArrival:p=>delayed.push(p)});
  empty.resize(320,568,2);empty.add(bead());empty.frame(299);assert.equal(delayed.length,0);
  empty.frame(300);empty.clear();assert.equal(delayed.length,1);
  assert.doesNotThrow(()=>new ParticleLayer(null).resize(0,0,1));
});

test('arrival callbacks can add the next flight without losing it or exceeding capacity', () => {
  const arrivals=[];let layer;
  layer=new ParticleLayer(canvasMock().canvas,{max:1,onArrival:p=>{
    arrivals.push(p.carId);
    if(p.carId==='first')assert.equal(layer.add(bead({carId:'second',t:300})).accepted,true);
  }});
  layer.add(bead({carId:'first'}));layer.frame(300);
  assert.deepEqual(arrivals,['first']);assert.equal(layer.count,1);
  layer.frame(599);assert.equal(arrivals.length,1);
  layer.frame(600);assert.deepEqual(arrivals,['first','second']);assert.equal(layer.count,0);
});

test('clearing the scene from one arrival cancels other same-frame callbacks', () => {
  const arrivals=[];let layer;
  layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>{arrivals.push(p.carId);layer.clear();}});
  layer.add(bead({carId:'first'}));layer.add(bead({carId:'second'}));layer.frame(300);layer.frame(600);
  assert.deepEqual(arrivals,['first']);assert.equal(layer.count,0);assert.equal(layer.impacts.length,0);
});

test('enabling reduced motion drains existing walkers on the next frame through their original arrival path',()=>{
  const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p.carId)});
  layer.add(bead({carId:'first',duration:1100}));layer.add(bead({carId:'second',t:90,duration:900}));layer.frame(200);
  layer.setReducedMotion(true,200);assert.equal(arrivals.length,0,'changing preferences cannot mutate counters inside an event handler');assert.equal(layer.count,2);
  layer.frame(201);assert.deepEqual(arrivals,['first','second']);assert.equal(layer.count,0);assert.equal(layer.impacts.length,0);
  layer.frame(300);assert.equal(arrivals.length,2,'each former walker arrives exactly once');
  const added=layer.add(bead({carId:'instant',t:400}));assert.equal(added.instant,true);assert.deepEqual(arrivals,['first','second','instant']);
  layer.setReducedMotion(false,500);layer.add(bead({carId:'walking-again',t:500,duration:900}));layer.frame(1399);assert.equal(arrivals.length,3);layer.frame(1400);assert.equal(arrivals.at(-1),'walking-again');
});

test('changing reduced motion while paused never boards people in the background',()=>{
  const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p.carId)});
  layer.add(bead({carId:'already-walking',duration:1000}));layer.frame(100);layer.setPaused(true,100);layer.setReducedMotion(true,100);
  const pending=layer.add(bead({carId:'added-during-pause',t:300}));assert.equal(pending.instant,false);layer.frame(1000);assert.equal(arrivals.length,0);assert.equal(layer.count,2);
  layer.setPaused(false,1100);layer.frame(1100);assert.deepEqual(arrivals,['already-walking','added-during-pause']);assert.equal(layer.count,0);
});

test('reduced-motion completion respects scene cancellation epochs',()=>{
  const arrivals=[];let layer;layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>{arrivals.push(p.carId);layer.clear();}});
  layer.add(bead({carId:'first',duration:1000}));layer.add(bead({carId:'cancelled-old-scene',duration:1000}));layer.setReducedMotion(true,100);layer.frame(101);
  assert.deepEqual(arrivals,['first']);assert.equal(layer.count,0);assert.equal(layer.doorReservations.size,0);
});

test('walkers prepare, follow orthogonal elbows, turn in place and step aboard without shortcuts',()=>{
  const layer=new ParticleLayer(canvasMock().canvas);layer.add(bead({duration:1000}));const p=layer.particles[0];
  const start=layer._sample(p,20),laterStart=layer._sample(p,60);
  assert.equal(start.stage,'start');assert.equal(laterStart.stage,'start');assert.equal(start.distance,0);assert.equal(laterStart.distance,0);
  assert.ok(laterStart.scale>start.scale,'the person rises out of the preparation step');
  const phases=new Set(),headings=new Set();let previous=-1;
  for(let time=0;time<=p.totalDuration;time++){
    const sample=layer._sample(p,time);phases.add(sample.stage);headings.add(sample.heading);
    assert.ok(sample.distance>=previous-1e-8,'no walking backwards to join a queue');previous=sample.distance;
    assert.ok(Math.abs(sample.x)<1e-8||Math.abs(sample.y-100)<1e-8,'every point stays on the supplied orthogonal route');
    if(sample.stage==='turn'){assert.equal(sample.x,0);assert.equal(sample.y,100);assert.equal(sample.distance,100);assert.equal(sample.turnFrom,'down');assert.equal(sample.turnTo,'right');}
  }
  for(const phase of ['start','walk','turn','queue','board'])assert.ok(phases.has(phase),phase);
  assert.ok(headings.has('down')&&headings.has('right'));
  const end=layer._point(p,1);assert.deepEqual({...end},{x:100,y:100});
});

test('walking poses are driven by actual stride distance; waiting feet stay planted',()=>{
  const layer=new ParticleLayer(canvasMock().canvas);layer.add(bead({duration:1000}));const p=layer.particles[0];
  const samples=Array.from({length:1000},(_,t)=>layer._sample(p,t)),walk=samples.filter(s=>s.stage==='walk');
  assert.ok(walk.some(s=>s.pose===0)&&walk.some(s=>s.pose===1),'both planted-foot poses appear over the walk');
  const differentStride=walk.find(s=>s.distance>walk[0].distance+4&&s.pose!==walk[0].pose);assert.ok(differentStride);
  const queue=samples.filter(s=>s.stage==='queue');assert.ok(queue.length>0);assert.ok(queue.every(s=>s.pose===0&&s.bob===0));
  const turns=samples.filter(s=>s.stage==='turn');assert.ok(turns.length>1);assert.ok(turns.every(s=>s.distance===turns[0].distance&&s.pose===0));
});

test('sprites use direction rows, mirror leftward feet, and turn with cached poses at the same corner',()=>{
  const mock=canvasMock(),layer=new ParticleLayer(mock.canvas),atlas={kind:'direction-atlas'};
  layer.spriteAtlas=atlas;layer.spriteIndices=new Map([['C',2]]);layer.spriteCell=10;
  layer.add(bead({duration:1000}));const p=layer.particles[0];
  const drawSample=predicate=>{const time=Array.from({length:1000},(_,i)=>i).find(t=>predicate(layer._sample(p,t)));assert.notEqual(time,undefined);mock.calls.length=0;layer.frame(time);return mock.calls;};
  let calls=drawSample(s=>s.stage==='walk'&&s.heading==='down');assert.equal(calls.find(c=>c[0]==='drawImage')[3],20);
  calls=drawSample(s=>s.stage==='walk'&&s.heading==='right');assert.equal(calls.find(c=>c[0]==='drawImage')[3],30);
  calls=drawSample(s=>s.stage==='turn'&&s.phase>.4&&s.phase<.6);assert.deepEqual(calls.filter(c=>c[0]==='drawImage').map(c=>c[3]),[20,30]);
  const cornerTranslations=calls.filter(c=>c[0]==='translate');assert.equal(cornerTranslations.length,2);assert.ok(cornerTranslations.every(c=>c[1]===0&&c[2]===100));
  layer.clear();layer.add(bead({carId:'left',fromX:100,fromY:100,toX:0,toY:100,route:[{x:100,y:100},{x:0,y:100}],duration:1000}));
  mock.calls.length=0;layer.frame(300);assert.equal(mock.calls.find(c=>c[0]==='drawImage')[3],30);assert.ok(mock.calls.some(c=>c[0]==='scale'&&c[1]===-1),'the side pose faces the direction of travel');
  layer.clear();layer.add(bead({carId:'up',fromX:0,fromY:100,toX:0,toY:0,route:[{x:0,y:100},{x:0,y:0}],duration:1000}));
  mock.calls.length=0;layer.frame(300);assert.equal(mock.calls.find(c=>c[0]==='drawImage')[3],40);
});

test('the crowd is drawn from rear feet to front feet without changing logical arrival order',()=>{
  const mock=canvasMock(),arrivals=[],layer=new ParticleLayer(mock.canvas,{onArrival:p=>arrivals.push(p.carId)});
  layer.spriteAtlas={};layer.spriteIndices=new Map([['C',0]]);layer.spriteCell=10;
  layer.add(bead({carId:'front',fromX:50,fromY:100,toX:50,toY:200,route:[{x:50,y:100},{x:50,y:200}],duration:1000}));
  layer.add(bead({carId:'rear',fromX:50,fromY:0,toX:50,toY:100,route:[{x:50,y:0},{x:50,y:100}],duration:1000}));
  layer.frame(300);const positions=mock.calls.filter(c=>c[0]==='translate');assert.equal(positions.length,2);assert.ok(positions[0][2]<positions[1][2]);
  layer.frame(1000);assert.deepEqual(arrivals,['front','rear'],'painter depth does not reorder counters or cancellation epochs');
});

test('the final boarding step lifts and shrinks into the car and never advances the counter early',()=>{
  const arrivals=[],mock=canvasMock(),layer=new ParticleLayer(mock.canvas,{onArrival:p=>arrivals.push(p)});
  layer.spriteAtlas={};layer.spriteIndices=new Map([['C',0]]);layer.spriteCell=10;layer.add(bead({duration:1000}));const p=layer.particles[0];
  const queue=layer._sample(p,p.totalDuration-p.motion.boardMs-1),boarding=layer._sample(p,p.totalDuration-p.motion.boardMs/2);
  assert.equal(queue.stage,'queue');assert.ok(queue.distance<p.routeLength);assert.equal(boarding.stage,'board');assert.ok(boarding.distance>queue.distance);assert.ok(boarding.bob>=2);assert.ok(boarding.scale<.8);
  layer.frame(p.totalDuration-1);assert.equal(arrivals.length,0);assert.equal(layer.count,1);
  layer.frame(p.totalDuration);assert.equal(arrivals.length,1);assert.equal(layer.count,0);
});

test('passengers with one car form a spaced short queue and board in order instead of overlapping at the door',()=>{
  const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p.id)});
  layer.add(bead({t:0,duration:1100}));layer.add(bead({t:90,duration:750}));layer.add(bead({t:180,duration:750}));
  const [first,second,third]=layer.particles;
  assert.ok(first.boardingAt<second.boardingAt&&second.boardingAt<third.boardingAt,'one car door has a single ordered boarding stream');
  assert.ok(second.queueDelay>0&&third.queueDelay>second.queueDelay,'fast followers wait for a slower person ahead');
  const firstQueue=layer._sample(first,first.motion.startMs+first.motion.walkMs+1),secondQueue=layer._sample(second,second.motion.startMs+second.motion.walkMs+1),thirdQueue=layer._sample(third,third.motion.startMs+third.motion.walkMs+1);
  assert.ok(firstQueue.distance>secondQueue.distance&&secondQueue.distance>thirdQueue.distance,'waiting positions have visible body spacing along the path');
  assert.ok(firstQueue.distance-secondQueue.distance>=first.size*.8);
  layer.frame(840);assert.equal(arrivals.length,0,'the faster follower cannot overtake the leading passenger');
  for(let time=900;time<1600;time+=10)layer.frame(time);
  assert.deepEqual(arrivals,[first.id,second.id,third.id]);
});

test('pausing a queued group freezes both people and the shared car-door reservation',()=>{
  const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{onArrival:p=>arrivals.push(p.id)});
  layer.add(bead({t:0,duration:1100}));layer.add(bead({t:90,duration:750}));
  const people=[...layer.particles],bookings=people.map(p=>p.boardingAt),arriveAt=people.map(p=>p.t+p.totalDuration);
  layer.frame(400);layer.setPaused(true,400);layer.frame(4000);assert.equal(arrivals.length,0);
  layer.setPaused(false,1400);people.forEach((p,i)=>assert.equal(p.boardingAt,bookings[i]+1000));
  layer.frame(arriveAt[0]+999);assert.equal(arrivals.length,0);layer.frame(arriveAt[0]+1000);assert.deepEqual(arrivals,[people[0].id]);
  layer.frame(arriveAt[1]+1000);assert.deepEqual(arrivals,people.map(p=>p.id));
});

test('a geometry refresh rebuilds route distances without restarting or taking an off-route shortcut',()=>{
  const layer=new ParticleLayer(canvasMock().canvas);layer.add(bead({duration:1000}));const p=layer.particles[0];
  layer.frame(300);p.route=[{x:0,y:0},{x:0,y:200},{x:200,y:200}];p.toX=p.toY=200;
  layer.frame(500);assert.equal(p.t,0);assert.equal(p.totalDuration,1000);assert.equal(p.motion.source,p.route);
  const point=p.presentation;assert.ok(Math.abs(point.x)<1e-8||Math.abs(point.y-200)<1e-8);assert.equal(p.routeLength,400);
  layer.clear();assert.equal(layer.doorReservations.size,0);assert.equal(layer.count,0);
});

test('repeated identical resizes allocate nothing, and an emptied layer clears its last frame only once',()=>{
  const mock=canvasMock(),layer=new ParticleLayer(mock.canvas);let widthWrites=0,heightWrites=0,width=0,height=0;
  Object.defineProperty(mock.canvas,'width',{get:()=>width,set:v=>{width=v;widthWrites++;}});Object.defineProperty(mock.canvas,'height',{get:()=>height,set:v=>{height=v;heightWrites++;}});
  assert.equal(layer.resize(390,844,2),true);mock.calls.length=0;
  assert.equal(layer.resize(390,844,3),false);assert.equal(layer.resize(390,844,2),false);assert.equal(widthWrites,1);assert.equal(heightWrites,1);assert.equal(mock.calls.length,0);
  layer.add(bead());layer.frame(100);layer.frame(300);layer.frame(399);layer.frame(400);
  assert.equal(layer.count,0);assert.equal(layer.impacts.length,0);const count=mock.calls.filter(c=>c[0]==='clearRect').length;
  layer.frame(401);layer.frame(500);layer.frame(1000);assert.equal(mock.calls.filter(c=>c[0]==='clearRect').length,count,'no repeat whole-surface clear in idle frames');
  assert.equal(layer.resize(320,568,2),true);assert.equal(widthWrites,2);assert.equal(heightWrites,2);
});

test('a boarded passenger leaves the existing short arrival ring at the car', () => {
  const mock=canvasMock(),layer=new ParticleLayer(mock.canvas);layer.add(bead());
  mock.calls.length=0;layer.frame(300);assert.equal(layer.impacts.length,1);
  assert.equal(mock.calls.filter(call=>call[0]==='arc').at(-1)[3],4, 'arrival ring starts at an eight-pixel diameter');
  mock.calls.length=0;layer.frame(399);assert.equal(layer.impacts.length,1);
  const ringRadius=mock.calls.filter(call=>call[0]==='arc').at(-1)[3];
  assert.ok(ringRadius>=4&&ringRadius<=6, 'arrival ring remains within an eight-to-twelve-pixel diameter');
  layer.frame(400);assert.equal(layer.impacts.length,0);
});

test('the actual collection sender preserves the engine path and gives both speeds a readable walk',()=>{
  const begin=game.indexOf('// BEGIN ARRIVAL_MODEL'),end=game.indexOf('// END ARRIVAL_MODEL',begin);
  assert.ok(begin>=0&&end>begin);
  for(const speed of [1,2])for(const length of [2,4,39]){
    const added=[],label={textContent:''},path=Array.from({length},(_,i)=>({x:2,y:38-length+1+i}));
    const original=JSON.stringify(path),car={id:'car-a',pendingArrivals:0,remaining:20};
    const ctx=vm.createContext({
      speed,motion:{matches:false},frameTime:0,animationEpoch:7,lastLogicStatus:'playing',qaEvents:null,copy:v=>JSON.parse(JSON.stringify(v)),
      slotViews:[{bay:{classList:{toggle(){}}},car:{classList:{toggle(){}}}}],desk:{classList:{toggle(){}}},
      engine:{state:{grid:[],remaining:99}},visualSlots:[car],PALETTE:{C:{hex:'#48D5E3'}},
      geometry:{beads:Array.from({length:38},(_,y)=>Array.from({length:32},(_,x)=>({x:5+x*10,y:5+y*10}))),slots:[{x:150,y:500}],cell:10},
      fx:{max:0,add:p=>{added.push(p);return{accepted:true};}},
      $:()=>label,syncBoard(){},refreshCarProgress(){},maybeRevealTerminal(){},renderStatus(){},updateBoardLabel(){},
    });
    vm.runInContext(game.slice(begin,end),ctx);
    ctx.processAutoResult({removed:[{x:path[0].x,y:path[0].y,color:'C',slot:0,carId:'car-a',path}],departed:[],status:'playing'},100);
    assert.equal(added.length,1);const person=added[0];assert.ok(person.duration>=750&&person.duration<=1200);
    assert.equal(ctx.fx.max,140);assert.equal(car.remaining,20,'starting a walk must not change the visible car counter');
    assert.equal(person.epoch,7);assert.equal(person.t,100);assert.equal(car.pendingArrivals,1);
    assert.equal(JSON.stringify(path),original,'mapping to screen coordinates must not modify the engine route');
    for(let i=0;i<length;i++)assert.deepEqual({...person.route[i]},{x:5+path[i].x*10,y:5+path[i].y*10});
    assert.deepEqual({...person.route.at(-1)},{x:150,y:500});
  }
});

test('a full 28-person cohort spreads door headway along walking instead of piling at a capped waiting point',()=>{
  const arrivals=[],layer=new ParticleLayer(canvasMock().canvas,{max:140,onArrival:p=>arrivals.push(p.id)});
  for(let i=0;i<28;i++)assert.equal(layer.add(bead({cohort:1,cohortIndex:i,cohortSize:28,boardGap:65,duration:1000,t:Math.floor(i/4)*25+(i%4)*3})).accepted,true);
  assert.equal(layer.count,28);const people=[...layer.particles];
  assert.ok(people.every(p=>p.queueDelay===0),'extra headway is absorbed into the whole walk');
  assert.ok(people.at(-1).flowDelay>1000);
  for(let i=1;i<people.length;i++)assert.ok(people[i].boardingAt-people[i-1].boardingAt>=64.99);
  const positions=people.map(p=>layer._sample(p,600-p.t));
  assert.ok(new Set(positions.map(p=>Math.round(p.x)+','+Math.round(p.y))).size>14,'the cohort occupies its route instead of one queue cap');
  assert.ok(positions.filter(p=>p.stage==='walk'||p.stage==='turn').length>=24);
  layer.frame(999);assert.equal(arrivals.length,0);
  layer.frame(5000);assert.equal(arrivals.length,28);assert.equal(new Set(arrivals).size,28);assert.equal(layer.count,0);
});
