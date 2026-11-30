import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { GameEngine,walkable,generateLegacyQueues,generatePreviousDQueues } from './dist/engine.js';
import { LEVELS,CLASSIC_LEVELS } from './dist/levels.js';

const startMark='// BEGIN CAMPAIGN_STATE',endMark='// END CAMPAIGN_STATE';
const actualPath=new URL('./dist/game.js',import.meta.url),actual=fs.readFileSync(actualPath,'utf8');
assert.ok(actual.includes(startMark)&&actual.includes(endMark),'tests exercise shipped campaign code');
const moduleSource=actual.slice(actual.indexOf(startMark)+startMark.length,actual.indexOf(endMark));
let metadataBuilds=0;
class MetadataEngine extends GameEngine {constructor(config){super(config);metadataBuilds++;}}
const context=vm.createContext({GameEngine:MetadataEngine,LEVELS,walkable,generateLegacyQueues,generatePreviousDQueues});
vm.runInContext(`${moduleSource}\nglobalThis.api={createCampaign,normalizeCampaign,campaignSnapshotValid,captureCampaign,awardCampaignSticker,pasteCampaignSticker};`,context,{filename:actualPath.pathname});
const {createCampaign,normalizeCampaign,campaignSnapshotValid,captureCampaign,awardCampaignSticker,pasteCampaignSticker}=context.api;
const plain=value=>JSON.parse(JSON.stringify(value));
const makeGame=index=>new GameEngine({grid:LEVELS[index].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:index+7});
function partial(index){const game=makeGame(index);game.dispatch(0,4);game.tick(7);return game;}
const totalFor=index=>makeGame(index).state.total;
const referenceMoves=LEVELS.map((_,index)=>makeGame(index).solution.length);
const moveLimits=LEVELS.map((level,index)=>Math.max(referenceMoves[index],generateLegacyQueues(level.rows.map(row=>[...row].map(c=>c==='.'?null:c)),{lanes:4,maxCapacity:28,seed:index+7}).cars.length));
function classicGame(index){return new GameEngine({grid:CLASSIC_LEVELS[index].rows.map(row=>[...row].map(c=>c==='.'?null:c)),lanes:4,slots:5,maxCapacity:28,seed:index+7});}
let oldAPI;
function classicAPI(){
  if(oldAPI)return oldAPI;const html=fs.readFileSync(new URL('./dist/classic.html',import.meta.url),'utf8'),a=html.indexOf(startMark),b=html.indexOf(endMark,a);assert.ok(a>=0&&b>a,'the self-contained classic game retains its actual campaign implementation');
  const declaration=html.indexOf('const LEVELS = ');assert.ok(declaration>=0,'classic contains its own frozen level data');const start=declaration+'const LEVELS = '.length,embedded=JSON.parse(html.slice(start,html.indexOf(';',start)));assert.deepEqual(embedded,CLASSIC_LEVELS,'external archive metadata matches the independently playable classic game');
  const classic=vm.createContext({GameEngine,LEVELS:CLASSIC_LEVELS,walkable,generateLegacyQueues,generatePreviousDQueues});vm.runInContext(html.slice(a+startMark.length,b)+'\nglobalThis.api={createCampaign,normalizeCampaign,campaignSnapshotValid,captureCampaign,awardCampaignSticker,pasteCampaignSticker};',classic);return oldAPI=classic.api;
}

test('campaign defaults are isolated and malformed settings use strict safe defaults',()=>{
  assert.deepEqual(plain(createCampaign()),{version:2,currentLevel:0,settings:{speed:1,vibration:true,sound:false,volume:.35},levels:{},stickers:{},noteDismissed:false});
  const one=createCampaign(),two=createCampaign();one.settings.speed=2;assert.equal(two.settings.speed,1);
  const normalized=normalizeCampaign({version:2,currentLevel:99,settings:{speed:'2',vibration:'yes',sound:1,volume:1.1},noteDismissed:'true'});
  assert.deepEqual(plain(normalized.settings),plain(two.settings));
  assert.equal(normalized.currentLevel,0);assert.equal(normalized.noteDismissed,false);
  assert.equal(normalizeCampaign({version:2,speed:2}).settings.speed,1,'v2 cannot read settings from legacy top-level fields');
});

