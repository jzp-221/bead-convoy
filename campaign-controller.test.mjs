import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {GameEngine,walkable,generateLegacyQueues,generatePreviousDQueues} from './dist/engine.js';
import {LEVELS,CLASSIC_LEVELS} from './dist/levels.js';

const source=fs.readFileSync(new URL('./dist/game.js',import.meta.url),'utf8');
function fn(name,input=source){const m=new RegExp('(?:async\\s+)?function\\s+'+name+'\\s*\\(').exec(input);assert.ok(m,name);for(let end=input.indexOf('}',m.index);end>=0;end=input.indexOf('}',end+1)){const code=input.slice(m.index,end+1);try{new vm.Script('('+code+')');return code;}catch{}}throw Error(name);}
const classicSource=()=>fs.readFileSync(new URL('./dist/classic.html',import.meta.url),'utf8');
const makeGame=(index,levels=LEVELS)=>new GameEngine({grid:levels[index].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:index+7});
const totals=LEVELS.map((_,index)=>makeGame(index).state.total),referenceMoves=LEVELS.map((_,index)=>makeGame(index).solution.length);
function fixture(stored=new Map(),{classic=false}={}){
  const activeSource=classic?classicSource():source,levels=classic?CLASSIC_LEVELS:LEVELS,stateCode=activeSource.split('// BEGIN CAMPAIGN_STATE')[1].split('// END CAMPAIGN_STATE')[0];
  const calls=[],context=vm.createContext({
    LEVELS:levels,CLASSIC_LEVELS,GameEngine,walkable,generateLegacyQueues,generatePreviousDQueues,haptic:null,currentLevel:0,campaign:null,engine:null,elapsed:0,history:[],speed:1,vibration:true,noteDismissed:false,
    STORAGE:classic?'classic':'f',CLASSIC_STORAGE:'classic',LEGACY_STORAGE:'b',collectionEpoch:0,modalKind:'',busy:false,entryControl:{active:null,rescuePending:false},cancelQueuedEntries(){return 0;},document:{hidden:false},lastCollect:0,
    performance:{now:()=>100},gridFor:l=>l.rows.map(r=>[...r].map(c=>c==='.'?null:c)),
    localStorage:{getItem:k=>stored.get(k)||null,setItem:(k,v)=>stored.set(k,v)},
    audio:{enabled:false,volume:.35,setEnabled(v){this.enabled=v;},setVolume(v){this.volume=v;},setPaused(v){calls.push(['audioPaused',v]);},unlock:async()=>true},
    clearAutoEffects:()=>calls.push(['cancel']),setBoardLevel:i=>calls.push(['board',i]),resetPresentation:()=>calls.push(['reset']),updateDeskArt:()=>calls.push(['art']),closeModal:()=>calls.push(['close']),say:()=>{},maybeRevealTerminal:()=>{},
  });
  vm.runInContext(stateCode+'\n'+['entryControlBusy','readLocal','newLevelEngine','loadCampaignState','recordCompletion','persistCampaign','save','switchLevel','restart','syncAudioPause'].map(name=>fn(name,activeSource)).join('\n'),context);
  if(!classic)vm.runInContext(['classicCollection','classicPastedCount'].map(name=>fn(name,activeSource)).join('\n'),context);
  context.loadCampaignState();return{context,stored,calls};
}
test('actual switch controller saves each real board, counters and history before selecting another postcard',()=>{
  const {context:c,calls}=fixture(),snapshots=[];
  for(let index=0;index<3;index++){
    c.switchLevel(index);c.elapsed=10+index;c.history.push(c.engine.snapshot());c.engine.dispatch(0);c.engine.tick(index+1);snapshots[index]=JSON.parse(JSON.stringify(c.engine.snapshot()));
  }
  for(let index=0;index<3;index++){
    c.switchLevel(index);assert.deepEqual(c.engine.snapshot(),snapshots[index]);assert.equal(c.elapsed,10+index);assert.equal(c.history.length,1);assert.equal(c.engine.config.seed,index+7);
  }
  assert.ok(calls.filter(c=>c[0]==='board').length>=6);
});
test('new F starts fresh and only inherits legacy B settings while the frozen classic controller still restores that old game',()=>{
  const legacy=makeGame(0,CLASSIC_LEVELS);legacy.dispatch(0);legacy.tick(4);
  const old={level:0,snapshot:legacy.snapshot(),elapsed:24,history:[],speed:2,vibration:false,noteDismissed:true},raw=JSON.stringify(old),stored=new Map([['b',raw]]),{context:c}=fixture(stored);
  assert.equal(c.engine.state.remaining,totals[0]);assert.equal(c.engine.state.moves,0);assert.equal(c.elapsed,0);assert.equal(c.history.length,0);assert.equal(c.speed,2);assert.equal(c.vibration,false);assert.equal(c.noteDismissed,false);assert.equal(Object.keys(c.campaign.stickers).length,0);assert.equal(stored.get('b'),raw);
  c.switchLevel(2);c.engine.dispatch(0);c.engine.tick(3);c.elapsed=31;c.audio.enabled=true;c.audio.volume=.6;c.save();const snapshot=c.engine.snapshot();
  c.currentLevel=0;c.elapsed=0;c.history=[];c.loadCampaignState();assert.equal(c.currentLevel,2);assert.deepEqual(c.engine.snapshot(),snapshot);assert.equal(c.elapsed,31);assert.equal(c.audio.enabled,true);assert.equal(c.audio.volume,.6);assert.equal(stored.get('b'),raw);
  const oldController=fixture(stored,{classic:true}).context;assert.deepEqual(oldController.engine.snapshot(),legacy.snapshot());assert.equal(oldController.elapsed,24);assert.equal(oldController.noteDismissed,true);assert.equal(stored.get('b'),raw);
});
test('new paper resets only the current level while pasted stickers and other postcard progress survive',()=>{
  const {context:c}=fixture();c.engine.dispatch(0);c.engine.tick(2);c.save();const first=c.campaign.levels[0].snapshot;
  c.switchLevel(1);c.campaign=c.awardCampaignSticker(c.campaign,1,{beads:totals[1],moves:referenceMoves[1],elapsed:90},1000);c.campaign=c.pasteCampaignSticker(c.campaign,1);c.engine.dispatch(0);c.engine.tick(3);c.elapsed=7;c.restart();
  assert.equal(c.engine.state.remaining,totals[c.currentLevel]);assert.equal(c.engine.state.moves,0);assert.equal(c.elapsed,0);assert.equal(c.history.length,0);assert.equal(c.campaign.stickers[1].pasted,true);assert.deepEqual(c.campaign.levels[0].snapshot,first);
});
test('game pause and hidden pages mute audio, while album and finished paper permit their user-triggered cues',()=>{
  const {context:c,calls}=fixture();for(const [kind,hidden,expected]of[['pause',false,true],['won',false,false],['album',false,false],['postcards',true,true]]){c.modalKind=kind;c.document.hidden=hidden;c.syncAudioPause();assert.equal(calls.at(-1)[1],expected);}
});

