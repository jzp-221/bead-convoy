import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GameEngine, countBeads, walkable, generateQueues, generatePreviousDQueues } from './dist/engine.js';
import { LEVELS, CLASSIC_LEVELS } from './dist/levels.js';

const car=(color,capacity)=>({color,capacity});
const position=bead=>[bead.x,bead.y];
const gridFor=level=>level.rows.map(row=>[...row].map(color=>color==='.'?null:color));
const metadata=JSON.parse(readFileSync(new URL('./fixtures/d1-queue-metadata.json',import.meta.url),'utf8'));

function oneColor(width,height){
  return new GameEngine({grid:Array.from({length:height},()=>Array(width).fill('R')),queues:[[car('R',width*height)]]});
}

test('one car releases a full same-color crowd across each bottom row before the row above',()=>{
  const game=oneColor(4,3);game.dispatch(0);
  const result=game.tick(12);
  assert.deepEqual(result.removed.map(position),[
    [0,2],[1,2],[2,2],[3,2],
    [0,1],[1,1],[2,1],[3,1],
    [0,0],[1,0],[2,0],[3,0],
  ]);
  assert.equal(result.status,'won');assert.equal(result.departed.length,1);
});

test('single-bead animation ticks and chunked ticks preserve the same row wave through snapshot restore',()=>{
  const single=oneColor(5,4),chunked=oneColor(5,4);single.dispatch(0);chunked.dispatch(0);
  const sequence=[];
  for(let n=0;n<8;n++)sequence.push(...single.tick(1).removed.map(position));
  const snapshot=single.snapshot(),restored=oneColor(5,4);restored.restore(snapshot);
  const tail=restored.tick(100).removed.map(position);sequence.push(...tail);
  assert.deepEqual(sequence,chunked.tick(100).removed.map(position));
  assert.deepEqual(sequence.slice(0,5),[[0,3],[1,3],[2,3],[3,3],[4,3]]);
  assert.deepEqual(sequence.slice(5,10),[[0,2],[1,2],[2,2],[3,2],[4,2]]);
  assert.equal(restored.state.status,'won');assert.equal(single.state.remaining,12,'restored play does not mutate its source');
});

test('an already connected middle gap stays walkable but waits behind matching people on a lower reachable row',()=>{
  const grid=[['K','K','K','K','K'],['K','K','R',null,'K'],['K','K','K',null,'K'],['R','K','K',null,'R']];
  assert.ok(walkable(grid).some(b=>b.x===2&&b.y===1),'side-corridor reachability is retained');
  const game=new GameEngine({grid,queues:[[car('R',3)]]});game.dispatch(0);
  assert.deepEqual(game.tick(3).removed.map(position),[[0,3],[4,3],[2,1]]);
  assert.equal(game.state.remaining,14);
});

test('row priority never creates a global row lock over a reachable middle person',()=>{
  const grid=[['K','K','K','K',null],['K','K','K','R',null],['K','K','K','K',null],['R','K','K','K',null],['K','K','K','K',null]];
  const reachable=walkable(grid);assert.ok(reachable.some(b=>b.x===3&&b.y===1));assert.ok(!reachable.some(b=>b.x===0&&b.y===3));
  const game=new GameEngine({grid,queues:[[car('R',2)]]});game.dispatch(0);
  const result=game.tick(10);assert.deepEqual(result.removed.map(position),[[3,1]]);
  assert.equal(game.state.grid[3][0],'R','a sealed lower person is not removed or used as an exit');
  assert.equal(game.state.slots[0].remaining,1);
});

test('parked-car round-robin fairness remains while each color selects its lowest reachable row',()=>{
  const grid=Array.from({length:3},()=>['R','B','R','B']);
  const game=new GameEngine({grid,queues:[[car('R',6)],[car('B',6)]]});game.dispatch(0);game.dispatch(1);
  const first=game.tick(4);
  assert.deepEqual(first.removed.map(position),[[0,2],[1,2],[2,2],[3,2]]);
  assert.deepEqual(first.removed.map(b=>b.slot),[0,1,0,1]);
  assert.equal(game.tick(8).status,'won');
});

