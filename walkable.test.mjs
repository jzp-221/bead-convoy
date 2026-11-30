import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GameEngine, walkable, bottomFrontier, generateLegacyQueues } from './dist/engine.js';
import { LEVELS, CLASSIC_LEVELS } from './dist/levels.js';

const car = (color, capacity = 1) => ({ color, capacity });
const has = (frontier, x, y) => frontier.some(bead => bead.x === x && bead.y === y);
const coords = frontier => frontier.map(({x,y}) => `${x}:${y}`).sort();

// Independent per-bead search, intentionally not the engine's reverse flood.
function canExit(grid, x, y) {
  const height=grid.length,width=grid[0].length,queue=[[x,y]],seen=new Set([`${x}:${y}`]);
  for(let head=0;head<queue.length;head++){
    const [cx,cy]=queue[head];
    if(cy===height-1)return true;
    for(const [nx,ny] of [[cx+1,cy],[cx-1,cy],[cx,cy-1],[cx,cy+1]]){
      const key=`${nx}:${ny}`;
      if(nx<0||nx>=width||ny<0||ny>=height||grid[ny][nx]!=null||seen.has(key))continue;
      seen.add(key);queue.push([nx,ny]);
    }
  }
  return false;
}

function checkPath(grid, bead) {
  assert.ok(Array.isArray(bead.path) && bead.path.length>=2);
  assert.deepEqual(bead.path[0],{x:bead.x,y:bead.y});
  const seen=new Set();
  bead.path.forEach((point,index)=>{
    const key=`${point.x}:${point.y}`;
    assert.ok(!seen.has(key),'route must not loop');seen.add(key);
    assert.ok(point.x>=0&&point.x<grid[0].length);
    if(index){const prev=bead.path[index-1];assert.equal(Math.abs(prev.x-point.x)+Math.abs(prev.y-point.y),1,'route steps are four-neighbor adjacent');}
    if(index===bead.path.length-1)assert.equal(point.y,grid.length,'route exits only below the board');
    else {
      assert.ok(point.y>=0&&point.y<grid.length);
      if(index)assert.equal(grid[point.y][point.x],null,'walkers may only pass through already-empty cells');
    }
  });
}

test('bottom-row beads exit directly even when the board has no empty cells',()=>{
  const grid=[['r','g'],['b','y']];
  assert.deepEqual(walkable(grid),[{x:0,y:1,color:'b'},{x:1,y:1,color:'y'}]);
  const engine=new GameEngine({grid,queues:[[car('b')]]});engine.dispatch(0);
  const [bead]=engine.tick(1).removed;
  assert.deepEqual(bead.path,[{x:0,y:1},{x:0,y:2}]);
});

test('a middle bead can leave through a side corridor while its column remains occupied below',()=>{
  const grid=[['K','K','K','K','K'],['K','r',null,null,'K'],['K','b','K',null,'K'],['K','b','K',null,'K'],['K','b','K',null,'K']];
  assert.ok(has(walkable(grid),1,1));
  assert.ok(!has(bottomFrontier(grid),1,1),'new rule reaches more than the old column frontier');
  const game=new GameEngine({grid,queues:[[car('r')]]});game.dispatch(0);
  const removed=game.tick(1).removed;
  assert.equal(removed.length,1);checkPath(grid,removed[0]);
  assert.equal(game.state.grid[4][1],'b','lower same-column beads were not cleared to make the route');
});

test('sealed interior holes and top/side-only openings do not count as exits',()=>{
  const closed=[['K','K','K','K','K'],['K','r',null,'K','K'],['K','K','K','K','K'],['K','K','K','K','K']];
  assert.ok(!has(walkable(closed),1,1));
  const topOnly=[[null,null,'r'],['r','r','r'],['b','b','b']];
  assert.ok(!has(walkable(topOnly),2,0));
  const sideOnly=[['r',null],['K','K'],['K','K']];
  assert.ok(!has(walkable(sideOnly),0,0));
});

test('diagonally touching holes are disconnected; only four-neighbor routes unlock beads',()=>{
  const grid=[['r',null,'r'],['r','r',null],['r',null,'r']];
  assert.ok(!has(walkable(grid),0,0));
  assert.ok(!has(walkable(grid),2,0));
  assert.ok(has(walkable(grid),1,1),'a bead directly above the bottom opening is reachable');
});