function soundUI(){
  const calls=[],timers=[];
  const context=vm.createContext({collectionEpoch:0,modalKind:'pause',haptic:null,document:{hidden:false},audio:{enabled:false,setEnabled(v){this.enabled=v;},setPaused(v){calls.push(['paused',v]);},unlock:async()=>true},sound:(...args)=>{calls.push(['sound',...args]);return false;},refreshDeskLabels(){},save(){calls.push(['save']);},setTimeout:callback=>timers.push(callback)});
  vm.runInContext([fn('syncAudioPause'),fn('toggleSound'),fn('pageSound')].join('\n'),context);
  return{context,calls,timers,button:{textContent:'',setAttribute(){}}};
}
test('enabling the little radio inside pause gives one light preview and then restores pause',async()=>{
  const {context:c,calls,timers,button}=soundUI();await c.toggleSound(button);assert.equal(c.audio.enabled,true);assert.equal(button.textContent,'轻音效：开');assert.deepEqual(calls.filter(c=>c[0]==='sound'),[['sound','arrival','C']]);assert.equal(calls.filter(c=>c[0]==='paused').at(-1)[1],false);timers[0]();assert.equal(calls.filter(c=>c[0]==='paused').at(-1)[1],true);
});
test('an older radio preview timer cannot pause a newer preview or a resumed game',async()=>{
  const {context:c,calls,timers,button}=soundUI();await c.toggleSound(button);await c.toggleSound(button);await c.toggleSound(button);const before=calls.length;timers[0]();assert.equal(calls.length,before);c.collectionEpoch++;c.modalKind='';timers.at(-1)();assert.equal(calls.length,before);
});
test('a first postcard cue waits for unlock and a navigation change cancels the old cue',async()=>{
  const {context:c,calls}=soundUI();let resolve;c.audio.enabled=true;c.audio.unlock=()=>new Promise(done=>resolve=done);c.pageSound();assert.equal(calls.filter(c=>c[0]==='sound').length,1);resolve(true);await Promise.resolve();assert.equal(calls.filter(c=>c[0]==='sound').length,2);c.pageSound();const before=calls.length;c.collectionEpoch++;resolve(true);await Promise.resolve();assert.equal(calls.length,before);
});
test('returning from a paper view lets pending final bubbles finish before opening the completion card',()=>{
  const calls=[],context=vm.createContext({engine:{state:{status:'won'}},fx:{count:1},visualSlots:[{phase:'gulp'}],showWon:()=>calls.push('won'),closeModal:()=>calls.push('resume')});
  vm.runInContext(fn('visualsSettled')+'\n'+fn('resumeGameOrResult'),context);context.resumeGameOrResult();assert.deepEqual(calls,['resume']);context.fx.count=0;context.resumeGameOrResult();assert.equal(calls.at(-1),'resume');context.visualSlots=[];context.resumeGameOrResult();assert.equal(calls.at(-1),'won');context.engine.state.status='playing';context.resumeGameOrResult();assert.equal(calls.at(-1),'resume');
});