test('three actual-level snapshots can be captured, switched, normalized, and restored independently',()=>{
  let campaign=createCampaign();const engines=[],snapshots=[];
  for(let index=0;index<3;index++){
    const engine=partial(index),snapshot=engine.snapshot();engines.push(engine);snapshots.push(snapshot);
    assert.equal(campaignSnapshotValid(snapshot,index),true);
    const previous=campaign;
    campaign=captureCampaign(campaign,index,engine,12.5+index,[makeGame(index).snapshot(),snapshot]);
    assert.equal(campaign.currentLevel,index);
    assert.equal(campaign.settings,previous.settings,'capture shares unchanged settings');
    assert.equal(campaign.stickers,previous.stickers,'capture shares unchanged stickers');
    for(let older=0;older<index;older++)assert.equal(campaign.levels[older],previous.levels[older],'capture never clones or replaces another level');
  }
  const normalized=normalizeCampaign(plain(campaign));
  for(let index=0;index<3;index++){
    const restored=makeGame(index);restored.restore(normalized.levels[index].snapshot);
    assert.deepEqual(restored.snapshot(),snapshots[index]);
    assert.equal(normalized.levels[index].elapsed,12.5+index);
    assert.equal(normalized.levels[index].history.length,2);
  }
  assert.deepEqual(engines.map(engine=>engine.state.moves),[1,1,1]);
});

test('legacy B migrates only to level zero with settings, undo history and note state intact',()=>{
  const {normalizeCampaign,campaignSnapshotValid}=classicAPI(),makeGame=classicGame,partial=index=>{const g=makeGame(index);g.dispatch(0,4);g.tick(7);return g;};
  const game=partial(0),legacy={snapshot:game.snapshot(),elapsed:123,history:[makeGame(0).snapshot(),game.snapshot(),makeGame(1).snapshot()],speed:2,vibration:false,noteDismissed:true};
  const before=JSON.stringify(legacy),result=normalizeCampaign(null,legacy);
  assert.equal(result.version,2);assert.equal(result.currentLevel,0);
  assert.deepEqual(plain(result.settings),{speed:2,vibration:false,sound:false,volume:.35});
  assert.equal(result.levels[0].elapsed,123);assert.equal(result.levels[0].history.length,2);
  assert.equal(result.levels[1],undefined);assert.equal(result.noteDismissed,true);
  assert.equal(campaignSnapshotValid(result.levels[0].snapshot,0),true);
  assert.equal(JSON.stringify(legacy),before,'migration does not mutate legacy input');
});

test('a bad level snapshot is discarded without damaging other levels or reviving stale legacy B',()=>{
  const saved=createCampaign();
  for(let index=0;index<3;index++)saved.levels[index]={snapshot:partial(index).snapshot(),elapsed:10,history:[]};
  saved.levels[1].snapshot.state.remaining++;
  saved.levels[99]=saved.levels[0];saved.currentLevel=1;
  const normalized=normalizeCampaign(saved);
  assert.ok(normalized.levels[0]);assert.equal(normalized.levels[1],undefined);assert.ok(normalized.levels[2]);assert.equal(normalized.levels[99],undefined);
  const invalidV2=createCampaign();invalidV2.levels[0]={snapshot:{},elapsed:0,history:[]};
  assert.equal(normalizeCampaign(invalidV2,{snapshot:makeGame(0).snapshot()}).levels[0],undefined);
});

