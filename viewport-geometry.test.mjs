import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
function fn(name){
  const match=new RegExp('(?:async\\s+)?function\\s+'+name+'\\s*\\(').exec(source);assert.ok(match,name);
  for(let end=source.indexOf('}',match.index);end>=0;end=source.indexOf('}',end+1)){
    const text=source.slice(match.index,end+1);try{new vm.Script('('+text+')');return text;}catch{}
  }throw Error('Function missing: '+name);
}
const layerSource=source.split('// BEGIN PARTICLE_LAYER')[1].split('// END PARTICLE_LAYER')[0];
const ParticleLayer=vm.runInNewContext(layerSource+'\nParticleLayer');
const makeView=width=>width===390?{width:390,height:844,board:{left:47,top:120,width:295,height:350.3125,bottom:470.3125},garage:{top:565},bay:{left:25,top:580,width:58,height:70}}:{width:320,height:568,board:{left:49,top:80,width:222,height:263.625,bottom:343.625},garage:{top:405},bay:{left:25,top:420,width:48,height:54}};
function fixture({rows=38,columns=32,column=5}={}){
  const row=rows-1;let view=makeView(390);const arrivals=[],layer=new ParticleLayer(null,{onArrival:p=>arrivals.push(p.id)}),geometry={};
  const context=vm.createContext({
    geometry,boardRows:rows,boardColumns:columns,fx:layer,desk:{getBoundingClientRect:()=>({left:0,top:0,width:view.width,height:view.height})},board:{getBoundingClientRect:()=>view.board},
    slotViews:[{bay:{getBoundingClientRect:()=>view.bay}}],document:{querySelector:selector=>{assert.equal(selector,'.garage');return{getBoundingClientRect:()=>view.garage};}},
    resizeBoard(){},devicePixelRatio:2,innerWidth:390,spriteAtlas:{},spriteCell:20,spriteIndices:new Map(),geometryDirty:true,
  });
  vm.runInContext(fn('passengerRoute')+'\n'+fn('cacheGeometry'),context);context.cacheGeometry();
  const from=geometry.beads[row][column],to=geometry.slots[0],data={row,column,slot:0,carId:'in-flight',paletteColor:'C',fromX:from.x,fromY:from.y,toX:to.x,toY:to.y,t:200,duration:1000,
    path:[{x:column,y:row},{x:column,y:rows}],size:Math.max(12,geometry.cell*1.65),cellSize:geometry.cell,boardBottom:geometry.boardRect.y+geometry.boardRect.height};
  data.route=context.passengerRoute(data);layer.add(data);const person=layer.particles[0];layer.frame(500);
  return{layer,person,geometry,arrivals,resize(width,viewportWidth=width){view=makeView(width);context.innerWidth=viewportWidth;context.geometryDirty=true;context.cacheGeometry();}};
}

test('390 to 320 resize updates the in-flight route and crowd scale using the new board without restarting the passenger',()=>{
  const f=fixture(),before={t:f.person.t,total:f.person.totalDuration,pending:f.layer.count};f.resize(320);
  assert.equal(f.person.cellSize,222/32);assert.equal(f.person.boardBottom,343.625);assert.equal(f.person.size,12);
  assert.equal(f.person.t,before.t);assert.equal(f.person.totalDuration,before.total);assert.equal(f.layer.count,before.pending);assert.equal(f.arrivals.length,0);
  assert.deepEqual({...f.person.route[0]},{...f.geometry.beads[37][5]});assert.equal(f.person.toX,f.geometry.slots[0].x);assert.equal(f.person.toY,f.geometry.slots[0].y);
  f.layer.frame(1199);assert.equal(f.arrivals.length,0);f.layer.frame(1200);assert.equal(f.arrivals.length,1);
});

test('320 to 390 resize restores the correct emergence threshold and body size without duplicate arrivals',()=>{
  const f=fixture();f.resize(320);f.resize(390);
  assert.equal(f.person.cellSize,295/32);assert.equal(f.person.boardBottom,470.3125);assert.equal(f.person.size,Math.max(12,295/32*1.65));
  assert.equal(f.person.t,200);assert.equal(f.person.totalDuration,1000);assert.equal(f.layer.count,1);
  f.layer.frame(1200);f.layer.frame(1600);assert.deepEqual(f.arrivals,[f.person.id]);
});


test('a 390px short viewport using a 320px desk keeps passenger doors and slots anchored to the rendered compact cars',()=>{
  const f=fixture();f.resize(320,390);
  // Safari browser chrome can leave a wide viewport too short for the full
  // desk. These are the real 35×46 compact-car anchors inside the 48px bay,
  // independent of the viewport breakpoint that selected this desk layout.
  assert.ok(Math.abs(f.geometry.doors[0].x-33.6)<1e-8,'left door follows the compact 35px car body');
  assert.ok(Math.abs(f.geometry.doors[0].y-441.85)<1e-8,'door height follows the compact 46px body');
  assert.ok(Math.abs(f.geometry.slots[0].x-45.5)<1e-8,'boarding ends inside the compact body');
  assert.ok(Math.abs(f.geometry.slots[0].y-441.85)<1e-8,'boarding and door share the rendered car height');
  assert.equal(f.person.toX,f.geometry.slots[0].x);assert.equal(f.person.toY,f.geometry.slots[0].y);
  assert.equal(f.person.t,200);assert.equal(f.person.totalDuration,1000);assert.equal(f.layer.count,1);
  f.layer.frame(1200);assert.deepEqual(f.arrivals,[f.person.id]);
});