test('pasting a won postcard persists immediately even when its animation never finishes or navigation changes',async()=>{
  for(const mode of ['completed','missing','navigation']){
    const {context:c,stored,calls}=fixture(),timers=[];
    for(const lane of c.engine.solution){
      assert.equal(c.engine.dispatch(lane).ok,true);
      while(c.engine.tick(100).removed.length){}
    }
    assert.equal(c.engine.state.status,'won');
    c.recordCompletion();
    assert.equal(c.campaign.stickers[0].pasted,false);
    if(mode==='missing')delete c.campaign.stickers[0];
    Object.assign(c,{
      $:()=>({querySelector:()=>({})}),
      playMotion:()=>{
        assert.equal(c.campaign.stickers[0].pasted,true,'paste is committed before starting the animation');
        assert.equal(JSON.parse(stored.get('f')).stickers[0].pasted,true);
        return{finished:new Promise(()=>{})};
      },
      setTimeout:(callback,delay)=>{timers.push({callback,delay});},
      refreshDeskLabels:()=>calls.push(['label',c.pastedCount()]),
      showAlbum:()=>calls.push(['album']),pageSound:()=>calls.push(['cue']),
    });
    vm.runInContext([fn('finished'),fn('pastedCount'),fn('pasteSticker')].join('\n'),c);
    const pending=c.pasteSticker(0);
    assert.equal(c.campaign.stickers[0].pasted,true,mode+' must paste before awaiting animation');
    assert.equal(c.pastedCount(),1);
    assert.equal(JSON.parse(stored.get('f')).stickers[0].pasted,true,'storage is written synchronously');
    assert.deepEqual(calls.filter(call=>call[0]==='label'),[['label',1]]);
    await Promise.resolve();
    assert.equal(c.campaign.stickers[0].pasted,true,'an unresolved animation cannot hold up the state');
    assert.equal(calls.filter(call=>call[0]==='album').length,0);
    assert.equal(timers.length,1);assert.equal(timers[0].delay,450);
    if(mode==='navigation')c.collectionEpoch++;
    timers[0].callback();await pending;
    assert.equal(c.pastedCount(),1);
    assert.equal(JSON.parse(stored.get('f')).stickers[0].pasted,true);
    assert.equal(calls.filter(call=>call[0]==='album').length,mode==='navigation'?0:1);
    assert.equal(calls.filter(call=>call[0]==='cue').length,mode==='navigation'?0:1);
    await c.pasteSticker(2);
    assert.equal(c.campaign.stickers[2],undefined,'a missing uncompleted postcard is not awarded');
  }
});

