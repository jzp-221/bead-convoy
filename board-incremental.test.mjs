import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {LEVELS,PALETTE} from './dist/levels.js';
import {walkable,countBeads} from './dist/engine.js';
const game=readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
const source=game.slice(game.indexOf('// BEGIN INCREMENTAL BOARD'),game.indexOf('// END INCREMENTAL BOARD'));
class ContextStub{
  constructor(){this.calls=[];this.images=[];this.globalAlpha=1;this.shadowBlur=0;this.states=[];}
  drawImage(...args){this.calls.push(['drawImage',...args]);this.images.push({args,alpha:this.globalAlpha});}
  clearRect(...args){this.calls.push(['clearRect',...args]);}setTransform(...args){this.calls.push(['setTransform',...args]);}
  save(){this.states.push(Object.fromEntries(['globalAlpha','strokeStyle','fillStyle','lineWidth','shadowColor','shadowBlur','lineCap','lineJoin','imageSmoothingEnabled'].map(key=>[key,this[key]])));}
  restore(){Object.assign(this,this.states.pop()||{});}translate(...args){this.calls.push(['translate',...args]);}scale(){}beginPath(){}moveTo(){}lineTo(){}arcTo(){}closePath(){}fill(){}fillRect(...args){this.calls.push(['fillRect',...args]);}ellipse(){}arc(){}stroke(){this.calls.push(['stroke',this.lineWidth,this.shadowBlur]);}
}
class CanvasStub{constructor(){this.width=0;this.height=0;this.ctx=new ContextStub();}getContext(){return this.ctx;}}
const gridFor=(levels,index=0)=>levels[index].rows.map(row=>[...row].map(c=>c==='.'?null:c));
const clone=grid=>grid.map(row=>[...row]);
// Geometry fixtures isolate the renderer from any particular released picture.
const fullLevels=(columns,rows)=>Array.from({length:3},(_,index)=>({name:'Renderer fixture '+index,width:columns,height:rows,rows:Array.from({length:rows},(_,y)=>Array.from({length:columns},(_,x)=>Object.keys(PALETTE)[(x+y+index)%Object.keys(PALETTE).length]).join(''))}));
function fixture(index=0,levels=LEVELS){
  const visible=new CanvasStub(),created=[],writes=[],initial=gridFor(levels,index);
  const document={createElement(tag){assert.equal(tag,'canvas','only offscreen canvases may be allocated');const c=new CanvasStub();created.push(c);return c;}};
  const board={ownerDocument:document,querySelector:selector=>{assert.equal(selector,'canvas');return visible;},setAttribute:(name,value)=>writes.push([name,value]),getBoundingClientRect(){throw Error('renderer must not read layout');}};
  const engine={state:{grid:initial,remaining:countBeads(initial)},get frontier(){return walkable(this.state.grid);}};
  const context=vm.createContext({board,document,engine,LEVELS:levels,PALETTE,walkable});
  vm.runInContext(source+'\nglobalThis.api={buildBoard,resizeBoard,getBoardLevel,setBoardLevel,syncBoard,updateBoardLabel,frontierRows,frontierMask,prevGrid,getAtlas:()=>spriteAtlas,getCache:()=>boardCache,dimensions:()=>({rows:boardRows,columns:boardColumns,baseW,baseH})};',context);
  const api=context.api;api.setBoardLevel(index);
  return{api,engine,visible,cache:api.getCache(),atlas:api.getAtlas(),created,writes,rows:initial.length,columns:initial[0].length,total:countBeads(initial),reset(){visible.ctx.calls=[];visible.ctx.images=[];api.getCache().ctx.calls=[];api.getCache().ctx.images=[];created.length=0;writes.length=0;}};
}
const draws=ctx=>ctx.calls.filter(call=>call[0]==='drawImage'),clears=ctx=>ctx.calls.filter(call=>call[0]==='clearRect');
for(const[columns,rows]of[[32,38],[40,48]]){
  const levels=fullLevels(columns,rows),label=columns+'×'+rows;
  test(label+' caches the complete picture and five sprite rows without recreating surfaces',()=>{
    const f=fixture(0,levels);assert.deepEqual({...f.api.dimensions()},{rows,columns,baseW:columns*10,baseH:rows*10});assert.equal(f.created.length,2);assert.equal(draws(f.cache.ctx).length,columns*rows);assert.equal(draws(f.visible.ctx).length,1);
    assert.equal(f.visible.width,columns*10);assert.equal(f.visible.height,rows*10);assert.equal(f.atlas.width,11*2*10);assert.equal(f.atlas.height,50);assert.ok([...f.api.frontierRows].every(y=>y===rows-1));
    assert.equal(f.atlas.ctx.calls.filter(c=>c[0]==='translate').length,110);assert.ok(f.api.frontierMask[rows-1].every(n=>n===1));assert.ok(f.api.frontierMask[rows-2].every(n=>n===0));
    const bottom=f.cache.ctx.images.filter(c=>c.args[6]===(rows-1)*10),above=f.cache.ctx.images.filter(c=>c.args[6]===(rows-2)*10);
    assert.equal(bottom.length,columns);assert.equal(above.length,columns);assert.ok([...bottom,...above].every(c=>c.alpha===1));assert.ok(bottom.every(c=>c.args[2]===10));assert.ok(above.every(c=>c.args[2]===0));
    assert.equal(f.atlas.ctx.calls.filter(c=>c[0]==='stroke'&&c[1]===.65).length,22);assert.ok(f.atlas.ctx.calls.filter(c=>c[0]==='stroke').every(c=>c[2]===0));assert.equal(f.visible.ctx.imageSmoothingEnabled,false);assert.equal(f.cache.ctx.imageSmoothingEnabled,false);
    for(const row of[0,10,20,30,40])assert.equal(f.atlas.ctx.calls.filter(c=>c[0]==='translate'&&c[2]===row).length,22);
    assert.equal(f.cache.ctx.calls.filter(c=>c[0]==='stroke').length,0);f.reset();f.api.buildBoard();assert.equal(f.created.length+f.visible.ctx.calls.length+f.cache.ctx.calls.length,0);
  });
  test(label+' repaints only the three columns whose connected-hole highlights change',()=>{
    const f=fixture(0,levels),next=clone(f.engine.state.grid);next[rows-1][7]=null;next[rows-2][7]=null;f.engine.state={grid:next,remaining:columns*rows-2};f.reset();f.api.syncBoard(next,[{x:7,y:rows-1},{x:7,y:rows-2}]);
    assert.equal(f.created.length,0);assert.equal(f.api.frontierRows[7],rows-3);assert.deepEqual(clears(f.cache.ctx).map(c=>c.slice(1)),[[60,0,10,rows*10],[70,0,10,rows*10],[80,0,10,rows*10]]);assert.equal(draws(f.cache.ctx).length,3*rows-2);
    assert.equal(f.api.frontierMask[rows-2][6],1);assert.equal(f.api.frontierMask[rows-2][8],1);assert.equal(f.api.frontierMask[rows-3][7],1);assert.equal(f.api.frontierMask[rows-3][6],0);assert.equal(f.api.frontierMask[rows-2][7],0);
    assert.ok(draws(f.cache.ctx).every(c=>[60,70,80].includes(c[6])));assert.equal(draws(f.visible.ctx).length,3);assert.equal(f.writes.length,0);f.reset();f.api.syncBoard(next,[]);assert.equal(f.cache.ctx.calls.length+f.visible.ctx.calls.length+f.writes.length,0);f.api.updateBoardLabel();assert.ok(f.writes[0][1].includes((columns*rows-2)+'人'));
  });
  test(label+' undo restores the original cells and highlights on the same canvases',()=>{
    const f=fixture(0,levels),original=clone(f.engine.state.grid),next=clone(original);next[rows-1][4]=null;next[rows-2][4]=null;f.api.syncBoard(next,[{x:4,y:rows-1},{x:4,y:rows-2}]);f.reset();f.api.syncBoard(original);
    assert.equal(f.api.frontierRows[4],rows-1);assert.equal(draws(f.cache.ctx).length,3*rows);assert.equal(f.created.length,0);assert.deepEqual(clears(f.cache.ctx).map(c=>c.slice(1)),[[30,0,10,rows*10],[40,0,10,rows*10],[50,0,10,rows*10]]);assert.equal(f.api.getCache(),f.cache);assert.equal(f.api.getAtlas(),f.atlas);assert.equal(f.api.frontierMask[rows-2][3],0);assert.equal(f.api.frontierMask[rows-2][5],0);
  });
  test(label+' rescue handles an empty column and a sealed hole without repainting unchanged cells',()=>{
    const f=fixture(0,levels),next=clone(f.engine.state.grid);for(let y=0;y<rows;y++)next[y][5]=null;next[10][18]=null;f.reset();f.api.syncBoard(next);
    assert.equal(f.api.frontierRows[5],-1);assert.equal(f.api.frontierRows[18],rows-1);assert.equal(f.created.length,0);assert.deepEqual(clears(f.cache.ctx).map(c=>c[1]),[40,50,60,180]);assert.equal(draws(f.cache.ctx).length,3*rows-1);assert.equal(f.api.frontierMask[0][4],1);assert.equal(f.api.frontierMask[0][6],1);assert.equal(f.api.frontierMask[10][17],0);
    f.reset();f.api.syncBoard(next);assert.equal(f.cache.ctx.calls.length+f.visible.ctx.calls.length+f.writes.length,0);
  });
  test(label+' caps DPR and applies logical dimensions to both raster scaling and the last column',()=>{
    const f=fixture(0,levels);f.reset();assert.equal(f.api.resizeBoard(295,350.3125,3),true);assert.equal(f.visible.width,590);assert.equal(f.visible.height,701);assert.equal(f.created.length,0);assert.equal(draws(f.cache.ctx).length,columns*rows);
    assert.deepEqual(f.cache.ctx.calls.find(c=>c[0]==='setTransform'),['setTransform',590/(columns*10),0,0,701/(rows*10),0,0]);assert.equal(f.atlas.width,11*2*Math.max(10,Math.ceil(590/columns)));
    f.reset();assert.equal(f.api.resizeBoard(295,350.3125,2),false);assert.equal(f.cache.ctx.calls.length+f.visible.ctx.calls.length,0);const next=clone(f.engine.state.grid);next[rows-1][columns-1]=null;f.api.syncBoard(next,[{x:columns-1,y:rows-1}]);
    assert.equal(draws(f.visible.ctx).length,1);const strip=clears(f.visible.ctx)[0];assert.equal(strip[1],Math.floor((columns-1)*590/columns));assert.equal(strip[1]+strip[3],590,'the rightmost cell stays within the backing surface');assert.equal(clears(f.cache.ctx)[0][4],rows*10);
  });
  test(label+' opens a middle-row side cavity without rebuilding either canvas',()=>{
    const f=fixture(0,levels),closed=clone(f.engine.state.grid);closed[20][12]=null;f.api.syncBoard(closed);assert.equal(f.api.frontierMask[20][13],0);const open=clone(closed);for(let y=20;y<rows;y++)open[y][10]=null;open[20][11]=null;
    f.reset();f.api.syncBoard(open,[...Array.from({length:rows-20},(_,i)=>({x:10,y:20+i})),{x:11,y:20}]);assert.equal(f.api.frontierMask[20][13],1);assert.equal(f.api.frontierMask[19][12],1);assert.equal(f.api.frontierMask[21][12],1);assert.ok(clears(f.cache.ctx).some(c=>c[1]===130));assert.ok(clears(f.cache.ctx).length<columns);assert.equal(f.created.length,0);assert.equal(f.api.getAtlas(),f.atlas);assert.equal(f.api.getCache(),f.cache);
  });
}