test('short-height fitting reuses only the existing compact media lists and includes actual safe-area padding',()=>{
  const media=text=>{let value=text;return{writes:[],get mediaText(){return value;},set mediaText(next){this.writes.push(next);value=next;}};};
  const compact=media('(max-width: 389px)'),compactTight=media('(max-width:389px)'),reduced=media('(prefers-reduced-motion: reduce)'),unrelated=media('(max-width: 700px)');
  let reads=0,crossOriginReads=0,padding={paddingTop:'47px',paddingBottom:'34px'};
  const blockedSheet={get cssRules(){crossOriginReads++;throw new Error('SecurityError: cross-origin stylesheet');}};
  const localSheet={get cssRules(){reads++;return[compact,compactTight,reduced,unrelated].map(media=>({media}));}};
  const context=vm.createContext({document:{styleSheets:[blockedSheet,localSheet]},desk:{},getComputedStyle:()=>padding,compactMediaLists:null,compactHeightThreshold:0});
  vm.runInContext(fn('fitDeskToViewport'),context);
  assert.deepEqual({...context.fitDeskToViewport()},{threshold:924,rules:2});
  const cached=context.compactMediaLists;assert.strictEqual(cached[0],compact);assert.strictEqual(cached[1],compactTight);
  assert.deepEqual(compact.writes,['(max-width: 389px), (max-height: 924px)']);assert.deepEqual(compactTight.writes,compact.writes);
  assert.equal(reduced.mediaText,'(prefers-reduced-motion: reduce)');assert.equal(unrelated.mediaText,'(max-width: 700px)');
  assert.equal(reduced.writes.length,0);assert.equal(unrelated.writes.length,0);
  assert.deepEqual({...context.fitDeskToViewport()},{threshold:924,rules:2});
  assert.strictEqual(context.compactMediaLists,cached,'repeat resize keeps the original media-list objects');
  assert.equal(reads,1);assert.equal(crossOriginReads,1,'an unreadable stylesheet is skipped and not retried on every resize');
  assert.equal(compact.writes.length,1,'same safe-area threshold does not rewrite the CSSOM');
  padding={paddingTop:'0px',paddingBottom:'0px'};
  assert.deepEqual({...context.fitDeskToViewport()},{threshold:843,rules:2});
  assert.equal(compact.mediaText,'(max-width: 389px), (max-height: 843px)');assert.equal(compactTight.mediaText,compact.mediaText);
  assert.equal(reads,1);assert.equal(compact.writes.length,2);assert.equal(reduced.writes.length,0);assert.equal(unrelated.writes.length,0);
});

test('short-height fitting safely returns when CSSOM or computed styles are unavailable',()=>{
  for(const globals of[{document:{},getComputedStyle:()=>{throw Error('must return before style lookup');}},{document:{styleSheets:[]}}]){
    const context=vm.createContext({...globals,desk:{},compactMediaLists:null,compactHeightThreshold:0});
    vm.runInContext(fn('fitDeskToViewport'),context);assert.equal(context.fitDeskToViewport(),undefined);assert.equal(context.compactMediaLists,null);assert.equal(context.compactHeightThreshold,0);
  }
});


test('40×48 geometry includes the final cell and maps its bottom exit through both actual viewport layouts',()=>{
  const f=fixture({rows:48,columns:40,column:39}),near=(actual,expected,message)=>assert.ok(Math.abs(actual-expected)<1e-8,message);
  assert.equal(f.geometry.beads.length,48);assert.ok(f.geometry.beads.every(row=>row.length===40));
  near(f.geometry.beads[0][0].x,47+295/80,'first x uses forty columns');near(f.geometry.beads[0][0].y,120+350.3125/96,'first y uses forty-eight rows');
  near(f.person.fromX,47+39.5*295/40,'rightmost source remains within the board');near(f.person.fromY,120+47.5*350.3125/48,'last row remains within the board');
  near(f.person.route[1].y,470.3125+350.3125/96,'the engine row-48 exit is half a row below the visible bottom');
  near(f.person.cellSize,Math.min(295/40,350.3125/48),'square person scale fits both actual cell axes');
  const before={t:f.person.t,total:f.person.totalDuration};f.resize(320);
  assert.equal(f.geometry.beads.length,48);assert.equal(f.geometry.beads[47].length,40);near(f.person.fromX,49+39.5*222/40);near(f.person.fromY,80+47.5*263.625/48);
  near(f.person.route[1].y,343.625+263.625/96);near(f.person.cellSize,263.625/48);assert.equal(f.person.size,12);assert.equal(f.person.boardBottom,343.625);
  near(f.person.route[0].x,f.geometry.beads[47][39].x);near(f.person.route[0].y,f.geometry.beads[47][39].y);assert.equal(f.person.t,before.t);assert.equal(f.person.totalDuration,before.total);assert.equal(f.layer.count,1);
  f.layer.frame(1199);assert.equal(f.arrivals.length,0);f.layer.frame(1200);f.layer.frame(1201);assert.deepEqual(f.arrivals,[f.person.id]);
});