test('a pasted completion survives reload and repeated saves without awarding the completed postcard again',()=>{
  const {context:c,stored}=fixture();
  for(const lane of c.engine.solution){c.engine.dispatch(lane);while(c.engine.tick(100).removed.length){}}
  c.recordCompletion();c.campaign=c.pasteCampaignSticker(c.campaign,0);c.save();
  const sticker=JSON.stringify(c.campaign.stickers[0]);
  c.campaign=null;c.loadCampaignState();
  assert.equal(c.engine.state.status,'won');assert.equal(c.campaign.stickers[0].pasted,true);
  const award=c.awardCampaignSticker;let awards=0;
  c.awardCampaignSticker=(...args)=>{awards++;return award(...args);};
  for(let n=0;n<3;n++){c.recordCompletion();c.save();c.loadCampaignState();}
  assert.equal(awards,0,'an existing completed sticker is never re-awarded');
  assert.equal(JSON.stringify(c.campaign.stickers[0]),sticker);
  assert.equal(Object.values(JSON.parse(stored.get('f')).stickers).filter(s=>s.pasted).length,1);
});


function completeFirstPostcard(c){
  for(const lane of c.engine.solution){assert.equal(c.engine.dispatch(lane).ok,true);while(c.engine.tick(100).removed.length){}}
  assert.equal(c.engine.state.status,'won');c.elapsed=200;c.recordCompletion();
}
function completionUI(c,calls){
  Object.assign(c,{
    fx:{count:0},visualSlots:[],
    refreshDeskLabels:()=>calls.push(['label',c.pastedCount()]),
    openModal:(kind,title,body,actions)=>calls.push(['modal',kind,actions]),
    action:(id,label)=>'<button data-action="'+id+'">'+label+'</button>',
    artImage:()=>'<img>',formatTime:value=>String(value),
    $:()=>({querySelector:()=>({insertAdjacentHTML(){}})}),
  });
  vm.runInContext(['pastedCount','visualsSettled','showWon','resumeGameOrResult'].map(name=>fn(name)).join('\n'),c);
}

