import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {GameEngine,countBeads} from './dist/engine.js';
import {LEVELS} from './dist/levels.js';

const gamePath=new URL('./dist/game.js',import.meta.url),source=fs.readFileSync(gamePath,'utf8');
const start=source.indexOf('function advanceAutoCollection('),end=source.indexOf('\nfunction frame(',start);
assert.ok(start>=0&&end>start,'the shipped cohort scheduler must precede frame');
function makeHarness(engine,speed=1){
  let now=0;const calls=[],processed=[],tick=engine.tick.bind(engine),overlay={hidden:true};
  engine.tick=budget=>{const result=tick(budget);calls.push({now,budget,removed:result.removed.length});return result;};
  const context=vm.createContext({engine,speed,fx:{count:0,max:4},visualSlots:engine.state.slots.map(car=>car?{...car,entering:false}:null),busy:false,presentationPaused:false,lastCollect:0,entryControl:{active:null,rescuePending:false},document:{hidden:false},$:id=>{assert.equal(id,'overlay');return overlay;},processAutoResult:result=>processed.push(result)});
  vm.runInContext(source.slice(start,end),context,{filename:gamePath.pathname});
  return{context,overlay,calls,processed,advance(time,force=false){now=time;context.advanceAutoCollection(time,force);}};
}
function parkedGame({count=20,capacity=count}={}){const game=new GameEngine({grid:[Array(count).fill('C')],queues:[[{color:'C',capacity}]]});game.dispatch(0);return game;}
function blockedRemainder(){const game=new GameEngine({grid:[['C','K'],['C','K']],queues:[[{color:'C',capacity:4}]]});game.dispatch(0);return game;}

for(const speed of[1,2])test(`${speed}x launches a whole available car cohort on one scheduling beat`,()=>{
  const h=makeHarness(parkedGame(),speed),interval=speed===2?160:240;
  h.advance(interval-1);assert.equal(h.calls.length,0);h.advance(interval);
  assert.deepEqual(h.calls,[{now:interval,budget:20,removed:20}]);assert.equal(h.processed.length,1);assert.equal(h.processed[0].removed.length,20);assert.equal(h.context.fx.max,140);
  assert.equal(h.context.engine.state.status,'won');h.advance(interval*2);assert.equal(h.calls.length,1,'won cannot start another cohort');
});

test('a parked-car force trigger starts its cohort immediately without bypassing any pause or rescue guard',()=>{
  const h=makeHarness(parkedGame());h.advance(0,true);assert.equal(h.calls.length,1);assert.equal(h.calls[0].removed,20);
  const guards=[
    ['overlay',(h,v)=>h.overlay.hidden=!v],['hidden',(h,v)=>h.context.document.hidden=v],['busy',(h,v)=>h.context.busy=v],
    ['presentation pause',(h,v)=>h.context.presentationPaused=v],['rescue pending',(h,v)=>h.context.entryControl.rescuePending=v],
    ['entering car',(h,v)=>h.context.visualSlots[0].entering=v],
  ];
  for(const[name,set]of guards){const g=makeHarness(parkedGame()),before=g.context.engine.snapshot();set(g,true);g.advance(10000,true);assert.equal(g.calls.length,0,name);assert.deepEqual(g.context.engine.snapshot(),before,name);assert.equal(g.context.lastCollect,10000,name);set(g,false);g.advance(10001);assert.equal(g.calls.length,0,name+' cannot flush a backlog');g.advance(10240);assert.equal(g.calls.length,1,name+' resumes as one cohort');}
});

test('a stalled clock discards catch-up beats and retries blocked seats only once per cohort interval',()=>{
  for(const speed of[1,2]){const h=makeHarness(blockedRemainder(),speed),interval=speed===2?160:240;h.advance(10000);assert.deepEqual(h.calls,[{now:10000,budget:4,removed:2}]);
    for(const time of[10000,10001,10000+interval-1])h.advance(time);assert.equal(h.calls.length,1);h.advance(10000+interval);
    assert.deepEqual(h.calls[1],{now:10000+interval,budget:2,removed:0});assert.equal(h.context.engine.state.slots[0].remaining,2);
  }
});

test('one batch can expose a previously blocked color and assigns each real car only its own remaining seats',()=>{
  const game=new GameEngine({grid:[['C','C','C'],['K','K',null]],queues:[[{id:'mint',color:'C',capacity:3}],[{id:'ink',color:'K',capacity:2}]]});game.dispatch(0);game.dispatch(1);
  const h=makeHarness(game);h.advance(0,true);assert.equal(h.calls[0].budget,5);const result=h.processed[0],counts={};for(const person of result.removed)counts[person.carId]=(counts[person.carId]||0)+1;
  assert.deepEqual(counts,{mint:3,ink:2});assert.equal(result.departed.length,2);assert.equal(game.state.status,'won');assert.equal(countBeads(game.state.grid),0);
});

