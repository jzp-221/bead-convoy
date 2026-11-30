import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const game=readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
const source=game.split('// BEGIN QUEUE_RENDER')[1].split('// END QUEUE_RENDER')[0];
function fixture(){
  const writes=[],created=[],names={C:'薄荷',Y:'小黄',V:'紫薯',R:'莓莓'};
  const document={activeElement:null,createElement(tag){const node=new Node(tag);created.push(node);return node;}};
  class Node{
    constructor(tag){this.tag=tag;this.attributes=new Map();this.children=[];this.dataset={};this.markup='';this.text='';this.focusCalls=0;this.tree=null;}
    append(node){this.children.push(node);node.parentNode=this;}
    set innerHTML(value){this.markup=value;this.tree={markup:value};writes.push({node:this,kind:'html',value});}
    get innerHTML(){return this.markup;}
    set textContent(value){this.text=value;writes.push({node:this,kind:'text',value});}
    get textContent(){return this.text;}
    getAttribute(name){return this.attributes.get(name)??null;}
    setAttribute(name,value){this.attributes.set(name,value);writes.push({node:this,kind:'attribute',name,value});}
    getBoundingClientRect(){throw Error('queue rendering must not force layout');}
    focus(){this.focusCalls++;document.activeElement=this;}
  }
  const queue=new Node('div'),depth=new Node('span'),queueButtons=[];
  const queues=['C','Y','V','R'].map((color,lane)=>[0,1,2].map(i=>({id:`car-${lane}-${i}`,color,remaining:10+i})));
  const engine={state:{queues}};
  const context=vm.createContext({document,engine,queueButtons,names,$:id=>id==='queue'?queue:depth,
    textIfChanged:(node,value)=>{if(node.textContent!==value)node.textContent=value;},
    carHTML:car=>`<div class="car" data-car-id="${car.id}" data-color="${car.color}"><span class="car-count">${car.remaining}</span></div>`,
  });
  vm.runInContext(source+'\nglobalThis.render=renderQueue;',context);
  return{document,engine,queue,depth,queueButtons,writes,created,render:()=>context.render(),clear:()=>{writes.length=0;created.length=0;}};
}

test('queue initializes four ordered type-button targets with existing card markup, labels and equal depth',()=>{
  const f=fixture();f.render();assert.equal(f.created.length,4);assert.equal(f.queue.children.length,4);
  for(let lane=0;lane<4;lane++){
    const b=f.queueButtons[lane];assert.equal(f.queue.children[lane],b);assert.equal(b.type,'button');assert.equal(b.className,'front-car');assert.equal(b.dataset.lane,String(lane));
    assert.match(b.innerHTML,/^<div class="next-car" aria-hidden="true"><div class="car"/);
    assert.equal((b.innerHTML.match(/class="next-car"/g)||[]).length,1);assert.ok(!b.innerHTML.includes(`car-${lane}-2`),"third car is not rendered");
    assert.equal(b.getAttribute('aria-label'),`第${lane+1}车道，${['薄荷','小黄','紫薯','莓莓'][lane]}，10颗，点击出车；下一辆${['薄荷','小黄','紫薯','莓莓'][lane]}，11人`);
  }
  assert.equal(f.depth.textContent,'每列 ×2');
});

test('unchanged renders preserve button, SVG subtree and focused lane without writes or refocusing',()=>{
  const f=fixture();f.render();const buttons=[...f.queueButtons],trees=buttons.map(b=>b.tree);
  f.document.activeElement=buttons[2];buttons[1].disabled=true;f.clear();f.render();
  assert.equal(f.created.length,0);assert.equal(f.writes.length,0);assert.equal(f.document.activeElement,buttons[2]);
  buttons.forEach((b,i)=>{assert.equal(f.queueButtons[i],b);assert.equal(b.tree,trees[i]);assert.equal(b.focusCalls,0);});
  assert.equal(buttons[1].disabled,true,'status-controlled disabled state is retained');
});

test('dispatch updates only the changed front car while keeping all buttons and current focus',()=>{
  const f=fixture();f.render();const buttons=[...f.queueButtons],trees=buttons.map(b=>b.tree);f.document.activeElement=buttons[0];
  f.engine.state.queues[0].shift();f.clear();f.render();
  assert.equal(f.created.length,0);assert.deepEqual(f.writes.filter(w=>w.kind==='html').map(w=>w.node),[buttons[0]]);
  buttons.forEach((b,i)=>{assert.equal(f.queueButtons[i],b);if(i)assert.equal(b.tree,trees[i]);});
  assert.equal(f.document.activeElement,buttons[0]);assert.equal(buttons[0].focusCalls,0);
  assert.match(buttons[0].innerHTML,/data-car-id="car-0-1"/);assert.equal(buttons[0].getAttribute('aria-label'),'第1车道，薄荷，11颗，点击出车；下一辆薄荷，12人');
  assert.equal(f.depth.textContent,'后排共 7 辆');
});

test('an exhausted lane keeps its target but replaces the card with the empty label once',()=>{
  const f=fixture();f.render();const button=f.queueButtons[1];f.engine.state.queues[1]=[];f.clear();f.render();
  assert.equal(f.queueButtons[1],button);assert.equal(button.innerHTML,'<span class="empty-lane">收工</span>');
  assert.equal(button.getAttribute('aria-label'),'第2车道，已空');assert.equal(f.depth.textContent,'后排共 6 辆');
  assert.deepEqual(f.writes.filter(w=>w.kind==='html').map(w=>w.node),[button]);
  f.clear();f.render();assert.equal(f.writes.length,0);
});

test('level reset refreshes reused car IDs when their color or count changes',()=>{
  const f=fixture();f.render();const button=f.queueButtons[0],id=f.engine.state.queues[0][0].id;
  f.engine.state.queues[0]=[{id,color:'V',remaining:10}];f.clear();f.render();
  assert.equal(f.queueButtons[0],button);assert.match(button.innerHTML,/data-color="V"/);assert.equal(button.getAttribute('aria-label'),'第1车道，紫薯，10颗，点击出车；后面已空');
  assert.equal(f.writes.filter(w=>w.kind==='html').length,1);
  f.engine.state.queues[0][0]={id,color:'V',remaining:28};f.clear();f.render();
  assert.match(button.innerHTML,/>28<\/span>/);assert.equal(button.getAttribute('aria-label'),'第1车道，紫薯，28颗，点击出车；后面已空');
  assert.equal(f.writes.filter(w=>w.kind==='html').length,1);assert.equal(f.created.length,0);
});

test('next-car color changes invalidate only that lane while changes to the third car stay invisible',()=>{
 const f=fixture();f.render();f.clear();f.engine.state.queues[0][2].color='V';f.render();assert.equal(f.writes.length,0);
 f.engine.state.queues[0][1].color='V';f.render();assert.equal(f.writes.filter(w=>w.kind==='html').length,1);assert.match(f.queueButtons[0].getAttribute('aria-label'),/下一辆紫薯/);
});