test('startup showWon and persist preserve pasted flags even when saved sticker metadata is missing or damaged',()=>{
  for(const mode of ['valid','missing','damaged']){
    const {context:first,stored}=fixture();completeFirstPostcard(first);
    first.campaign=first.pasteCampaignSticker(first.campaign,0);first.persistCampaign();
    const saved=JSON.parse(stored.get('f'));
    if(mode==='missing')saved.stickers[0]={completed:true,pasted:true};
    if(mode==='damaged')saved.stickers[0]={completed:true,pasted:true,stats:{beads:0,moves:0,elapsed:-1},earnedAt:'bad'};
    stored.set('f',JSON.stringify(saved));
    const {context:c,calls}=fixture(stored);completionUI(c,calls);
    assert.equal(c.campaign.stickers[0].pasted,true,'loadCampaignState must preserve '+mode+' sticker');
    c.showWon();c.persistCampaign();c.resumeGameOrResult();c.persistCampaign();
    assert.equal(c.pastedCount(),1);
    const actions=calls.filter(call=>call[0]==='modal').map(call=>call[2]);
    assert.equal(actions.length,2);assert.ok(actions.every(html=>html.includes('data-action="album"')&&!html.includes('paste-current')));
    const again=fixture(stored).context;
    assert.equal(again.campaign.stickers[0].pasted,true);assert.equal(again.engine.state.status,'won');
    if(mode!=='valid'){
      assert.equal(again.campaign.stickers[0].stats,undefined,'missing or invalid scores are not invented');
      assert.equal(again.campaign.stickers[0].earnedAt,undefined,'missing or invalid dates are not invented');
    }
  }
});

test('actual paste followed by persistence, normalization, reload, switch and replay keeps album one of three',async()=>{
  const {context:c,stored,calls}=fixture();completeFirstPostcard(c);completionUI(c,calls);
  Object.assign(c,{playMotion:()=>null,setTimeout:()=>0,showAlbum:()=>{},pageSound:()=>{}});
  vm.runInContext([fn('finished'),fn('pasteSticker')].join('\n'),c);
  const pending=c.pasteSticker(0);
  assert.equal(c.campaign.stickers[0].pasted,true,'paste commits before animation');
  assert.equal(c.normalizeCampaign(JSON.parse(stored.get('f'))).stickers[0].pasted,true);
  await pending;
  const {context:reloaded,calls:uiCalls}=fixture(stored);completionUI(reloaded,uiCalls);
  assert.equal(reloaded.engine.state.status,'won');
  reloaded.showWon();reloaded.persistCampaign();assert.equal(reloaded.pastedCount(),1);
  reloaded.switchLevel(1);reloaded.switchLevel(0);assert.equal(reloaded.pastedCount(),1);
  reloaded.restart();assert.equal(reloaded.engine.state.remaining,totals[reloaded.currentLevel]);assert.equal(reloaded.pastedCount(),1);
  reloaded.persistCampaign();
  for(let n=0;n<2;n++){
    const {context:replayed}=fixture(stored);
    assert.equal(replayed.engine.state.status,'playing');assert.equal(replayed.campaign.stickers[0].pasted,true);
    replayed.persistCampaign();
  }
});

test('stale tab saves in either order merge pasted progress without replacing the saving tab board or settings',()=>{
  for(const writer of [0,1]){
    const {context:initial,stored}=fixture();completeFirstPostcard(initial);initial.persistCampaign();
    const tabs=[fixture(stored).context,fixture(stored).context],fresh=tabs[writer],stale=tabs[1-writer];
    fresh.campaign=fresh.pasteCampaignSticker(fresh.campaign,0);fresh.persistCampaign();
    assert.equal(stale.campaign.stickers[0].pasted,false,'other page still has the older in-memory album');
    stale.currentLevel=1;stale.engine=stale.newLevelEngine(1);stale.engine.dispatch(0);stale.engine.tick(2);
    stale.elapsed=17;stale.history=[];stale.speed=2;stale.audio.enabled=true;stale.audio.volume=.6;
    const expectedBoard=stale.engine.snapshot();stale.persistCampaign();
    const saved=JSON.parse(stored.get('f'));
    assert.equal(saved.stickers[0].pasted,true,'stale save cannot erase a newer paste');
    assert.equal(saved.currentLevel,1);assert.equal(saved.settings.speed,2);assert.equal(saved.settings.sound,true);assert.equal(saved.settings.volume,.6);
    assert.deepEqual(saved.levels[1].snapshot,expectedBoard);assert.equal(saved.levels[1].elapsed,17);
    fresh.persistCampaign();stale.persistCampaign();
    assert.equal(fixture(stored).context.campaign.stickers[0].pasted,true,'repeated alternating writes preserve the album');
  }
});