test('the deprecated manual column gesture stops its continuation before skipping a lower-row neighbour',()=>{
  const game=oneColor(3,2);game.dispatch(0);
  assert.deepEqual(game.pull(0,0).removed.map(position),[[0,1]],'do not empty column zero while row one still has peers');
  assert.deepEqual(game.pull(1,0).removed.map(position),[[1,1]]);
  assert.deepEqual(game.pull(2,0).removed.map(position),[[2,1]],'the next selected same-color person is now in another column');
  assert.deepEqual(game.tick(3).removed.map(position),[[0,0],[1,0],[2,0]]);
});

test('legacy manual selection of another valid column still removes a person instead of returning an empty success',()=>{
  const game=oneColor(3,2);game.dispatch(0);
  const result=game.pull(2,0);assert.equal(result.ok,true);assert.deepEqual(result.removed.map(position),[[2,1]]);
});

test('D/D.1 compatibility generator exactly matches the original three shipped queue payloads',()=>{
  for(const [i,level] of CLASSIC_LEVELS.entries()){
    const generated=generatePreviousDQueues(gridFor(level),{lanes:4,maxCapacity:28,seed:i+7});
    const entry=metadata.levels[i];assert.equal(generated.cars.length,entry.cars);
    assert.equal(createHash('sha256').update(JSON.stringify(generated)).digest('hex'),entry.sha256);
    const current=generateQueues(gridFor(level),{lanes:4,maxCapacity:28,seed:i+7});
    assert.equal(current.cars.length,[53,50,52][i]);assert.notDeepEqual(current.queues,generated.queues);
    for(const color of new Set(gridFor(level).flat())){
      assert.equal(current.cars.filter(c=>c.color===color).reduce((n,c)=>n+c.capacity,0),generated.cars.filter(c=>c.color===color).reduce((n,c)=>n+c.capacity,0));
    }
  }
});

test('all six real D.1 partial and lost saves retain old queues and finish under E row priority',()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/d1-campaign-snapshots.json',import.meta.url),'utf8'));
  const invariant=game=>{
    const {grid,remaining,collected,total,slots,queues}=game.state;
    assert.equal(countBeads(grid),remaining);assert.equal(remaining+collected,total);assert.equal(slots.length,5);
    const beads=new Map(),loads=new Map();
    for(const color of grid.flat())if(color!=null)beads.set(color,(beads.get(color)||0)+1);
    for(const car of [...queues.flat(),...slots.filter(Boolean)]){
      assert.ok(car.capacity>0&&car.capacity<=28);assert.ok(car.remaining>0&&car.remaining<=car.capacity);
      loads.set(car.color,(loads.get(car.color)||0)+car.remaining);
    }
    for(const color of new Set([...beads.keys(),...loads.keys()]))assert.equal(loads.get(color)||0,beads.get(color)||0,`conserve ${color}`);
  };
  for(const level of fixture.levels)for(const kind of ['partial','lost']){
    const saved=level[kind],original=JSON.stringify(saved);
    const game=new GameEngine({grid:[['R']],queues:[[car('R',1)]]});game.restore(saved);
    assert.deepEqual(game.state.queues,saved.state.queues,'loading keeps exact old D.1 cars');assert.deepEqual(game.solution,saved.solution);
    invariant(game);let rescues=0,actions=0;
    for(;actions<2000&&game.state.status!=='won';actions++){
      for(let n=0;n<2000;n++){
        const result=game.tick(64);invariant(game);
        if(!result.removed.length||game.state.status!=='playing')break;
        assert.ok(n<1999,'settle must terminate');
      }
      if(game.state.status==='won')break;
      if(game.state.status==='lost'){
        assert.equal(game.state.slots.filter(Boolean).length,5);
        const rescue=game.rescue(3);rescues++;invariant(game);
        assert.equal(rescue.departed.length,3);assert.equal(game.state.slots.filter(Boolean).length,2);
      }else{
        const hint=game.hint();assert.ok(Number.isInteger(hint?.lane),'a blocked legacy save still offers a legal next car');
        assert.equal(game.dispatch(hint.lane).ok,true);invariant(game);
      }
    }
    assert.ok(actions<2000);assert.equal(game.state.status,'won',`level ${level.index+1} ${kind} must finish`);
    assert.equal(game.state.remaining,0);assert.equal(game.state.collected,game.state.total);assert.ok(game.state.slots.every(c=>!c));assert.ok(game.state.queues.every(q=>!q.length));
    assert.equal(rescues,kind==='lost'?1:0,'only each already-lost save needs its initial three-car rescue');
    assert.equal(JSON.stringify(saved),original,'resuming must not mutate the preserved historical fixture');
  }
});
