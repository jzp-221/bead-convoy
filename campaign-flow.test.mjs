import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { GameEngine, countBeads,walkable,generateLegacyQueues,generatePreviousDQueues } from './dist/engine.js';
import { LEVELS, CLASSIC_LEVELS, PALETTE } from './dist/levels.js';

const gamePath=new URL('./dist/game.js',import.meta.url),source=fs.readFileSync(gamePath,'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
const totals=LEVELS.map(level=>countBeads(level.rows.map(row=>[...row].map(c=>c==='.'?null:c))));
const geometryFor=index=>({cell:10,beads:LEVELS[index].rows.map((row,y)=>[...row].map((_,x)=>({x:x*10+5,y:y*10+5}))),slots:Array.from({length:5},(_,slot)=>({x:25+slot*55,y:LEVELS[index].rows.length*10+80}))});
function region(begin,end){
  const start=source.indexOf(begin),stop=source.indexOf(end,start);
  assert.ok(start>=0&&stop>start,`actual region required: ${begin}`);
  return source.slice(start+begin.length,stop);
}
function declaration(name){
  const start=source.indexOf(`function ${name}(`),stop=source.indexOf('\nfunction ',start+1);
  assert.ok(start>=0&&stop>start,`actual function required: ${name}`);
  return source.slice(start,stop);
}

test('three real campaigns finish through the actual scheduler, flights, arrival counters and departure gates',()=>{
  let context,now=0,boardRemoved=0,currentArrivals=0,currentTicks=0,maxWalkers=0;
  let deliveredByCar=new Map(),boardingOrder=new Map(),durations=[];
  const reveals=[0,0,0],savedSnapshots=[],reports=[];
  const classes=()=>{const set=new Set();return{toggle(name,on){on?set.add(name):set.delete(name);},contains:name=>set.has(name)};};
  const slotViews=Array.from({length:5},()=>({
    car:{classList:classes()},counter:{textContent:''},bay:{classList:classes(),setAttribute(){}},feedback:{},
  }));
  const nodes={overlay:{hidden:true},remaining:{textContent:''}};
  context=vm.createContext({
    GameEngine,LEVELS,CLASSIC_LEVELS,PALETTE,walkable,generateLegacyQueues,generatePreviousDQueues,haptic:null,slotViews,names:{Y:'小黄',V:'紫薯',C:'薄荷',W:'奶盖',K:'墨墨',B:'蓝莓',G:'果果',O:'橙子',L:'雾雾',R:'莓莓',P:'桃桃'},
    engine:null,campaign:null,currentLevel:0,elapsed:0,history:[],visualSlots:[],fx:null,
    busy:false,entryControl:{active:null,rescuePending:false},presentationPaused:false,lastCollect:0,frameTime:0,speed:1,animationEpoch:0,terminalShown:null,lastLogicStatus:'playing',
    document:{hidden:false},motion:{matches:false},desk:{classList:classes()},
    geometry:geometryFor(0),
    performance:{now:()=>now},copy:plain,
    $:id=>{assert.ok(nodes[id],`unexpected UI dependency ${id}`);return nodes[id];},
    syncBoard(grid,removed){
      assert.equal(countBeads(grid),context.engine.state.remaining);
      assert.equal(context.engine.state.collected+context.engine.state.remaining,context.engine.state.total);
      if(removed){assert.ok(removed.length>0&&removed.length<=140);boardRemoved+=removed.length;}
    },
    renderStatus(){},refreshCarProgress(){},updateBoardLabel(){},vibrate(){},playMotion(){return null;},onCarGulp(){},onCarDeparture(){},
    renderParking(slots=[0,1,2,3,4]){
      for(const slot of slots)slotViews[slot].counter.textContent=context.visualSlots[slot]?.remaining??'';
    },
    pulseArrival(slot){
      currentArrivals++;
      const visual=context.visualSlots[slot];
      assert.ok(visual.remaining>=0,'arrival counter cannot go negative');
      assert.equal(Number(slotViews[slot].counter.textContent),visual.remaining);
    },
    save(){
      context.campaign=context.captureCampaign(context.campaign,context.currentLevel,context.engine,context.elapsed,context.history);
      assert.ok(context.campaignSnapshotValid(context.campaign.levels[context.currentLevel].snapshot,context.currentLevel));
      savedSnapshots.push(context.currentLevel);
    },
    revealResult(){
      assert.equal(context.engine.state.status,'won','the reference sequence must never enter lost');
      assert.equal(context.fx.count,0,'won cannot open before the last flight arrives');
      assert.ok(context.visualSlots.every(car=>car===null),'won cannot open before the last visual car departs');
      assert.equal(boardRemoved,context.engine.state.total);assert.equal(currentArrivals,context.engine.state.total);
      reveals[context.currentLevel]++;
      context.campaign=context.awardCampaignSticker(context.campaign,context.currentLevel,{
        beads:context.engine.state.collected,moves:context.engine.state.moves,elapsed:context.elapsed,
      },1700000000000+context.currentLevel);
    },
  });
  const extracted=[
    region('// BEGIN CAMPAIGN_STATE','// END CAMPAIGN_STATE'),
    region('// BEGIN PARTICLE_LAYER','// END PARTICLE_LAYER'),
    declaration('firstPhysicalFreeSlot'),declaration('visualCar'),
    region('// BEGIN ARRIVAL_MODEL','// END ARRIVAL_MODEL'),
    declaration('advanceAutoCollection'),
    'globalThis.makeFlights=options=>new ParticleLayer(null,options);',
  ].join('\n\n');
  vm.runInContext(extracted,context,{filename:gamePath.pathname});
  context.campaign=context.createCampaign();
  const expectedMoves=[];
  for(let index=0;index<3;index++){
    now=0;boardRemoved=0;currentArrivals=0;currentTicks=0;maxWalkers=0;deliveredByCar=new Map();boardingOrder=new Map();durations=[];
    context.currentLevel=index;context.elapsed=0;context.history=[];context.visualSlots=Array(5).fill(null);
    context.animationEpoch++;context.terminalShown=null;context.lastLogicStatus='playing';context.lastCollect=0;context.frameTime=0;
    context.speed=index===1?2:1;
    const engine=new GameEngine({grid:LEVELS[index].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:index+7});
    expectedMoves[index]=engine.solution.length;const largestCar=Math.max(...engine.state.queues.flat().map(car=>car.capacity));context.geometry=geometryFor(index);
    engine.pull=()=>{throw new Error('flow may not call pull');};
    engine.rescue=()=>{throw new Error('reference flow may not rescue');};
    engine.recall=()=>{throw new Error('automatic recall is forbidden');};
    const tick=engine.tick.bind(engine);
    engine.tick=budget=>{assert.ok(budget>0&&budget<=140);assert.ok(budget<=engine.state.slots.reduce((n,c)=>n+(c?.remaining||0),0),'a cohort only reserves real logical seats');currentTicks++;return tick(budget);};
    context.engine=engine;
    context.fx=context.makeFlights({onArrival:p=>{
      assert.ok(Number.isFinite(p.totalDuration)&&p.totalDuration>=p.duration,'arrival deadline includes actual door-queue delay');
      assert.ok(context.frameTime>=p.t+p.totalDuration,'no counter can advance before the actual walking/boarding deadline');
      const order=boardingOrder.get(p.carId);assert.ok(order?.length);assert.equal(order.shift(),p.id,'people sharing a car board in their dispatched order');
      const before=context.visualSlots[p.slot].remaining;
      deliveredByCar.set(p.carId,(deliveredByCar.get(p.carId)||0)+1);
      context.receiveBead(p,context.frameTime);
      assert.equal(context.visualSlots[p.slot].remaining,before-1,'one arrival changes exactly one visible unit');
    },reducedMotion:false,max:140});
    const add=context.fx.add.bind(context.fx);
    context.fx.add=data=>{
      const before=Number(slotViews[data.slot].counter.textContent),result=add(data);
      assert.equal(result.accepted,true);
      const person=context.fx.particles.find(p=>p.id===result.id);assert.ok(person);
      assert.ok(person.totalDuration>=person.duration);durations.push(person.totalDuration);
      const order=boardingOrder.get(person.carId)||[];order.push(person.id);boardingOrder.set(person.carId,order);
      assert.equal(Number(slotViews[data.slot].counter.textContent),before,'launch cannot pre-count a walker');
      return result;
    };
    for(const lane of engine.solution){
      const slot=context.firstPhysicalFreeSlot();
      assert.ok(slot>=0);assert.equal(context.visualSlots[slot],null,'logical empty slot must also be visually free');
      context.history.push(engine.snapshot());if(context.history.length>40)context.history.shift();
      const sent=engine.dispatch(lane,slot);assert.equal(sent.ok,true);assert.equal(sent.slot,slot);
      context.visualSlots[slot]=context.visualCar(sent.car);slotViews[slot].counter.textContent=sent.car.remaining;
      let frames=0;
      while(context.visualSlots[slot]||context.fx.count){
        assert.ok(++frames<2000,'every reference car must complete its real route, door queue and departure');
        now+=15;context.frameTime=now;
        if(engine.state.status==='playing')context.elapsed+=.015;
        context.fx.frame(now);
        context.processDepartures(now);
        context.advanceAutoCollection(now);
        maxWalkers=Math.max(maxWalkers,context.fx.count);assert.ok(context.fx.count<=140,'walking concurrency stays bounded by five actual carloads');
        for(let active=0;active<context.visualSlots.length;active++){const v=context.visualSlots[active];if(!v)continue;assert.equal(v.remaining,v.capacity-(deliveredByCar.get(v.id)||0),'display counts only people that reached this car');assert.equal(Number(slotViews[active].counter.textContent),v.remaining);}
        assert.notEqual(engine.state.status,'lost');
        assert.equal(countBeads(engine.state.grid),engine.state.remaining);
      }
    }
    context.maybeRevealTerminal();context.save();
    assert.equal(engine.state.status,'won');assert.equal(engine.state.collected,totals[index]);assert.equal(engine.state.remaining,0);
    assert.equal(engine.state.moves,expectedMoves[index]);assert.equal(context.fx.count,0);assert.equal(maxWalkers,largestCar,'the largest actual carload walks as one cohort');
    assert.ok(context.visualSlots.every(car=>car===null));assert.equal(currentArrivals,totals[index]);assert.equal(boardRemoved,totals[index]);
    assert.equal(reveals[index],1,'terminal gate awards once after the final visual departure');
    assert.equal(Object.keys(context.campaign.stickers).length,index+1);
    assert.equal(context.campaign.stickers[index].stats.moves,expectedMoves[index]);
    assert.ok([...boardingOrder.values()].every(order=>order.length===0),'no unseen passenger remains in a door queue');
    assert.equal(context.desk.classList.contains('has-walkers'),false);
    assert.ok(slotViews.every(view=>!view.car.classList.contains('door-open')&&!view.bay.classList.contains('approach')),'all boarding decorations settle after the last arrival');
    reports.push({level:index+1,speed:context.speed,moves:engine.state.moves,beads:currentArrivals,tickCalls:currentTicks,maxWalkers,minTotalDurationMs:Math.min(...durations),maxTotalDurationMs:Math.max(...durations),visualFinishMs:now});
  }
  const saved=plain(context.campaign),restored=context.normalizeCampaign(saved);
  assert.deepEqual(plain(restored),saved,'all three complete states, histories, settings and stickers survive serialization');
  assert.deepEqual(Object.keys(restored.levels),['0','1','2']);assert.deepEqual(Object.keys(restored.stickers),['0','1','2']);
  for(let index=0;index<3;index++){
    assert.equal(restored.levels[index].snapshot.state.status,'won');
    assert.equal(restored.stickers[index].stats.beads,totals[index]);assert.equal(restored.stickers[index].stats.moves,expectedMoves[index]);
    assert.equal(restored.stickers[index].pasted,false);
  }
  assert.ok(savedSnapshots.length>=expectedMoves.reduce((a,b)=>a+b,0));
  console.log(JSON.stringify({campaignFlow:'PASS',reports,reveals,savedStates:savedSnapshots.length}));
});

test('canceling the real walking presentation clears persistent boarding decoration and cannot deliver old passengers',()=>{
  const classes=(initial=[])=>{const set=new Set(initial);return{toggle(name,on){on?set.add(name):set.delete(name);},remove(...names){names.forEach(name=>set.delete(name));},contains:name=>set.has(name)};};
  const arrivals=[],canceled=[],desk={classList:classes(['has-walkers'])};
  const slotViews=Array.from({length:5},(_,i)=>({bay:{classList:classes(i<2?['approach']:[])},car:i<2?{classList:classes(['door-open'])}:null}));
  const context=vm.createContext({desk,slotViews,cancelEntryWork(){},animationEpoch:4,collectionEpoch:7,terminalShown:'old',fx:null,
    activeAnimations:new Set([{cancel(){canceled.push('car-motion');}}]),arrivals});
  vm.runInContext(region('// BEGIN PARTICLE_LAYER','// END PARTICLE_LAYER')+'\n'+declaration('clearAutoEffects')+'\nfx=new ParticleLayer(null,{onArrival:p=>arrivals.push(p.id)});',context);
  for(let slot=0;slot<2;slot++)context.fx.add({fromX:0,fromY:0,toX:30,toY:30,t:0,duration:1000,size:12,carId:'old-'+slot,slot});
  assert.equal(context.fx.count,2);context.clearAutoEffects();context.fx.frame(10000);
  assert.equal(context.fx.count,0);assert.deepEqual(arrivals,[],'canceled people never change a later car count');
  assert.equal(context.desk.classList.contains('has-walkers'),false);
  assert.ok(slotViews.every(view=>!view.bay.classList.contains('approach')),'persistent bay must not retain an approach light after undo/restart/rescue');
  assert.ok(slotViews.every(view=>!view.car?.classList.contains('door-open')),'canceled cars close their decorative door');
  assert.deepEqual(canceled,['car-motion']);assert.equal(context.activeAnimations.size,0);
  assert.equal(context.animationEpoch,5);assert.equal(context.collectionEpoch,8);assert.equal(context.terminalShown,null);
});