test('all three pasted completions survive the full startup, switch, restart and persistence chain as state',()=>{
  for(let index=0;index<3;index++){
    const {context:first,stored}=fixture();first.switchLevel(index);
    for(const lane of first.engine.solution){
      assert.equal(first.engine.dispatch(lane).ok,true);
      while(first.engine.tick(100).removed.length){}
    }
    assert.equal(first.engine.state.status,'won');first.elapsed=59;first.recordCompletion();
    first.campaign=first.pasteCampaignSticker(first.campaign,index);first.persistCampaign();
    const saved=JSON.parse(stored.get('f')),originalSticker=JSON.parse(JSON.stringify(saved.stickers[index]));
    assert.ok(originalSticker.stats);assert.ok(originalSticker.earnedAt);
    const assertSticker=(campaign,stage)=>{
      assert.deepEqual(JSON.parse(JSON.stringify(campaign.stickers[index])),originalSticker,`level ${index}: ${stage}`);
      assert.equal(campaign.stickers[index].pasted,true,`level ${index}: ${stage} must keep pasted`);
    };
    assertSticker(first.normalizeCampaign(saved),'normalizeCampaign');
    const {context:c,calls}=fixture(stored);completionUI(c,calls);
    assertSticker(c.campaign,'loadCampaignState');c.showWon();assertSticker(c.campaign,'showWon');
    c.switchLevel((index+1)%3);assertSticker(c.campaign,'switch other');
    c.switchLevel(index);assertSticker(c.campaign,'switch back');
    c.restart();assert.equal(c.engine.state.remaining,totals[c.currentLevel]);assertSticker(c.campaign,'restart');
    c.persistCampaign();assertSticker(c.campaign,'persistCampaign');
    assertSticker(c.normalizeCampaign(JSON.parse(stored.get('f'))),'normalize persisted state');
    const reloaded=fixture(stored).context;
    assertSticker(reloaded.campaign,'reload after restart');
    assert.equal(reloaded.engine.state.status,'playing');
  }
});

test('actual C.4 partial games and bottom-only loss load, save, switch and reload in D without losing old pasted stats',()=>{
  const old=JSON.parse(fs.readFileSync(new URL('./fixtures/c4-campaign-snapshots.json',import.meta.url),'utf8'));
  const plain=value=>JSON.parse(JSON.stringify(value));
  const base={version:2,currentLevel:0,settings:{speed:2,vibration:false,sound:false,volume:.35},noteDismissed:true,levels:{},stickers:{}};
  for(let index=0;index<3;index++){
    base.levels[index]={snapshot:old.partials[index],elapsed:31+index,history:index===0?[old.initial]:[]};
    base.stickers[index]={completed:true,pasted:true,stats:old.stats[index],earnedAt:1700000000000+index};
  }
  const assertStickers=c=>{
    assert.deepEqual(plain(c.campaign.stickers),base.stickers);
    assert.deepEqual([0,1,2].map(i=>c.campaign.stickers[i].stats.moves),[104,115,111]);
    assert.ok([0,1,2].every(i=>c.campaign.stickers[i].pasted));
  };
  for(let index=0;index<3;index++){
    const saved=plain(base);saved.currentLevel=index;
    const stored=new Map([['classic',JSON.stringify(saved)]]),{context:c}=fixture(stored,{classic:true});
    assert.equal(c.currentLevel,index);assertStickers(c);
    assert.deepEqual(c.engine.snapshot(),old.partials[index]);
    assert.equal(c.speed,2);assert.equal(c.vibration,false);assert.equal(c.elapsed,31+index);
    c.persistCampaign();const again=fixture(stored,{classic:true}).context;
    assert.deepEqual(again.engine.snapshot(),c.engine.snapshot());assertStickers(again);
    again.switchLevel((index+1)%3);again.switchLevel(index);assertStickers(again);
    assert.deepEqual(again.engine.snapshot(),c.engine.snapshot());
    again.restart();again.persistCampaign();const restarted=fixture(stored,{classic:true}).context;
    assert.equal(restarted.engine.state.remaining,1216);assertStickers(restarted);
  }
  const lost=plain(base);lost.levels[0]={snapshot:old.lost,elapsed:77,history:[old.initial,old.partials[0]]};
  const stored=new Map([['classic',JSON.stringify(lost)]]),{context:c}=fixture(stored,{classic:true});
  assertStickers(c);assert.deepEqual(c.engine.state.grid,old.lost.state.grid);assert.deepEqual(c.engine.state.queues,old.lost.state.queues);
  assert.deepEqual(c.engine.state.slots,old.lost.state.slots);assert.deepEqual(c.engine.solution,old.lost.solution);
  assert.equal(c.engine.state.remaining,1178);assert.equal(c.history.length,2);assert.equal(c.elapsed,77);
  const reachable=new Set(walkable(c.engine.state.grid).map(b=>b.color));
  assert.equal(c.engine.state.status,c.engine.state.slots.some(car=>car&&reachable.has(car.color))?'playing':'lost','D restore re-evaluates old loss under connected-gap rules');
  c.persistCampaign();const reloaded=fixture(stored,{classic:true}).context;
  assert.deepEqual(reloaded.engine.snapshot(),c.engine.snapshot());assertStickers(reloaded);
});


