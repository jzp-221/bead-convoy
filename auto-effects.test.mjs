import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { GameEngine } from './dist/engine.js';

// Compile the actual presentation implementation, never a duplicate model.
const gameURL = new URL('./dist/game.js', import.meta.url);
const source = readFileSync(gameURL, 'utf8');
const beginMarker = '// BEGIN ARRIVAL_MODEL';
const start = source.indexOf(beginMarker);
const end = source.indexOf('// END ARRIVAL_MODEL', start);
assert.ok(start >= 0 && end > start, 'The shipped arrival model must be present');

function extractFunction(name) {
  const match = new RegExp(`\\b(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(source);
  assert.ok(match, `The shipped ${name} function must be present`);
  for (let stop = source.indexOf('}', match.index); stop !== -1; stop = source.indexOf('}', stop + 1)) {
    const fragment = source.slice(match.index, stop + 1);
    try {
      new vm.Script(`(${fragment})`);
      return fragment;
    } catch (error) {
      if (error.name !== 'SyntaxError') throw error;
    }
  }
  assert.fail(`Could not extract ${name}`);
}

const implementation = [
  ...['firstPhysicalFreeSlot', 'visualCar', 'setPresentationPaused'].map(extractFunction),
  source.split('// BEGIN ENTRY_REQUESTS')[1].split('// END ENTRY_REQUESTS')[0],
  source.slice(start + beginMarker.length, end),
].join('\n');

function fakeNode() {
  const attributes = new Map(), classes = new Set();
  return {
    style: { cssText: '' }, textContent: '',
    classList: { add: (...values) => values.forEach(value => classes.add(value)), remove: (...values) => values.forEach(value => classes.delete(value)), toggle(name,on) { on ? classes.add(name) : classes.delete(name); } },
    setAttribute: (name, value) => attributes.set(name, String(value)),
    remove() {}, cloneNode: () => fakeNode(),
    getBoundingClientRect: () => ({ left: 20, top: 40, width: 60, height: 90 }),
    querySelector: () => null,
  };
}

function harness({ reducedMotion = false, rejectNextParticle = false, realEngine = null } = {}) {
  const calls = Object.fromEntries([
    'syncBoard', 'renderParking', 'renderQueue', 'renderStatus', 'updateBoardLabel', 'save', 'vibrate',
    'revealResult', 'pulseArrival', 'onCarGulp', 'onCarDeparture', 'playMotion', 'fxAdd', 'fxPaused', 'engineDispatch', 'snapshot', 'say', 'sound', 'catGesture', 'entryFeedback', 'refreshEntryNote', 'refreshCarProgress',
  ].map(name => [name, []]));
  const nodes = { remaining: fakeNode(), overlay: { hidden: true }, queue: fakeNode() };
  const slotViews = Array.from({ length: 5 }, () => ({ bay: fakeNode(), car: fakeNode(), counter: fakeNode(), feedback: {} }));
  const animations = [];
  let context;
  const fx = {
    particles: [], paused: false,
    get count() { return this.particles.length; },
    add(particle) {
      calls.fxAdd.push(particle);
      if (rejectNextParticle && particle.duration > 0) { rejectNextParticle = false; return { accepted: false, reason: 'capacity' }; }
      if (reducedMotion || particle.duration === 0) context.receiveBead(particle, context.frameTime);
      else this.particles.push(particle);
      return { accepted: true };
    },
    setPaused(paused, now) { this.paused = paused; calls.fxPaused.push([paused, now]); },
  };
  const state = { status: 'playing', remaining: 100, grid: [[null]], slots: Array(5).fill(null) };
  const engine = realEngine || {
    state,
    snapshot() { calls.snapshot.push([]); return { state: structuredClone(state) }; },
    dispatch(...args) { calls.engineDispatch.push(args); return { ok: false, reason: 'no-slot' }; },
  };
  if(realEngine){
    const snapshot=engine.snapshot.bind(engine),dispatch=engine.dispatch.bind(engine);
    engine.snapshot=(...args)=>{calls.snapshot.push(args);return snapshot(...args);};
    engine.dispatch=(...args)=>{calls.engineDispatch.push(args);return dispatch(...args);};
  }
  context = vm.createContext({
    engine, fx, slotViews, visualSlots: Array(5).fill(null),
    animationEpoch: 0, cohortSerial:0, terminalShown: null, lastLogicStatus: 'playing', frameTime: 0,
    busy: false, presentationPaused: false, pausedAt: 0, lastCollect: 0, lastFrame: 0,
    document:{hidden:false}, activeAnimations: new Set(), motion: { matches: reducedMotion }, speed: 1, history: [],
    geometry: { beads: Array.from({ length: 38 }, (_, y) => Array.from({ length: 32 }, (_, x) => ({ x: x * 10, y: y * 10 }))), slots: Array.from({ length: 5 }, (_, slot) => ({ x: slot * 60, y: 500 })), cell: 7 },
    haptic:{play(){}}, PALETTE: { C: { hex: '#48D5E3' } }, names: { C: '薄荷' }, desk: fakeNode(),
    performance: { now: () => context.frameTime }, copy: value => JSON.parse(JSON.stringify(value)),
    $(id) { assert.ok(id in nodes, `Unexpected DOM dependency: ${id}`); return nodes[id]; },
    blocked: () => context.busy || !nodes.overlay.hidden,
    playMotion(element, frames, options) {
      calls.playMotion.push({ element, frames, options });
      if (reducedMotion) return null;
      let resolve;
      const finished = new Promise(done => { resolve = done; });
      const animation = { finished, resolve, pause() {}, play() {}, cancel() {} };
      animations.push(animation);
      return animation;
    },
    finished: animation => animation?.finished || Promise.resolve(),
    ...Object.fromEntries(Object.keys(calls).filter(name => name !== 'playMotion').map(name => [name, (...args) => calls[name].push(args)])),
    renderParking(slots=[0,1,2,3,4]) {calls.renderParking.push([slots]);for(const slot of slots)slotViews[slot].counter.textContent=String(context.visualSlots[slot]?.remaining??'');},
  });
  vm.runInContext(implementation, context, { filename: gameURL.pathname });

  function putCar(slot, remaining, { id = `car-${slot}`, phase = 'parked', phaseStart = 0 } = {}) {
    const car = { id, color: 'C', remaining, capacity: remaining };
    engine.state.slots[slot] = { ...car };
    context.visualSlots[slot] = { ...car, phase, phaseStart, pendingArrivals: 0, logicalDone: false };
    slotViews[slot].counter.textContent = String(remaining);
    return context.visualSlots[slot];
  }
  function launch(slot, now = 0, status = 'playing') {
    if(realEngine){
      const result=engine.tick(1);assert.equal(result.removed.length,1);assert.equal(result.removed[0].slot,slot);
      context.frameTime=now;context.processAutoResult(result,now);return calls.fxAdd.at(-1);
    }
    const car = engine.state.slots[slot];
    assert.ok(car && car.remaining > 0, 'Fixture must have a live logical car');
    car.remaining--;
    engine.state.remaining--;
    engine.state.status = status;
    const departed = car.remaining ? [] : [{ ...car, slot }];
    if (departed.length) engine.state.slots[slot] = null;
    context.frameTime = now;
    context.processAutoResult({ status, removed: [{ x: 2, y: 5, color: 'C', slot, carId: car.id }], departed }, now);
    return calls.fxAdd.at(-1);
  }
  function arrive(particle, now) {
    const index = fx.particles.indexOf(particle);
    assert.ok(index >= 0, 'Fixture must deliver a pending particle exactly once');
    fx.particles.splice(index, 1); // Real ParticleLayer frees capacity before callbacks.
    context.frameTime = now;
    context.receiveBead(particle, now);
  }
  async function settleEntry(operation){
    // Resolve the real dispatch function's short entry awaits, without running
    // collection or advancing any in-flight passenger on its behalf.
    for(let turn=0;turn<8;turn++){for(const animation of animations)animation.resolve();await Promise.resolve();}
    await operation;
  }
  return { context, engine, fx, calls, slotViews, animations, nodes, putCar, launch, arrive, settleEntry };
}

test('launch removes the board bead immediately but only arrival decrements the visual counter', () => {
  const h = harness(), car = h.putCar(0, 2);
  const particle = h.launch(0, 100);
  assert.equal(h.engine.state.slots[0].remaining, 1);
  assert.equal(car.remaining, 2, 'Visual car must not share the logical car object');
  assert.equal(h.slotViews[0].counter.textContent, '2');
  assert.equal(car.pendingArrivals, 1);
  assert.equal(h.calls.syncBoard.length, 1);
  assert.equal(h.calls.pulseArrival.length, 0);
  h.arrive(particle, 400);
  assert.equal(car.remaining, 1);
  assert.equal(Number(h.slotViews[0].counter.textContent), 1);
  assert.equal(car.pendingArrivals, 0);
  assert.equal(car.phase, 'parked');
  assert.equal(h.calls.pulseArrival.length, 1);
});

test('out-of-order arrivals count down monotonically and only the final pending arrival starts gulp', () => {
  const h = harness(), car = h.putCar(0, 3);
  const particles = [h.launch(0, 0), h.launch(0, 90), h.launch(0, 180)];
  assert.equal(h.engine.state.slots[0], null);
  assert.equal(car.logicalDone, true);
  assert.equal(car.remaining, 3);
  assert.equal(car.pendingArrivals, 3);
  for (const [step, index] of [2, 0, 1].entries()) {
    h.arrive(particles[index], 400 + step * 10);
    assert.equal(car.remaining, 2 - step);
    assert.equal(car.pendingArrivals, 2 - step);
    assert.equal(car.phase, step === 2 ? 'gulp' : 'parked');
  }
  assert.equal(car.phaseStart, 420);
});

test('a logical departure cannot start gulp before its still-flying final bead arrives', () => {
  const h = harness(), car = h.putCar(0, 1);
  const particle = h.launch(0, 0);
  h.context.processDepartures(10000);
  assert.equal(car.logicalDone, true);
  assert.equal(car.pendingArrivals, 1);
  assert.equal(car.phase, 'parked');
  assert.equal(h.calls.playMotion.length, 0);
  h.arrive(particle, 10001);
  assert.equal(car.remaining, 0);
  assert.equal(car.phase, 'gulp');
});

test('the slot stays reserved through arrival, 120ms gulp and the complete 420ms departure', () => {
  const h = harness(), car = h.putCar(0, 1);
  const particle = h.launch(0, 0, 'won');
  assert.equal(h.context.firstPhysicalFreeSlot(), 1, 'later empty bays remain available while this bay is reserved');
  h.arrive(particle, 300);
  assert.equal(car.phase, 'gulp');
  assert.equal(Number(h.slotViews[0].counter.textContent), 0);
  h.context.processDepartures(419);
  assert.equal(car.phase, 'gulp');
  h.context.processDepartures(420);
  assert.equal(car.phase, 'depart');
  assert.equal(h.context.firstPhysicalFreeSlot(), 1, 'later empty bays remain available while this bay is reserved');
  h.context.processDepartures(839);
  assert.equal(h.context.visualSlots[0], car);
  assert.equal(h.calls.revealResult.length, 0);
  h.context.processDepartures(840);
  assert.equal(h.context.visualSlots[0], null);
  assert.equal(h.context.firstPhysicalFreeSlot(), 0);
  assert.equal(h.calls.revealResult.length, 1);
  h.context.processDepartures(1000);
  assert.equal(h.calls.revealResult.length, 1, 'A terminal result must be shown exactly once');
});

test('a delayed frame starts a full departure rather than releasing a newly departing car immediately', () => {
  const h = harness();
  h.putCar(0, 1);
  const particle = h.launch(0, 0, 'won');
  h.arrive(particle, 100);
  h.context.processDepartures(1000);
  assert.equal(h.context.visualSlots[0]?.phase, 'depart');
  assert.equal(h.context.visualSlots[0]?.phaseStart, 1000);
  assert.equal(h.calls.revealResult.length, 0);
  h.context.processDepartures(1419);
  assert.ok(h.context.visualSlots[0]);
  h.context.processDepartures(1420);
  assert.equal(h.context.visualSlots[0], null);
  assert.equal(h.calls.revealResult.length, 1);
});

test('a pending first car does not block a real UI dispatch into the next bay or lose its original passenger', async () => {
  const engine=new GameEngine({grid:[['C','C','C']],queues:[[{id:'old-car',color:'C',capacity:1},{id:'next-car',color:'C',capacity:2}]],slots:5});
  const h=harness({realEngine:engine});await h.settleEntry(h.context.dispatch(0));
  const old=h.context.visualSlots[0],person=h.launch(0,100);
  assert.equal(engine.state.slots[0],null);assert.equal(old.pendingArrivals,1);assert.equal(h.context.firstPhysicalFreeSlot(),1);
  const incoming=h.context.dispatch(0),next=h.context.visualSlots[1];
  assert.equal(h.context.busy,true,'the next car keeps the short entry guard');
  assert.equal(h.context.visualSlots[0],old);assert.equal(next.id,'next-car');assert.equal(next.remaining,2);
  assert.deepEqual(h.calls.engineDispatch,[[0,0],[0,1]]);assert.equal(h.fx.count,1);
  h.arrive(person,500);
  assert.equal(old.remaining,0);assert.equal(old.pendingArrivals,0);assert.equal(old.phase,'gulp');
  assert.equal(h.context.visualSlots[0],old);assert.equal(next.remaining,2);assert.equal(Number(h.slotViews[1].counter.textContent),2);
  assert.equal(h.context.busy,true,'old arrivals cannot unlock the incoming car');
  await h.settleEntry(incoming);assert.equal(h.context.busy,false);assert.equal(h.context.visualSlots[0],old);
});

test('gulp and departure bays are skipped until the actual car finishes leaving',()=>{
  const h=harness(),gulp=h.putCar(0,0,{phase:'gulp',phaseStart:100}),depart=h.putCar(1,0,{phase:'depart',phaseStart:100});
  h.engine.state.slots[0]=null;h.engine.state.slots[1]=null;
  assert.equal(h.context.firstPhysicalFreeSlot(),2);
  h.context.processDepartures(219);assert.equal(gulp.phase,'gulp');assert.equal(h.context.firstPhysicalFreeSlot(),2);
  h.context.processDepartures(220);assert.equal(gulp.phase,'depart');assert.equal(h.context.visualSlots[1],depart);assert.equal(h.context.firstPhysicalFreeSlot(),2);
  h.context.processDepartures(519);assert.equal(h.context.firstPhysicalFreeSlot(),2);
  h.context.processDepartures(520);assert.equal(h.context.visualSlots[1],null);assert.equal(h.context.firstPhysicalFreeSlot(),1);
  h.context.processDepartures(640);assert.equal(h.context.visualSlots[0],null);assert.equal(h.context.firstPhysicalFreeSlot(),0);
});

test('five physically occupied bays reject dispatch before taking a snapshot even when the engine has holes',async()=>{
  const h=harness();for(let slot=0;slot<5;slot++)h.putCar(slot,2,{phase:slot===0?'depart':slot===1?'gulp':'parked'});
  h.engine.state.slots[0]=null;h.engine.state.slots[1]=null;h.context.visualSlots[2].pendingArrivals=1;
  const before=h.context.visualSlots.slice();assert.equal(h.context.firstPhysicalFreeSlot(),-1);
  await h.context.dispatch(2);
  assert.equal(h.calls.snapshot.length,0);assert.equal(h.calls.engineDispatch.length,0);assert.equal(h.context.history.length,0);
  assert.ok(before.every((car,slot)=>h.context.visualSlots[slot]===car),'no visual car is overwritten');
});

test('physical vacancy selection requires both logical and visual emptiness',()=>{
  const h=harness();h.putCar(0,2);h.context.visualSlots[0]=null;
  h.putCar(1,0,{phase:'depart'});h.engine.state.slots[1]=null;
  h.putCar(3,2);h.putCar(4,0,{phase:'gulp'});h.engine.state.slots[4]=null;
  assert.equal(h.context.firstPhysicalFreeSlot(),2,'a logical-only hole and a visual-only hole are not free');
  h.engine.state.slots[2]={id:'new-logical-car'};assert.equal(h.context.firstPhysicalFreeSlot(),-1);
  h.context.visualSlots[1]=null;assert.equal(h.context.firstPhysicalFreeSlot(),1);
});

test('actual UI dispatch fills five real engine slots and rejects a sixth without consuming its queued car',async()=>{
  const engine=new GameEngine({grid:[Array(6).fill('C')],queues:[Array.from({length:6},(_,i)=>({id:'line-'+i,color:'C',capacity:1}))],slots:5});
  const h=harness({realEngine:engine});
  for(let slot=0;slot<5;slot++){
    const operation=h.context.dispatch(0);assert.equal(h.context.busy,true);
    assert.equal(h.context.visualSlots[slot].id,'line-'+slot);await h.settleEntry(operation);
    assert.equal(h.context.busy,false);assert.equal(engine.state.moves,slot+1);assert.equal(h.fx.count,0);
  }
  assert.equal(h.context.firstPhysicalFreeSlot(),-1);assert.equal(engine.state.status,'playing','five collecting cars are not a blocked loss');
  const snapshots=h.calls.snapshot.length,history=h.context.history.length,queued=JSON.stringify(engine.state.queues),before=h.context.visualSlots.slice();
  await h.context.dispatch(0);
  assert.equal(engine.state.moves,5);assert.equal(JSON.stringify(engine.state.queues),queued);
  assert.equal(h.calls.snapshot.length,snapshots);assert.equal(h.context.history.length,history);assert.equal(h.calls.engineDispatch.length,5);
  assert.ok(before.every((car,slot)=>h.context.visualSlots[slot]===car));
});

test('an old playing arrival cannot unlock newer work or bypass the final win presentation', () => {
  const h = harness();
  h.putCar(0, 1); h.putCar(1, 1);
  const old = h.launch(0, 0, 'playing');
  h.launch(1, 45, 'won');
  h.context.busy = true;
  h.arrive(old, 300);
  assert.equal(h.context.busy, true, 'Arrival callbacks must never clear an operator busy state');
  assert.equal(h.calls.revealResult.length, 0);
  assert.equal(h.fx.count, 1);
});

test('victory waits for every car arrival and every departure, including an older car', () => {
  const h = harness();
  h.putCar(0, 1); h.putCar(1, 1);
  const old = h.launch(0, 0, 'playing'), final = h.launch(1, 45, 'won');
  h.arrive(final, 300);
  assert.equal(h.calls.revealResult.length, 0);
  h.arrive(old, 310);
  h.context.processDepartures(420);
  h.context.processDepartures(430);
  h.context.processDepartures(840);
  assert.equal(h.context.visualSlots[1], null);
  assert.ok(h.context.visualSlots[0], 'An older car still departing must keep the victory barrier closed');
  assert.equal(h.calls.revealResult.length, 0);
  h.context.processDepartures(850);
  assert.equal(h.calls.revealResult.length, 1);
  h.context.maybeRevealTerminal();
  assert.equal(h.calls.revealResult.length, 1);
});

test('a last-reachable-bead loss waits for all in-flight arrivals and reveals exactly once', () => {
  const h = harness();
  const car = h.putCar(0, 3);
  const first = h.launch(0, 0), last = h.launch(0, 90, 'lost');
  h.arrive(last, 390);
  assert.equal(h.calls.revealResult.length, 0);
  h.arrive(first, 400);
  assert.equal(car.remaining, 1);
  assert.equal(car.phase, 'parked');
  assert.equal(h.calls.revealResult.length, 1);
  h.context.maybeRevealTerminal();
  assert.equal(h.calls.revealResult.length, 1);
});

test('old won and lost arrivals are ignored after an animation epoch reset', async t => {
  for (const status of ['won', 'lost']) await t.test(status, () => {
    const h = harness();
    h.putCar(0, status === 'won' ? 1 : 2);
    const old = h.launch(0, 0, status);
    h.context.animationEpoch++;
    const replacement = h.putCar(0, 7); // Undo/restart may reuse the same generated car ID.
    h.context.busy = true;
    h.arrive(old, 300);
    assert.equal(replacement.remaining, 7);
    assert.equal(replacement.pendingArrivals, 0);
    assert.equal(h.slotViews[0].counter.textContent, '7');
    assert.equal(h.context.busy, true);
    assert.equal(h.calls.revealResult.length, 0);
    assert.equal(h.calls.pulseArrival.length, 0);
  });
});

test('an old arrival cannot decrement a different car reusing the same slot', () => {
  const h = harness(); h.putCar(0, 1);
  const old = h.launch(0, 0);
  const replacement = h.putCar(0, 5, { id: 'replacement-car' });
  h.arrive(old, 300);
  assert.equal(replacement.remaining, 5);
  assert.equal(replacement.pendingArrivals, 0);
  assert.equal(h.calls.pulseArrival.length, 0);
});

test('pause shifts visual phase clocks and pauses active animations without consuming paused time', () => {
  const h = harness();
  const gulp = h.putCar(0, 1, { phase: 'gulp', phaseStart: 1000 });
  const depart = h.putCar(1, 1, { phase: 'depart', phaseStart: 900 });
  const parked = h.putCar(2, 2);
  let pauses = 0, plays = 0;
  h.context.activeAnimations.add({ pause() { pauses++; }, play() { plays++; } });
  h.context.setPresentationPaused(true, 1050);
  h.context.setPresentationPaused(true, 2000);
  assert.equal(pauses, 1, 'Repeated paused frames must not restart the pause interval');
  assert.equal(gulp.phaseStart, 1000);
  h.context.setPresentationPaused(false, 2050);
  assert.equal(plays, 1);
  assert.equal(gulp.phaseStart, 2000);
  assert.equal(depart.phaseStart, 1900);
  assert.equal(parked.phaseStart, 0);
  assert.equal(h.context.lastCollect, 2050);
  assert.equal(h.context.lastFrame, 2050);
  assert.deepEqual(h.calls.fxPaused, [[true, 1050], [false, 2050]]);
  h.context.processDepartures(2119);
  assert.equal(gulp.phase, 'gulp');
  h.context.processDepartures(2120);
  assert.equal(gulp.phase, 'depart');
  assert.equal(gulp.phaseStart, 2120);
});

test('terminal barriers also wait for operator work and presentation pause', () => {
  const h = harness(); h.engine.state.status = 'lost';
  h.context.busy = true; h.context.maybeRevealTerminal();
  assert.equal(h.calls.revealResult.length, 0);
  h.context.busy = false; h.context.presentationPaused = true; h.context.maybeRevealTerminal();
  assert.equal(h.calls.revealResult.length, 0);
  h.context.presentationPaused = false; h.context.maybeRevealTerminal();
  assert.equal(h.calls.revealResult.length, 1);
});

test('reduced motion preserves arrival ordering and releases the final reservation without leaking a terminal barrier', () => {
  const h = harness({ reducedMotion: true }); h.putCar(0, 1);
  h.launch(0, 0, 'won');
  assert.equal(h.fx.count, 0);
  assert.equal(h.context.visualSlots[0].pendingArrivals, 0);
  assert.equal(Number(h.slotViews[0].counter.textContent), 0);
  assert.equal(h.context.visualSlots[0].phase, 'gulp');
  h.context.processDepartures(0);
  assert.equal(h.context.visualSlots[0], null);
  assert.equal(h.calls.revealResult.length, 1);
});

test('capacity invariant rejects a caller that bypasses the scheduler reservation instead of teleporting', () => {
  const h = harness({ rejectNextParticle: true });h.putCar(0,2);
  assert.throws(()=>h.launch(0,100),/capacity must be reserved/);
  assert.equal(h.calls.fxAdd.length,1);assert.notEqual(h.calls.fxAdd[0].duration,0);
});


test('one 18-seat cohort registers and launches everybody together, counts arrivals and keeps the bay until the last person leaves',async()=>{
  const engine=new GameEngine({grid:[Array(18).fill('C')],queues:[[{id:'group-car',color:'C',capacity:18}]],slots:5}),h=harness({realEngine:engine});
  await h.settleEntry(h.context.dispatch(0));const car=h.context.visualSlots[0],result=engine.tick(18);h.context.frameTime=1000;h.context.processAutoResult(result,1000);
  assert.equal(h.calls.syncBoard.length,1);assert.equal(h.calls.syncBoard[0][1].length,18);assert.equal(car.remaining,18);assert.equal(car.pendingArrivals,18);assert.equal(car.logicalDone,true);assert.equal(h.fx.count,18);assert.equal(h.fx.max,140);
  assert.deepEqual(h.calls.fxAdd.map(p=>p.cohortIndex),Array.from({length:18},(_,i)=>i));assert.ok(h.calls.fxAdd.every(p=>p.cohortSize===18&&p.cohortId===1));
  assert.ok(Math.max(...h.calls.fxAdd.map(p=>p.t))-Math.min(...h.calls.fxAdd.map(p=>p.t))<=110,'a cohort departs in a short wave, not 18 separate 90ms beats');
  const people=h.fx.particles.slice();for(let index=0;index<17;index++)h.arrive(people[index],2000+index);
  assert.equal(car.remaining,1);assert.equal(car.pendingArrivals,1);assert.equal(car.phase,'parked');assert.equal(h.context.visualSlots[0],car);
  h.arrive(people[17],2100);assert.equal(car.remaining,0);assert.equal(car.pendingArrivals,0);assert.equal(car.phase,'gulp');
  h.context.processDepartures(2219);assert.equal(car.phase,'gulp');h.context.processDepartures(2220);assert.equal(car.phase,'depart');h.context.processDepartures(2639);assert.equal(h.context.visualSlots[0],car);h.context.processDepartures(2640);assert.equal(h.context.visualSlots[0],null);
});

test('a multi-car batch marks only completed cars and a later batch cannot reserve the same seats twice',async()=>{
  const engine=new GameEngine({grid:[Array(6).fill('C')],queues:[[{id:'small',color:'C',capacity:1}],[{id:'large',color:'C',capacity:5}]],slots:5}),h=harness({realEngine:engine});
  await h.settleEntry(h.context.dispatch(0));await h.settleEntry(h.context.dispatch(1));const small=h.context.visualSlots[0],large=h.context.visualSlots[1];
  h.context.processAutoResult(engine.tick(3),1000);assert.equal(small.logicalDone,true);assert.equal(small.pendingArrivals,1);assert.equal(large.logicalDone,false);assert.equal(large.pendingArrivals,2);assert.equal(large.remaining,engine.state.slots[1].remaining+large.pendingArrivals);
  h.context.processAutoResult(engine.tick(5),1100);assert.equal(large.logicalDone,true);assert.equal(large.remaining,5);assert.equal(large.pendingArrivals,5);assert.equal(h.fx.count,6);assert.equal(h.calls.fxAdd.filter(p=>p.carId==='large').length,5);
  const people=h.fx.particles.slice();for(let index=people.length-1;index>=0;index--)h.arrive(people[index],2200+people.length-index);
  assert.equal(small.remaining,0);assert.equal(large.remaining,0);assert.equal(small.pendingArrivals,0);assert.equal(large.pendingArrivals,0);assert.equal(small.phase,'gulp');assert.equal(large.phase,'gulp');
});

test('reduced-motion batch delivery registers all cars before callbacks so a loss reveals only after the whole batch arrives',async()=>{
  const engine=new GameEngine({grid:[['K','K'],['C','C']],queues:Array.from({length:5},(_,i)=>[{id:'waiting-'+i,color:'C',capacity:3}]),slots:5}),h=harness({realEngine:engine,reducedMotion:true});
  for(let lane=0;lane<5;lane++)await h.settleEntry(h.context.dispatch(lane));
  const result=engine.tick(2);assert.equal(result.status,'lost');const reveals=[];h.context.revealResult=()=>reveals.push({launched:h.calls.fxAdd.length,pending:h.context.visualSlots.reduce((n,c)=>n+(c?.pendingArrivals||0),0)});
  h.context.processAutoResult(result,1000);assert.equal(h.calls.fxAdd.length,2);assert.equal(h.fx.count,0);assert.deepEqual(reveals,[{launched:2,pending:0}]);
  assert.ok(h.context.visualSlots.every(car=>car.pendingArrivals===0&&!car.logicalDone));assert.equal(h.context.visualSlots[0].remaining,2);assert.equal(h.context.visualSlots[1].remaining,2);assert.equal(h.calls.syncBoard.length,1);
});

test('a malformed mixed-car batch is rejected before any board drawing, reservation or launch',()=>{
  const h=harness(),car=h.putCar(0,3);h.putCar(1,3);
  assert.throws(()=>h.context.processAutoResult({removed:[{x:0,y:0,color:'C',slot:0,carId:car.id},{x:1,y:0,color:'C',slot:1,carId:'wrong-car'}],departed:[],status:'playing'},1000),/matching visual car/);
  assert.equal(car.pendingArrivals,0);assert.equal(h.calls.syncBoard.length,0);assert.equal(h.calls.fxAdd.length,0);
});