test('snapshot validation rejects wrong cells, quotas, IDs, capacities, queue order, shape and status',()=>{
  const original=partial(0).snapshot(),before=JSON.stringify(original);
  const mutations=[
    s=>s.state.grid.pop(),
    s=>s.state.grid[0].pop(),
    s=>s.state.grid[0][0]=s.state.grid[0][0]==='K'?'C':'K',
    s=>s.state.remaining++,
    s=>s.state.collected++,
    s=>s.state.total++,
    s=>s.state.status='lost',
    s=>s.state.slots.pop(),
    s=>s.state.queues.pop(),
    s=>s.state.queues[0][0].id='forged-car',
    s=>s.state.queues[0][0].capacity++,
    s=>s.state.queues[0][0].remaining--,
    s=>s.state.slots[0]=plain(s.state.slots[4]),
    s=>[s.state.queues[0][0],s.state.queues[0][1]]=[s.state.queues[0][1],s.state.queues[0][0]],
    s=>s.state.moves++,
    s=>s.state.rescued=1000,
    s=>s.config.seed=8,
    s=>s.cursor=5,
    s=>s.solution.pop(),
  ];
  for(const [i,mutate]of mutations.entries()){
    const bad=plain(original);mutate(bad);assert.equal(campaignSnapshotValid(bad,0),false,`mutation ${i}`);
  }
  assert.equal(campaignSnapshotValid(original,1),false);
  for(const index of [-1,3,.5,'0',NaN])assert.equal(campaignSnapshotValid(original,index),false);
  assert.equal(JSON.stringify(original),before,'validation is read-only');
});

test('actual lost, rescued, manually pulled and won snapshots all preserve the original car quotas',()=>{
  const game=makeGame(0);
  for(let i=0;i<game.solution.length&&game.state.status==='playing';i++){
    const choices=game.state.queues.map((queue,lane)=>queue[0]?{lane,reachable:game.preview(queue[0].color,queue[0].remaining).reachable}:null).filter(Boolean).sort((a,b)=>a.reachable-b.reachable||a.lane-b.lane);
    assert.ok(choices.length);assert.equal(game.dispatch(choices[0].lane).ok,true);while(game.tick(140).removed.length&&game.state.status==='playing'){}
  }
  assert.equal(game.state.status,'lost');assert.equal(campaignSnapshotValid(game.snapshot(),0),true);
  game.rescue(3);assert.equal(campaignSnapshotValid(game.snapshot(),0),true);
  const manual=makeGame(0),sent=manual.dispatch(0,3),bead=manual.frontier.find(b=>b.color===sent.car.color);
  manual.pull(bead.x,3);assert.equal(campaignSnapshotValid(manual.snapshot(),0),true);
  const won=makeGame(0);
  for(const lane of won.solution){won.dispatch(lane);won.tick(2000);}
  assert.equal(won.state.status,'won');assert.equal(campaignSnapshotValid(won.snapshot(),0),true);
});

test('history is bounded to forty valid same-level snapshots while capture keeps structural sharing',()=>{
  const game=partial(0),valid=game.snapshot(),other=makeGame(1).snapshot();
  const history=Array.from({length:55},()=>valid);history[54]=other;history[53]={bad:true};
  const before=createCampaign();
  const captured=captureCampaign(before,0,game,30,history);
  assert.ok(captured.levels[0].history.length<=40);
  assert.ok(captured.levels[0].history.every(s=>campaignSnapshotValid(s,0)));
  assert.equal(captured.levels[0].history[0],valid,'capture reuses immutable history snapshots');
  assert.equal(before.levels[0],undefined);
  assert.equal(captureCampaign(captured,1,game,30,history),captured,'cross-level engine cannot overwrite a level');
  assert.equal(captureCampaign(captured,0,game,-1,history),captured);
  const normalized=normalizeCampaign(captured);
  assert.notEqual(normalized.levels[0].snapshot,captured.levels[0].snapshot,'normalization detaches disk input');
  assert.notEqual(normalized.levels[0].history[0],captured.levels[0].history[0]);
});