test('real D.1 boards and pasted scores survive E load, save, postcard switches, restart and repeated reload',()=>{
  const old=JSON.parse(fs.readFileSync(new URL('./fixtures/d1-campaign-snapshots.json',import.meta.url),'utf8'));
  const plain=value=>JSON.parse(JSON.stringify(value)),expectedMoves=[53,50,52];
  assert.equal(old.provenance.commit,'f5608966dd44db1e8ba47ef7dba6b3b23f160a9e');
  const base={version:2,currentLevel:0,settings:{speed:2,vibration:false,sound:true,volume:.6},noteDismissed:true,levels:{},stickers:{}};
  for(const level of old.levels){
    base.levels[level.index]={snapshot:level.partial,elapsed:80+level.index,history:[level.partial]};
    base.stickers[level.index]={completed:true,pasted:true,stats:level.stats,earnedAt:1700000000100+level.index};
  }
  const assertAlbum=c=>{
    assert.deepEqual(plain(c.campaign.stickers),base.stickers);
    assert.deepEqual([0,1,2].map(i=>c.campaign.stickers[i].stats.moves),[50,49,50]);
    assert.ok(Object.values(c.campaign.stickers).every(sticker=>sticker.pasted));
  };
  for(const level of old.levels)for(const stage of ['partial','lost']){
    const saved=plain(base),index=level.index;saved.currentLevel=index;
    saved.levels[index]={snapshot:plain(level[stage]),elapsed:101+index,history:[plain(level.partial)]};
    const original=JSON.stringify(saved),stored=new Map([['classic',original]]),{context:c}=fixture(stored,{classic:true});
    assert.equal(c.currentLevel,index);assertAlbum(c);assert.deepEqual(c.engine.snapshot(),level[stage]);
    assert.equal(c.elapsed,101+index);assert.equal(c.history.length,1);assert.equal(c.speed,2);assert.equal(c.vibration,false);
    assert.equal(c.audio.enabled,true);assert.equal(c.audio.volume,.6);assert.equal(JSON.stringify(saved),original);
    c.save();const reloaded=fixture(stored,{classic:true}).context;
    assert.deepEqual(reloaded.engine.snapshot(),c.engine.snapshot());assertAlbum(reloaded);
    reloaded.switchLevel((index+1)%3);reloaded.switchLevel(index);assertAlbum(reloaded);
    assert.deepEqual(reloaded.engine.snapshot(),level[stage],'selecting another postcard cannot replace the old D.1 layout or queue');
    reloaded.restart();reloaded.persistCampaign();const fresh=fixture(stored,{classic:true}).context;
    assert.equal(fresh.engine.state.remaining,1216);assert.equal(fresh.engine.state.moves,0);
    assert.equal(fresh.engine.solution.length,expectedMoves[index],'new paper uses current row-priority E queues');assertAlbum(fresh);
    for(const other of [0,1,2].filter(i=>i!==index))assert.deepEqual(plain(fresh.campaign.levels[other].snapshot),base.levels[other].snapshot,'restart affects only the selected postcard');
    fresh.save();const again=fixture(stored,{classic:true}).context;assertAlbum(again);assert.deepEqual(again.engine.snapshot(),fresh.engine.snapshot());
  }
});