test('all actual released levels round-trip their exact colors and dimensions without changing level data',()=>{
  const f=fixture(),before=JSON.stringify(LEVELS),colors=Object.keys(PALETTE);
  for(const index of[1,2,1,0,2,0]){
    const full=gridFor(LEVELS,index);f.engine.state={grid:full,remaining:countBeads(full)};f.reset();f.api.setBoardLevel(index);assert.equal(f.api.getBoardLevel(),index);assert.equal(f.created.length,0);assert.equal(draws(f.cache.ctx).length,countBeads(full));
    for(const call of draws(f.cache.ctx)){const x=call[6]/10,y=call[7]/10;assert.equal(call[2],colors.indexOf(full[y][x])*20);assert.ok(x<full[0].length&&y<full.length);}
  }assert.equal(JSON.stringify(LEVELS),before);
});
test('a saved non-first released level rejects invalid columns and colors outside its original art',()=>{
  const f=fixture(2),colors=Object.keys(PALETTE);assert.equal(f.api.getBoardLevel(),2);for(const c of draws(f.cache.ctx))assert.equal(c[2],colors.indexOf(f.engine.state.grid[c[7]/10][c[6]/10])*20);
  assert.throws(()=>f.api.setBoardLevel(LEVELS.length),/invalid board level/);assert.throws(()=>f.api.syncBoard(f.engine.state.grid,[{x:f.columns,y:0}]),/invalid column/);const bad=clone(f.engine.state.grid);bad[0][0]=bad[0][0]==='Y'?'C':'Y';assert.throws(()=>f.api.syncBoard(bad),/differs from the original/);
});