test('repeated wins keep one sticker, independent best moves/time, original date and pasted state',()=>{
  const stats={beads:totalFor(0),moves:referenceMoves[0],elapsed:200},date='2026-11-04T00:00:00.000Z';
  let campaign=awardCampaignSticker(createCampaign(),0,stats,date);
  stats.elapsed=1;assert.equal(campaign.stickers[0].stats.elapsed,200,'award copies supplied stats');
  campaign=pasteCampaignSticker(campaign,0);
  assert.equal(pasteCampaignSticker(campaign,0),campaign,'pasting twice is an identity no-op');
  campaign=awardCampaignSticker(campaign,0,{beads:totalFor(0),moves:referenceMoves[0]-1,elapsed:240},Date.parse(date)+1000);
  campaign=awardCampaignSticker(campaign,0,{beads:totalFor(0),moves:referenceMoves[0],elapsed:150},Date.parse(date)+2000);
  assert.deepEqual(Object.keys(campaign.stickers),['0']);
  assert.deepEqual(plain(campaign.stickers[0].stats),{beads:totalFor(0),moves:referenceMoves[0]-1,elapsed:150});
  assert.equal(campaign.stickers[0].earnedAt,date);assert.equal(campaign.stickers[0].pasted,true);
  assert.equal(awardCampaignSticker(campaign,0,{beads:totalFor(0),moves:referenceMoves[0],elapsed:200},date),campaign);
  const normalized=normalizeCampaign(plain(campaign));assert.equal(normalized.stickers[0].pasted,true);
});

test('invalid completion flags and indices are rejected while optional metadata is sanitized',()=>{
  const campaign=createCampaign(),stats={beads:totalFor(0),moves:referenceMoves[0],elapsed:20};
  for(const index of [-1,3,.5,'0',NaN]){
    assert.equal(awardCampaignSticker(campaign,index,stats,0),campaign);
    assert.equal(pasteCampaignSticker(campaign,index),campaign);
    assert.equal(captureCampaign(campaign,index,makeGame(0),0,[]),campaign);
  }
  for(const bad of [{...stats,beads:1},{...stats,moves:0},{...stats,moves:moveLimits[0]+1},{...stats,elapsed:-1}])assert.equal(awardCampaignSticker(campaign,0,bad,0),campaign);
  assert.equal(awardCampaignSticker(campaign,0,stats,'not a date'),campaign);
  const raw=plain(campaign);raw.stickers[0]={completed:true,pasted:true,stats,earnedAt:'bad'};
  assert.deepEqual(plain(normalizeCampaign(raw).stickers[0]),{completed:true,pasted:true,stats},'invalid optional date cannot discard collected progress');
  for(const completed of [false,'true',1,null,undefined]){raw.stickers[0]={completed,pasted:true,stats,earnedAt:0};assert.deepEqual(Object.keys(normalizeCampaign(raw).stickers),[]);}
  assert.ok(metadataBuilds<=3,'baseline queue generation is cached per level across snapshot/history checks');
});


test('normalization preserves explicit completed and pasted flags independently of optional score and date metadata',()=>{
  const saved=createCampaign();
  saved.stickers[0]={completed:true,pasted:true};
  saved.stickers[1]={completed:true,pasted:true,stats:{beads:1,moves:-1,elapsed:-2},earnedAt:'invalid'};
  saved.stickers[2]={completed:true,pasted:'true'};
  saved.stickers[3]={completed:true,pasted:true};
  const before=JSON.stringify(saved),normalized=normalizeCampaign(saved);
  assert.deepEqual(plain(normalized.stickers),{
    0:{completed:true,pasted:true},1:{completed:true,pasted:true},2:{completed:true,pasted:false},
  });
  assert.equal(JSON.stringify(saved),before,'normalization never mutates disk input');
  assert.deepEqual(plain(normalizeCampaign(plain(normalized))),plain(normalized),'repeated loads do not fabricate optional scores or dates');
});

test('a later valid award can enrich metadata-only damaged completion without unpasting it',()=>{
  const campaign=createCampaign();campaign.stickers[0]={completed:true,pasted:true};
  const repaired=awardCampaignSticker(campaign,0,{beads:totalFor(0),moves:referenceMoves[0],elapsed:200},1000);
  assert.deepEqual(plain(repaired.stickers[0]),{completed:true,pasted:true,stats:{beads:totalFor(0),moves:referenceMoves[0],elapsed:200},earnedAt:1000});
  assert.equal(normalizeCampaign(plain(repaired)).stickers[0].pasted,true);
});