test('F never adopts classic pasted cards or snapshots, and F save/reload/switch/restart preserve both old storage byte strings',()=>{
  assert.match(source,/const STORAGE = 'catshop-desk-f-v1'/);assert.match(source,/const CLASSIC_STORAGE = 'catshop-desk-c-v2'/);
  const stored=new Map(),classic=fixture(stored,{classic:true}).context;
  for(const lane of classic.engine.solution){assert.equal(classic.engine.dispatch(lane).ok,true);while(classic.engine.tick(140).removed.length){}}
  classic.recordCompletion();classic.campaign=classic.pasteCampaignSticker(classic.campaign,0);classic.speed=2;classic.vibration=false;classic.audio.enabled=true;classic.audio.volume=.6;classic.save();
  classic.switchLevel(1);classic.engine.dispatch(0);classic.engine.tick(3);classic.elapsed=17;classic.save();const classicSnapshot=classic.engine.snapshot();
  const classicRaw=JSON.stringify(JSON.parse(stored.get('classic')),null,2)+'\n',legacyRaw=JSON.stringify({snapshot:makeGame(0,CLASSIC_LEVELS).snapshot(),speed:1,vibration:true},null,2)+'\n';stored.set('classic',classicRaw);stored.set('b',legacyRaw);
  const {context:f}=fixture(stored);assert.equal(f.currentLevel,0);assert.equal(f.engine.state.total,totals[0]);assert.equal(f.engine.state.remaining,totals[0]);assert.equal(f.engine.state.moves,0);assert.equal(f.elapsed,0);assert.equal(f.history.length,0);assert.deepEqual(Object.keys(f.campaign.levels),[]);assert.deepEqual(Object.keys(f.campaign.stickers),[]);
  assert.equal(f.speed,2);assert.equal(f.vibration,false);assert.equal(f.audio.enabled,true);assert.equal(f.audio.volume,.6);
  const archive=f.classicCollection();assert.equal(archive.available,true);assert.equal(archive.stickers.length,1);assert.equal(archive.stickers[0].pasted,true);assert.equal(archive.stickers[0].stats.beads,1216);assert.equal(f.classicPastedCount(),1);
  f.save();f.switchLevel(1);f.engine.dispatch(0);f.engine.tick(2);f.save();f.switchLevel(0);f.restart();f.save();
  for(let n=0;n<3;n++){const again=fixture(stored).context;assert.equal(again.engine.state.remaining,totals[0]);assert.equal(again.engine.state.moves,0);assert.deepEqual(Object.keys(again.campaign.stickers),[]);again.save();assert.equal(stored.get('classic'),classicRaw);assert.equal(stored.get('b'),legacyRaw);}
  const oldAgain=fixture(stored,{classic:true}).context;assert.equal(oldAgain.currentLevel,1);assert.deepEqual(oldAgain.engine.snapshot(),classicSnapshot);assert.equal(oldAgain.elapsed,17);assert.equal(oldAgain.campaign.stickers[0].pasted,true);assert.equal(oldAgain.campaign.stickers[0].stats.beads,1216);
});
