import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const shipped=readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
const begin=shipped.indexOf('// BEGIN HAPTIC_CUE'),end=shipped.indexOf('// END HAPTIC_CUE',begin);
assert.ok(begin>=0&&end>begin,'The shipped HapticCue implementation is required');
const source=shipped.slice(begin+'// BEGIN HAPTIC_CUE'.length,end);
const HapticCue=vm.runInThisContext(`(()=>{${source}\nreturn HapticCue;})()`);

function mockContext({rejectResume=false,deferredResume=false,failStart=false,failGraph=false}={}){
  class Node{
    constructor(){this.connections=[];this.disconnects=0;}
    connect(n){this.connections.push(n);return n;}
    disconnect(){this.connections=[];this.disconnects++;}
  }
  return class Context{
    static instances=[];
    constructor(){this.state='suspended';this.sampleRate=22050;this.currentTime=0;this.destination=new Node();this.gains=[];this.buffers=[];this.sources=[];this.resumes=0;this.suspends=0;Context.instances.push(this);}
    createGain(){if(failGraph)throw Error('gain unavailable');const n=new Node();n.gain={value:1};this.gains.push(n);return n;}
    createBuffer(channels,length,rate){const data=new Float32Array(length);const b={length,duration:length/rate,sampleRate:rate,getChannelData:()=>data};this.buffers.push(b);return b;}
    createBufferSource(){const n=new Node();n.starts=0;n.stops=0;n.start=()=>{n.starts++;if(failStart)throw Error('start rejected');};n.stop=()=>{n.stops++;n.onended?.();};n.end=()=>n.onended?.();this.sources.push(n);return n;}
    resume(){this.resumes++;if(rejectResume)return Promise.reject(Error('autoplay blocked'));if(deferredResume)return new Promise(resolve=>this.finishResume=()=>{this.state='running';resolve();});this.state='running';return Promise.resolve();}
    suspend(){this.suspends++;this.state='suspended';return Promise.resolve();}
    close(){this.state='closed';return Promise.resolve();}
  };
}
async function environment(Context,callback,{active=true}={}){
  const keys=['navigator','AudioContext','webkitAudioContext'],before=keys.map(k=>Object.getOwnPropertyDescriptor(globalThis,k));
  const activation={isActive:active};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'iPhone',platform:'iPhone',maxTouchPoints:5,userActivation:activation}});
  Object.defineProperty(globalThis,'AudioContext',{configurable:true,writable:true,value:Context});
  Object.defineProperty(globalThis,'webkitAudioContext',{configurable:true,writable:true,value:undefined});
  try{await callback(activation);}finally{keys.forEach((k,i)=>before[i]?Object.defineProperty(globalThis,k,before[i]):delete globalThis[k]);}
}
test('iOS detection covers phones, tablets and touch iPad desktop mode only',()=>{
  assert.equal(HapticCue.isIOS({userAgent:'iPhone'}),true);
  assert.equal(HapticCue.isIOS({userAgent:'iPad'}),true);
  assert.equal(HapticCue.isIOS({userAgent:'Macintosh',platform:'MacIntel',maxTouchPoints:5}),true);
  assert.equal(HapticCue.isIOS({userAgent:'Macintosh',platform:'MacIntel',maxTouchPoints:0}),false);
  assert.equal(HapticCue.isIOS({userAgent:'Android'}),false);
  assert.equal(HapticCue.isIOS(null),false);
});
test('disabled, non-iOS and non-gesture cues allocate no audio context',async()=>{
  const Context=mockContext();await environment(Context,async()=>{
    const disabled=new HapticCue({enabled:false}),android=new HapticCue({ios:false}),locked=new HapticCue();
    assert.equal(await disabled.unlock(),false);assert.equal(await android.unlock(),false);assert.equal(await locked.unlock(),false);
    assert.equal(disabled.play(),false);assert.equal(locked.play(),false);assert.equal(Context.instances.length,0);
  },{active:false});
});
test('real gesture unlocks an independent cached 50 Hz 90ms quiet PCM cue',async()=>{
  const Context=mockContext();await environment(Context,async active=>{
    const cue=new HapticCue();assert.equal(await cue.unlock(),true);
    const context=Context.instances[0];assert.equal(context.buffers.length,1);assert.equal(context.gains.length,1);assert.equal(context.gains[0].gain.value,.08);
    const data=context.buffers[0].getChannelData(0),rate=context.sampleRate;
    assert.ok(Math.abs(context.buffers[0].duration-.09)<1/rate);assert.equal(data[0],0);assert.equal(data.at(-1),0);
    assert.ok(data.every(Number.isFinite));assert.ok(Math.max(...data.map(Math.abs))<=.501);
    const energy=hz=>{let re=0,im=0;for(let i=0;i<data.length;i++){re+=data[i]*Math.cos(2*Math.PI*hz*i/rate);im+=data[i]*Math.sin(2*Math.PI*hz*i/rate);}return re*re+im*im;};
    const strongest=Array.from({length:21},(_,i)=>i+40).sort((a,b)=>energy(b)-energy(a))[0];assert.ok(strongest>=48&&strongest<=52);
    assert.equal(cue.play(),true);context.sources[0].end();assert.equal(cue.play(),true);
    assert.equal(context.buffers.length,1);assert.equal(context.sources[0].buffer,context.sources[1].buffer);
    active.isActive=false;assert.equal(await cue.unlock(),true);assert.equal(Context.instances.length,1);
  });
});
test('four-voice cap drops excess arrivals without a pending replay queue',async()=>{
  const Context=mockContext();await environment(Context,async()=>{
    const cue=new HapticCue();await cue.unlock();const ctx=Context.instances[0];
    for(let i=0;i<4;i++)assert.equal(cue.play(),true);
    assert.equal(cue.play(),false);assert.equal(ctx.sources.length,4);ctx.sources[0].end();assert.equal(cue.play(),true);assert.equal(ctx.sources.length,5);
    assert.equal(cue._voices.size,4);
  });
});
test('light-feedback setting and pause stop voices immediately; authorized resume never replays',async()=>{
  const Context=mockContext();await environment(Context,async active=>{
    const cue=new HapticCue();await cue.unlock();const ctx=Context.instances[0];cue.play();
    cue.setEnabled(false);assert.equal(cue._voices.size,0);assert.equal(ctx.state,'suspended');assert.equal(ctx.sources[0].stops,1);assert.equal(ctx.sources[0].disconnects,1);assert.equal(cue.play(),false);
    active.isActive=false;cue.setEnabled(true);await Promise.resolve();assert.equal(ctx.state,'running');assert.equal(ctx.sources.length,1);
    cue.play();cue.setPaused(true);cue.setPaused(true);assert.equal(cue.play(),false);assert.equal(cue._voices.size,0);assert.equal(ctx.state,'suspended');
    cue.setPaused(false);await Promise.resolve();assert.equal(ctx.state,'running');assert.equal(ctx.sources.length,2);
  });
});
test('pending resume cannot re-enable a cue after pause or switching it off',async()=>{
  for(const stop of [cue=>cue.setPaused(true),cue=>cue.setEnabled(false)]){
    const Context=mockContext({deferredResume:true});await environment(Context,async()=>{
      const cue=new HapticCue(),promise=cue.unlock(),ctx=Context.instances[0];stop(cue);ctx.finishResume();
      assert.equal(await promise,false);assert.equal(cue.unlocked,false);assert.equal(ctx.state,'suspended');assert.equal(cue.play(),false);
    });
  }
});
test('missing APIs, rejected resume, partial graph failure and source start failure remain silent',async()=>{
  await environment(undefined,async()=>assert.equal(await new HapticCue().unlock(),false));
  for(const options of [{rejectResume:true},{failGraph:true}]){
    const Context=mockContext(options);await environment(Context,async()=>{const cue=new HapticCue();assert.equal(await cue.unlock(),false);assert.equal(cue.play(),false);assert.equal(cue._voices.size,0);});
  }
  const Context=mockContext({failStart:true});await environment(Context,async()=>{const cue=new HapticCue();await cue.unlock();assert.equal(cue.play(),false);assert.equal(cue._voices.size,0);assert.equal(Context.instances[0].sources[0].disconnects,1);});
});