test('opening one gate incrementally joins an enclosed component without unlocking a separate sealed hole',()=>{
  const grid=[['K','r',null,'K','K','K','K'],['K','K',null,'K','b',null,'K'],['K','K','g','K','K','K','K'],['K','K',null,null,null,null,null]];
  const game=new GameEngine({grid,queues:[[car('g')],[car('r')]]});
  const index=game._walkable,connected=index.connected;
  assert.ok(!has(game.frontier,1,0));assert.ok(!has(game.frontier,4,1));
  game.dispatch(0);game.tick(1);
  assert.equal(game._walkable,index,'ordinary collection retains the connectivity cache');
  assert.equal(game._walkable.connected,connected);
  assert.ok(has(game.frontier,1,0));assert.ok(!has(game.frontier,4,1));
  game.dispatch(1);const before=structuredClone(game.state.grid),[bead]=game.tick(1).removed;checkPath(before,bead);
});

test('public walkable is pure and recomputes correctly for caller-owned mutable grids',()=>{
  const grid=[['r'],['b']],before=structuredClone(grid);
  assert.deepEqual(walkable(grid),[{x:0,y:1,color:'b'}]);assert.deepEqual(grid,before);
  grid[1][0]=null;
  assert.deepEqual(walkable(grid),[{x:0,y:0,color:'r'}]);
});

test('incremental engine reachability matches independent searches after collection, rescue, restore and restart',()=>{
  for(let seed=1;seed<=8;seed++){
    const grid=Array.from({length:7},(_,y)=>Array.from({length:8},(_,x)=>(x*7+y*11+seed)%7===0?null:['r','b','g'][(x*3+y*2+seed)%3]));
    const engine=new GameEngine({grid,seed,maxCapacity:5}),initial=engine.snapshot();
    const verify=()=>{
      const expected=[];
      engine.state.grid.forEach((row,y)=>row.forEach((color,x)=>{if(color!=null&&canExit(engine.state.grid,x,y))expected.push({x,y});}));
      assert.deepEqual(coords(engine.frontier),coords(expected));
      assert.deepEqual(coords(engine.frontier),coords(walkable(engine.state.grid)));
    };
    verify();
    for(const lane of engine.solution){
      assert.equal(engine.dispatch(lane).ok,true);
      while(engine.state.slots.some(Boolean)){
        const before=structuredClone(engine.state.grid),result=engine.tick(1);
        assert.equal(result.removed.length,1);checkPath(before,result.removed[0]);verify();
      }
    }
    engine.restore(initial);verify();engine.dispatch(0);engine.rescue(1);verify();engine.restart();verify();
    assert.deepEqual(engine.snapshot(),initial);
  }
});

test('tick paths are detached snapshots and returned frontiers cannot corrupt cached reachability',()=>{
  const game=new GameEngine({grid:[['r'],[null],[null]],queues:[[car('r')]]});
  const front=game.frontier;front[0].x=99;front.length=0;
  game.dispatch(0);const [bead]=game.tick(1).removed;
  checkPath([['r'],[null],[null]],bead);
  bead.path[0].x=99;
  game.restart();assert.deepEqual(game.frontier,[{x:0,y:0,color:'r'}]);
});

test('C.4 legacy queue metadata remains byte-identical for all three shipped postcards',()=>{
  const hashes=['3e23e21fe7fc5504c9854ed01161d938d7dfb7ed84269855af3caecefd5818ab','98a6a5aba53f1c0fa9e24008b13c493dddb55787100b473f8d7b45847f014c4e','22b47a32c25fe269ed35703e9134e6a5216bc600035afcd7de16547b1d321918'];
  for(const [index,level]of CLASSIC_LEVELS.entries()){
    const grid=level.rows.map(row=>[...row].map(color=>color==='.'?null:color));
    const generated=generateLegacyQueues(grid,{lanes:4,maxCapacity:28,seed:index+7});
    assert.equal(generated.cars.length,[104,115,111][index]);
    assert.equal(createHash('sha256').update(JSON.stringify(generated)).digest('hex'),hashes[index]);
    assert.notDeepEqual(new GameEngine({grid,seed:index+7}).state.queues,generated.queues,'new D games use walkable generation');
  }
});

test('restoring an old column-rule loss recomputes D reachability without removing cars or beads',()=>{
  const colors=['r','g','b','y','p'];
  const grid=[['r',null,'g','b','y','p'],['K',null,'K','K','K','K'],['K',null,'K','K','K','K']];
  const game=new GameEngine({grid,queues:colors.map(color=>[car(color)])});
  for(let lane=0;lane<5;lane++)game.dispatch(lane);
  const old=game.snapshot();old.state.status='lost';
  assert.ok(!bottomFrontier(grid).some(bead=>colors.includes(bead.color)));
  const returned=game.restore(old),expected=structuredClone(old);expected.state.status='playing';
  assert.equal(returned.status,'playing');assert.deepEqual(game.snapshot(),expected);
  assert.equal(game.state.slots.filter(Boolean).length,5,'restore never recalls a vehicle');
  assert.equal(game.state.rescued,0);assert.equal(game.state.collected,0);
  const result=game.tick(1);assert.equal(result.removed[0].color,'r');checkPath(grid,result.removed[0]);
});