test('same-color cars share a cohort through the actual engine cursor without either car exceeding its capacity',()=>{
  const game=new GameEngine({grid:[Array(8).fill('C')],queues:[[{id:'small',color:'C',capacity:3}],[{id:'large',color:'C',capacity:5}]]});game.dispatch(0);game.dispatch(1);
  const h=makeHarness(game);h.advance(0,true);const counts={};for(const person of h.processed[0].removed)counts[person.carId]=(counts[person.carId]||0)+1;
  assert.deepEqual(counts,{small:3,large:5});assert.equal(h.calls[0].budget,8);assert.equal(game.state.collected,8);
});

test('a later cohort budgets logical seats only, excluding people already reserved in flight',()=>{
  const game=parkedGame({count:8});const earlier=game.tick(3);assert.equal(earlier.removed.length,3);const h=makeHarness(game);h.context.fx.count=3;h.context.visualSlots[0].remaining=8;h.context.visualSlots[0].pendingArrivals=3;
  h.advance(0,true);assert.equal(h.calls[0].budget,5);assert.equal(h.processed[0].removed.length,5);assert.equal(game.state.collected,8);assert.equal(game.state.remaining,0);
});

test('five 28-seat cars form one bounded 140-person cohort, while a saturated canvas cannot mutate the engine',()=>{
  const game=new GameEngine({grid:[Array(140).fill('C')],queues:Array.from({length:5},()=>[{color:'C',capacity:28}])});for(let lane=0;lane<5;lane++)game.dispatch(lane);
  const h=makeHarness(game);h.advance(0,true);assert.equal(h.context.fx.max,140);assert.equal(h.calls[0].budget,140);assert.equal(h.processed[0].removed.length,140);assert.equal(game.state.status,'won');
  const full=makeHarness(parkedGame()),before=full.context.engine.snapshot();full.context.fx.count=140;full.advance(1000,true);assert.equal(full.calls.length,0);assert.deepEqual(full.context.engine.snapshot(),before);
  full.context.fx.count=120;full.advance(1000,true);assert.equal(full.calls[0].budget,20);assert.equal(full.processed[0].removed.length,20);
});

test('five blocked slots remain lost until explicit rescue(3), preserving exactly two cars and color counts',()=>{
  const colors=['R','G','B','Y','P'],game=new GameEngine({grid:[colors,Array(5).fill('K')],queues:colors.map(color=>[{color,capacity:1},{color:'K',capacity:1}])});for(let lane=0;lane<5;lane++)game.dispatch(lane);
  assert.equal(game.state.status,'lost');const before=game.snapshot(),h=makeHarness(game);game.recall=()=>{throw Error('automatic recall is forbidden');};const rescue=game.rescue.bind(game);let rescues=0;game.rescue=count=>{rescues++;assert.equal(count,3);return rescue(count);};
  for(const time of[0,240,10000])h.advance(time,true);assert.equal(h.calls.length,0);assert.equal(rescues,0);assert.deepEqual(game.snapshot(),before);
  assert.equal(game.rescue(3).departed.length,3);assert.equal(game.state.slots.filter(Boolean).length,2);assert.equal(countBeads(game.state.grid),game.state.remaining);
});

test('a completely blocked car does not invent passengers or automatically dispatch, rescue or recall',()=>{
  const game=new GameEngine({grid:[['C'],['K']],queues:[[{color:'C',capacity:1}],[{color:'K',capacity:1}]]});game.dispatch(0);const before=game.snapshot(),h=makeHarness(game);
  for(const name of['dispatch','rescue','recall'])game[name]=()=>{throw Error('scheduler may not '+name);};for(const time of[240,480,720])h.advance(time);
  assert.equal(h.calls.length,3);assert.ok(h.calls.every(c=>c.removed===0));assert.deepEqual(game.snapshot(),before);
});

test('actual first-level reference cars complete all 1216 people through whole-cohort scheduler calls',()=>{
  const game=new GameEngine({grid:LEVELS[0].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:7});
  for(const name of['pull','rescue','recall'])game[name]=()=>{throw Error('reference flow may not '+name);};const h=makeHarness(game);let now=0;
  for(const lane of game.solution){const sent=game.dispatch(lane);assert.equal(sent.ok,true);h.context.visualSlots=game.state.slots.map(car=>car?{...car,entering:false}:null);now+=240;h.advance(now);assert.equal(game.state.slots[sent.slot],null);assert.notEqual(game.state.status,'lost');assert.equal(countBeads(game.state.grid),game.state.remaining);}
  assert.equal(game.state.status,'won');assert.equal(game.state.collected,game.state.total);assert.equal(game.state.moves,game.solution.length);assert.equal(h.calls.length,game.solution.length);
  assert.equal(h.processed.reduce((n,result)=>n+result.removed.length,0),game.state.total);assert.ok(h.calls.every(call=>call.budget<=28&&call.removed===call.budget));assert.equal(h.processed.filter(result=>result.status==='won').length,1);
});
