import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
const guard=source.split('// BEGIN CLICK_ONLY_INPUT')[1]?.split('// END CLICK_ONLY_INPUT')[0];
assert.ok(guard,'actual click-only input region must exist');
const binding=source.split('\n').find(line=>line.startsWith("$('queue').addEventListener('click'"));
assert.ok(binding,'actual queue click binding must exist');
function harness(){
  let now=0,listener;
  const calls=[];
  const queue={addEventListener(type,fn){assert.equal(type,'click');listener=fn;}};
  const context=vm.createContext({performance:{now:()=>now},$:id=>{assert.equal(id,'queue');return queue;},dispatch:(...args)=>calls.push(args)});
  vm.runInContext(guard+'\n'+binding,context);
  return {context,calls,click(time=100,lane=1,detail=1,disabled=false){now=time;listener({detail,target:{closest:()=>({disabled,dataset:{lane:String(lane)}})}});}};
}
test('one short queue click dispatches exactly one car, with no target-slot argument',()=>{
  const h=harness();vm.runInContext('beginTap(12,20,1,0);finishTap(13,22,90)',h.context);h.click(100);
  assert.deepEqual(h.calls,[[1]]);
});
test('long press and swiping back to the start never dispatch a car',()=>{
  for(const gesture of ['beginTap(0,0,1,0);finishTap(0,0,500)','beginTap(0,0,1,0);moveTap(20,0);finishTap(0,0,100)']){
    const h=harness();vm.runInContext(gesture,h.context);h.click(510);assert.equal(h.calls.length,0);
  }
});
test('keyboard activation remains valid while a disabled lane never dispatches',()=>{
  const h=harness();h.click(100,2,0);h.click(200,3,0,true);assert.deepEqual(h.calls,[[2]]);
});
test('a gesture cannot activate a different queue lane',()=>{
  const h=harness();vm.runInContext('beginTap(0,0,0,0);finishTap(0,0,80)',h.context);h.click(90,1);assert.equal(h.calls.length,0);
});
test('the application contains no drag path or pointer capture',()=>{
  const audioUnlock="document.addEventListener('pointerdown',()=>{audio.unlock();haptic.unlock();},{capture:true,passive:true});";
  assert.equal(source.split(audioUnlock).length,2,'the only pointerdown hook unlocks audio');
  const gameplay=source.replace(audioUnlock,'');
  for(const token of ['startPointer','endPointer','pointerdown','pointermove','pointerup','pointercancel','setPointerCapture','drag-car','suppressClickUntil'])assert.equal(gameplay.includes(token),false,token);
  assert.equal(fs.readFileSync(new URL('./dist/style.css',import.meta.url),'utf8').includes('.drag-car'),false);
});


test('a tap captures the clicked car identity so an entry changing the lane head cannot substitute a different car',()=>{
  const h=harness();vm.runInContext("beginTap(12,20,1,0,'clicked-car');finishTap(13,22,90)",h.context);h.click(100);
  assert.deepEqual(h.calls,[[1,'clicked-car']],'the second argument identifies the clicked car and never a parking slot');
});