test('real committed C.4 partial and loss snapshots retain exact old quotas and pasted score metadata during D normalization',()=>{
  const {createCampaign,normalizeCampaign,campaignSnapshotValid}=classicAPI();
  const old=JSON.parse(fs.readFileSync(new URL('./fixtures/c4-campaign-snapshots.json',import.meta.url),'utf8'));
  assert.equal(old.provenance.commit,'19d6c4d6985ebf9be0d86b6d13906372c72f75f5');
  assert.deepEqual(old.stats.map(s=>s.moves),[104,115,111]);
  assert.equal(old.lost.state.status,'lost');assert.equal(old.lost.state.slots.filter(Boolean).length,5);
  const saved=createCampaign();saved.settings.speed=2;saved.settings.vibration=false;
  for(let index=0;index<3;index++){
    assert.equal(campaignSnapshotValid(old.partials[index],index),true,`C.4 partial ${index}`);
    saved.levels[index]={snapshot:old.partials[index],elapsed:17+index,history:index===0?[old.initial]:[]};
    saved.stickers[index]={completed:true,pasted:true,stats:old.stats[index],earnedAt:1700000000000+index};
  }
  assert.equal(campaignSnapshotValid(old.lost,0),true,'real C.4 bottom-only loss remains migratable');
  saved.levels[0].history.push(old.lost);
  const original=JSON.stringify(saved),normalized=normalizeCampaign(saved);
  assert.equal(JSON.stringify(saved),original,'migration never rewrites the original C.4 object');
  assert.deepEqual(plain(normalized),plain(saved),'all three old boards, stats and pasted flags survive normalization');
  for(const source of [old.partials[0],old.lost])for(const mutate of [
    s=>s.state.queues[0][0].capacity++,s=>s.state.queues[0][0].id='forged-legacy',s=>s.state.remaining++,s=>s.solution.pop(),
  ]){
    const bad=plain(source);mutate(bad);assert.equal(campaignSnapshotValid(bad,0),false,'legacy compatibility cannot weaken quota/ID/solution/count validation');
  }
});


test('exact D.1 partial and five-slot losses normalize into E without replacing old queues, history or pasted scores',()=>{
  const {createCampaign,normalizeCampaign,campaignSnapshotValid}=classicAPI();
  const old=JSON.parse(fs.readFileSync(new URL('./fixtures/d1-campaign-snapshots.json',import.meta.url),'utf8'));
  assert.equal(old.provenance.commit,'f5608966dd44db1e8ba47ef7dba6b3b23f160a9e');
  assert.equal(old.provenance.engineSha256,'568b38e997afc994d041907b6a7a87c9f78165b6128a3f2be1e8288c1d8029fd');
  assert.deepEqual(old.levels.map(l=>l.referenceCars),[50,49,50]);
  for(const stage of ['partial','lost']){
    const saved=createCampaign();saved.currentLevel=2;saved.settings.speed=2;saved.settings.vibration=false;saved.noteDismissed=true;
    for(const level of old.levels){
      const index=level.index,snapshot=level[stage];
      assert.equal(campaignSnapshotValid(snapshot,index),true,`real D.1 ${stage} ${index}`);
      if(stage==='lost'){assert.equal(snapshot.state.status,'lost');assert.equal(snapshot.state.slots.filter(Boolean).length,5);}
      saved.levels[index]={snapshot,elapsed:31+index,history:[level.partial,level.lost]};
      saved.stickers[index]={completed:true,pasted:true,stats:level.stats,earnedAt:1700000000000+index};
    }
    const before=JSON.stringify(saved),normalized=normalizeCampaign(saved);
    assert.equal(JSON.stringify(saved),before,'disk input is never mutated');
    assert.deepEqual(plain(normalized),plain(saved),'every old board, history and sticker score survives E normalization');
    assert.deepEqual(plain(normalizeCampaign(plain(normalized))),plain(saved),'serializing and loading again does not discard previous-D records');
  }
  for(const level of old.levels)for(const stage of ['partial','lost'])for(const mutate of [
    q=>q.state.queues[0][0].capacity++,q=>q.state.queues[0][0].id='forged-previous-d',
    q=>q.state.remaining++,q=>q.solution.pop(),q=>q.state.slots.push(null),
  ]){
    const bad=plain(level[stage]);mutate(bad);
    assert.equal(campaignSnapshotValid(bad,level.index),false,`D.1 ${stage} compatibility retains strict identity/quota/solution checks`);
  }
});
