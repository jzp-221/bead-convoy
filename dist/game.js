import {GameEngine,walkable,generateLegacyQueues,generatePreviousDQueues} from './engine.js';
import {LEVELS,PALETTE,CLASSIC_LEVELS} from './levels.js';
const CAR_SVG = "<svg class=\"car-shape\" viewBox=\"0 0 66 90\" aria-hidden=\"true\"><ellipse cx=\"33\" cy=\"82\" rx=\"26\" ry=\"5\" fill=\"#422d5220\"/><rect x=\"3\" y=\"27\" width=\"9\" height=\"17\" rx=\"3\" fill=\"#594963\"/><rect x=\"54\" y=\"27\" width=\"9\" height=\"17\" rx=\"3\" fill=\"#594963\"/><rect x=\"3\" y=\"66\" width=\"10\" height=\"16\" rx=\"3\" fill=\"#594963\"/><rect x=\"53\" y=\"66\" width=\"10\" height=\"16\" rx=\"3\" fill=\"#594963\"/><path d=\"M13 6Q33-1 53 6Q59 8 59 20v47q0 17-12 19H19Q7 84 7 67V20Q7 8 13 6Z\" fill=\"var(--dark)\"/><path d=\"M14 3Q33-2 52 3q5 2 5 14v45q0 14-10 16H19Q9 77 9 62V17Q9 5 14 3Z\" fill=\"var(--body)\"/><path d=\"M17 6q16-4 32 0 4 1 4 10v26q0 5-5 5H18q-5 0-5-5V16q0-9 4-10Z\" fill=\"var(--light)\"/><path d=\"M19 8q14-3 28 0\" stroke=\"#fff\" stroke-opacity=\".65\" stroke-width=\"2.3\" stroke-linecap=\"round\"/><path d=\"M13 48q20 9 40 0l-2 11q-18 7-36 0Z\" fill=\"var(--dark)\"/><path d=\"M16 49q17 6 34 0l-1 8q-16 5-32 0Z\" fill=\"#f1efff\" fill-opacity=\".65\"/><path d=\"M13 63q20 5 40 0v6q-20 9-40 0Z\" fill=\"var(--light)\"/><rect x=\"11\" y=\"66\" width=\"10\" height=\"5\" rx=\"2.5\" fill=\"#fff5cf\"/><rect x=\"45\" y=\"66\" width=\"10\" height=\"5\" rx=\"2.5\" fill=\"#fff5cf\"/><path d=\"M24 72h18\" stroke=\"var(--dark)\" stroke-width=\"3\" stroke-linecap=\"round\"/><path d=\"M18 80h30\" stroke=\"var(--light)\" stroke-opacity=\".8\" stroke-width=\"2\" stroke-linecap=\"round\"/><rect x=\"3\" y=\"43\" width=\"9\" height=\"5\" rx=\"2\" fill=\"var(--light)\"/><rect x=\"54\" y=\"43\" width=\"9\" height=\"5\" rx=\"2\" fill=\"var(--light)\"/><circle cx=\"16\" cy=\"68.2\" r=\"1.2\" fill=\"#2B2622\"/><circle cx=\"50\" cy=\"68.2\" r=\"1.2\" fill=\"#2B2622\"/></svg>";
const $ = id => document.getElementById(id);
const names = {Y:'小黄',V:'紫薯',C:'薄荷',W:'奶盖',K:'墨墨',B:'蓝莓',G:'果果',O:'橙子',L:'雾雾',R:'莓莓',P:'桃桃'};
const STORAGE = 'catshop-desk-f-v1';
const CLASSIC_STORAGE = 'catshop-desk-c-v2';
const LEGACY_STORAGE = 'catshop-desk-b-v1';
let currentLevel=0,campaign=null,audio=null,haptic=null,collectionEpoch=0,lastCharacterTick=0,lastCatGesture=-Infinity,lastApronTick=0;
const board = $('board'), desk = document.querySelector('.desk'), scene = document.querySelector('.scene');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const copy = value => JSON.parse(JSON.stringify(value));
const gridFor = level => level.rows.map(row => [...row].map(c => c === '.' ? null : c));
let engine = new GameEngine({grid:gridFor(LEVELS[0]),lanes:4,slots:5,maxCapacity:28,seed:7});
let elapsed=0, speed=1, vibration=true, history=[], noteDismissed=false, busy=false;
let visualSlots=[], animationEpoch=0, terminalShown=null, lastLogicStatus='playing';
let lastFrame=performance.now(), lastSave=lastFrame, lastCollect=lastFrame, frameTime=lastFrame;
let presentationPaused=false, pausedAt=0, modalKind='', returnFocus=null, geometryDirty=true;
const activeAnimations=new Set(), slotViews=[], queueButtons=[], celebratedEngines=new WeakSet();
const geometry={beads:[],slots:[],cell:7};
let compactMediaLists=null,compactHeightThreshold=null;
let fx;
const qaEvents=new URLSearchParams(location.search).get('qa')==='1'?[]:null;

// BEGIN CAMPAIGN_STATE
const campaignLevelMeta = new Map();
const campaignRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
const campaignIndex = index => Number.isInteger(index) && index >= 0 && index < 3 && index < LEVELS.length;
const campaignSeconds = value => Number.isFinite(value) && value >= 0;
const campaignCopy = value => JSON.parse(JSON.stringify(value));
const campaignDate = value => (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Date.parse(value))) || (Number.isFinite(value) && value >= 0 && Number.isFinite(new Date(value).getTime()));

function createCampaign() {
  return { version:2, currentLevel:0, settings:{speed:1,vibration:true,sound:false,volume:.35}, levels:{}, stickers:{}, noteDismissed:false };
}

function campaignMeta(index,legacy=false) {
  if(!campaignIndex(index))return null;
  const rules=legacy==='d'?'d':legacy?'c4':'e',key=index+(rules==='d'?3:rules==='c4'?6:0);
  if(!campaignLevelMeta.has(key)){
    const grid=LEVELS[index].rows.map(row=>[...row].map(color=>color==='.'?null:color));
    const options={lanes:4,slots:5,maxCapacity:28,seed:index+7};
    const original=rules==='d'?generatePreviousDQueues(grid,options):rules==='c4'?generateLegacyQueues(grid,options):new GameEngine({grid,...options});
    const queues=rules==='e'?original.state.queues:original.queues,cars=new Map();for(const lane of queues)for(const car of lane)cars.set(car.id,car);
    campaignLevelMeta.set(key,{grid,queues,cars,total:grid.flat().filter(c=>c!=null).length,solution:original.solution,legacy:rules!=='e',rules});
  }return campaignLevelMeta.get(key);
}

function campaignSnapshotValid(snapshot, index) {
  try {
    let meta=campaignMeta(index);
    if(!meta||!campaignRecord(snapshot)||snapshot.version!==1||!campaignRecord(snapshot.config)||!campaignRecord(snapshot.state))return false;
    const config=snapshot.config,s=snapshot.state;
    if(config.lanes!==4||config.slots!==5||config.maxCapacity!==28||config.seed!==index+7)return false;
    if(!Number.isInteger(snapshot.cursor)||snapshot.cursor<0||snapshot.cursor>=5)return false;
    if(!Array.isArray(snapshot.solution))return false;
    if(snapshot.solution.length!==meta.solution.length||snapshot.solution.some((lane,i)=>lane!==meta.solution[i])){meta=[campaignMeta(index,'d'),campaignMeta(index,true)].find(candidate=>snapshot.solution.length===candidate.solution.length&&!snapshot.solution.some((lane,i)=>lane!==candidate.solution[i]));if(!meta)return false;}
    if(!Array.isArray(s.grid)||s.grid.length!==meta.grid.length)return false;
    const beads=new Map();let remaining=0;
    for(let y=0;y<meta.grid.length;y++) {
      if(!Array.isArray(s.grid[y])||s.grid[y].length!==meta.grid[y].length)return false;
      for(let x=0;x<meta.grid[y].length;x++) {
        const color=s.grid[y][x];
        if(color!==null&&color!==meta.grid[y][x])return false;
        if(color!==null){remaining++;beads.set(color,(beads.get(color)||0)+1);}
      }
    }
    if(s.total!==meta.total||s.remaining!==remaining||s.collected!==meta.total-remaining)return false;
    if(!Number.isInteger(s.moves)||s.moves<0||s.moves>meta.cars.size||!Number.isInteger(s.rescued)||s.rescued<0)return false;
    if(!Array.isArray(s.queues)||s.queues.length!==4||!Array.isArray(s.slots)||s.slots.length!==5)return false;
    const seen=new Set(),quotas=new Map();
    function checkCar(car, queued) {
      if(!campaignRecord(car)||typeof car.id!=='string'||seen.has(car.id))return false;
      const original=meta.cars.get(car.id);
      if(!original||car.color!==original.color||car.capacity!==original.capacity||car.order!==original.order)return false;
      if(!Number.isInteger(car.remaining)||car.remaining<1||car.remaining>car.capacity||(queued&&car.remaining!==car.capacity))return false;
      seen.add(car.id);quotas.set(car.color,(quotas.get(car.color)||0)+car.remaining);return true;
    }
    let queuedCount=0,active=0;
    for(let lane=0;lane<4;lane++) {
      const queue=s.queues[lane],original=meta.queues[lane];
      if(!Array.isArray(queue)||queue.length>original.length)return false;
      const offset=original.length-queue.length;
      for(let i=0;i<queue.length;i++)if(queue[i]?.id!==original[offset+i].id||!checkCar(queue[i],true))return false;
      queuedCount+=queue.length;
    }
    for(const car of s.slots)if(car!==null){if(!checkCar(car,false))return false;active++;}
    if(s.moves!==meta.cars.size-queuedCount||s.rescued>s.moves-active)return false;
    for(const color of new Set([...beads.keys(),...quotas.keys()]))if((beads.get(color)||0)!==(quotas.get(color)||0))return false;
    const exposed=new Set(walkable(s.grid).map(b=>b.color)),canCollect=s.slots.some(car=>car&&exposed.has(car.color));
    const status=!remaining?'won':active===5&&!canCollect?'lost':!active&&!queuedCount?'lost':'playing';
    if(s.status===status)return true;
    // C.4 saves are validated against their exact original queues; restore then
    // re-evaluates their old bottom-only loss using D's connected-gap rule.
    if(meta.rules==='c4'){const oldColors=new Set();for(let x=0;x<s.grid[0].length;x++)for(let y=s.grid.length-1;y>=0;y--)if(s.grid[y][x]!==null){oldColors.add(s.grid[y][x]);break;}
      const oldCan=s.slots.some(car=>car&&oldColors.has(car.color)),oldStatus=!remaining?'won':active===5&&!oldCan?'lost':!active&&!queuedCount?'lost':'playing';return s.status===oldStatus;}
    return false;
  } catch { return false; }
}

function campaignStatsValid(stats,index) {
  const meta=campaignMeta(index);
  return !!meta&&campaignRecord(stats)&&stats.beads===meta.total&&Number.isInteger(stats.moves)&&stats.moves>0&&stats.moves<=Math.max(meta.cars.size,campaignMeta(index,true).cars.size)&&campaignSeconds(stats.elapsed);
}

function normalizeCampaignSticker(sticker,index) {
  if(!campaignIndex(index)||!campaignRecord(sticker)||sticker.completed!==true)return null;
  // Collection flags are durable progress, not conditional on optional score/date metadata.
  const result={completed:true,pasted:sticker.pasted===true};
  if(campaignStatsValid(sticker.stats,index))result.stats={beads:sticker.stats.beads,moves:sticker.stats.moves,elapsed:sticker.stats.elapsed};
  if(campaignDate(sticker.earnedAt))result.earnedAt=sticker.earnedAt;
  return result;
}

function normalizeCampaign(saved, legacyB) {
  const result=createCampaign(),isV2=campaignRecord(saved)&&saved.version===2;
  const source=isV2?saved:campaignRecord(legacyB)?legacyB:null;
  if(!source)return result;
  const settings=isV2?(campaignRecord(source.settings)?source.settings:{}):source;
  result.settings={
    speed:settings.speed===1||settings.speed===2?settings.speed:1,
    vibration:typeof settings.vibration==='boolean'?settings.vibration:true,
    sound:typeof settings.sound==='boolean'?settings.sound:false,
    volume:Number.isFinite(settings.volume)&&settings.volume>=0&&settings.volume<=1?settings.volume:.35,
  };
  result.currentLevel=isV2&&campaignIndex(source.currentLevel)?source.currentLevel:0;
  result.noteDismissed=typeof source.noteDismissed==='boolean'?source.noteDismissed:false;
  for(let index=0;index<3;index++) {
    const entry=isV2?source.levels?.[index]:index===0?source:null;
    if(!campaignRecord(entry)||!campaignSnapshotValid(entry.snapshot,index))continue;
    const history=Array.isArray(entry.history)?entry.history.slice(-40).filter(snapshot=>campaignSnapshotValid(snapshot,index)):[];
    result.levels[index]={snapshot:campaignCopy(entry.snapshot),elapsed:campaignSeconds(entry.elapsed)?entry.elapsed:0,history:history.map(campaignCopy)};
  }
  if(isV2)for(let index=0;index<3;index++) {
    const sticker=normalizeCampaignSticker(source.stickers?.[index],index);
    if(sticker)result.stickers[index]=sticker;
  }
  return result;
}

function mergeCampaignStickers(campaign,saved) {
  if(!campaignRecord(saved)||saved.version!==2)return campaign;
  const stickers={...campaign.stickers};
  for(let index=0;index<3;index++){
    const incoming=normalizeCampaignSticker(saved.stickers?.[index],index);
    if(!incoming)continue;
    const current=normalizeCampaignSticker(stickers[index],index);
    // A stale tab may save its board, but cannot undo a sticker pasted in another tab.
    stickers[index]=current?{...incoming,...current,pasted:current.pasted||incoming.pasted}:incoming;
  }
  return {...campaign,stickers};
}

function captureCampaign(campaign,index,engine,elapsed,history) {
  if(!campaignIndex(index)||!campaignSeconds(elapsed))return campaign;
  let snapshot;try{snapshot=engine.snapshot();}catch{return campaign;}
  if(!campaignSnapshotValid(snapshot,index))return campaign;
  const recent=Array.isArray(history)?history.slice(-40).filter(item=>campaignSnapshotValid(item,index)):[];
  return {...campaign,currentLevel:index,levels:{...campaign.levels,[index]:{snapshot,elapsed,history:recent}}};
}

function awardCampaignSticker(campaign,index,stats,earnedAt) {
  if(!campaignIndex(index)||!campaignStatsValid(stats,index)||!campaignDate(earnedAt))return campaign;
  const previous=campaign.stickers[index];
  const best=previous&&campaignStatsValid(previous.stats,index)
    ?{beads:stats.beads,moves:Math.min(previous.stats.moves,stats.moves),elapsed:Math.min(previous.stats.elapsed,stats.elapsed)}
    :{beads:stats.beads,moves:stats.moves,elapsed:stats.elapsed};
  if(previous?.completed&&previous.stats?.moves===best.moves&&previous.stats?.elapsed===best.elapsed)return campaign;
  const sticker={completed:true,pasted:previous?.pasted===true,stats:best,earnedAt:previous&&campaignDate(previous.earnedAt)?previous.earnedAt:earnedAt};
  return {...campaign,stickers:{...campaign.stickers,[index]:sticker}};
}

function pasteCampaignSticker(campaign,index) {
  if(!campaignIndex(index)||campaign.stickers[index]?.completed!==true||campaign.stickers[index].pasted)return campaign;
  return {...campaign,stickers:{...campaign.stickers,[index]:{...campaign.stickers[index],pasted:true}}};
}
// END CAMPAIGN_STATE
// BEGIN INCREMENTAL BOARD
// Two cached poses per color. Static people and reachability are rasterized only on deltas.
let activeBoardIndex=0,originalGrid=LEVELS[0].rows;
const boardRows=originalGrid.length,boardColumns=originalGrid[0].length;
const baseW=boardColumns*10,baseH=boardRows*10;
const prevGrid=Array.from({length:boardRows},()=>Array(boardColumns));
const frontierRows=new Int16Array(boardColumns).fill(-1);
const frontierMask=Array.from({length:boardRows},()=>new Uint8Array(boardColumns));
let boardBuilt=false,boardAccessibleLabel=null,boardCanvas,boardContext,boardCache,cacheContext,spriteAtlas;
let boardPixelWidth=0,boardPixelHeight=0,spriteCell=0;
const spriteIndices=new Map();
function beadRoundRect(ctx,x,y,w,h,r){
  ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();
}
// Visual-only tones keep the original color IDs, level rows and car quotas.
const PERSON_TONES={
  '#29263F':['#252230','#514958','#17141E'],'#FFF5E5':['#FFFDF5','#FFFFFF','#D9CEBA'],
  '#F581CD':['#F24BB8','#FF8BD7','#C8268C'],'#9D6AE9':['#9344EC','#BD81FF','#6B26BA'],
  '#48D5E3':['#19CFE5','#79F1F8','#089EBB'],'#FFD95F':['#FFDC2F','#FFF287','#D9A912'],
  '#4E8BEA':['#1687EF','#70BCFF','#0860BE'],'#91D878':['#4ACA39','#A1EE7D','#259B29'],
  '#FFAD62':['#FF9928','#FFD076','#D56C12'],'#C4C6EE':['#A4A8F5','#D7DAFF','#797DCC'],
  '#FA6F82':['#F3435A','#FF9196','#C82238']
};
function personTone(p){const t=PERSON_TONES[p.hex];return t?{hex:t[0],light:t[1],dark:t[2]}:p;}
function drawPersonSprite(ctx,p,pose,walking=false,direction='down'){
  p=personTone(p);ctx.lineCap='round';ctx.lineJoin='round';
  if(!walking){
    // A packed crowd is seen from behind: the broad colored head and coat
    // form the picture. Feet/shoulders are hints, not white holes in the art.
    ctx.fillStyle=p.dark;beadRoundRect(ctx,.08,.32,9.84,9.5,1.05);ctx.fill();
    ctx.fillStyle=p.hex;beadRoundRect(ctx,.08,.08,9.84,9.5,1.05);ctx.fill();
    ctx.strokeStyle=p.dark;ctx.lineWidth=.23;beadRoundRect(ctx,.2,.2,9.6,9.2,1);ctx.stroke();
    ctx.strokeStyle=p.light;ctx.lineWidth=.4;ctx.beginPath();ctx.moveTo(1.35,.7);ctx.lineTo(8.2,.7);ctx.stroke();
    ctx.globalAlpha=.3;ctx.strokeStyle=p.dark;ctx.lineWidth=.28;ctx.beginPath();ctx.moveTo(1.1,6.2);ctx.lineTo(8.9,6.2);ctx.stroke();ctx.globalAlpha=1;
    ctx.fillStyle=p.hex;ctx.fillRect(1.7,8.7,2.4,1.25);ctx.fillRect(5.9,8.7,2.4,1.25);
    ctx.strokeStyle=p.dark;ctx.lineWidth=.25;ctx.beginPath();ctx.moveTo(1.4,7.05);ctx.lineTo(1.05,8.55);ctx.moveTo(8.6,7.05);ctx.lineTo(8.95,8.55);ctx.stroke();
    return;
  }
  ctx.globalAlpha=.24;ctx.fillStyle=p.dark;ctx.beginPath();ctx.ellipse(5,9.5,3.65,.45,0,0,Math.PI*2);ctx.fill();ctx.globalAlpha=1;
  const side=direction==='right',back=direction==='up';
  ctx.strokeStyle=p.dark;ctx.lineWidth=1.45;ctx.beginPath();
  ctx.moveTo(3.9,7.3);ctx.lineTo(side?(pose?6.8:2.9):(pose?2.95:4),pose?9.15:8.55);
  ctx.moveTo(6.1,7.3);ctx.lineTo(side?(pose?3.2:7.2):(pose?6:7.05),pose?8.55:9.15);ctx.stroke();
  ctx.strokeStyle=p.hex;ctx.lineWidth=1.15;ctx.beginPath();ctx.moveTo(2.8,5.4);ctx.lineTo(pose?1.1:1.5,pose?5.1:7.4);ctx.moveTo(7.2,5.4);ctx.lineTo(pose?8.7:8.4,pose?7.5:5.9);ctx.stroke();
  ctx.fillStyle=p.dark;beadRoundRect(ctx,side?2.7:2.1,4.9,side?4.9:5.8,3.2,.8);ctx.fill();
  ctx.fillStyle=p.hex;beadRoundRect(ctx,side?2.7:2.1,4.65,side?4.9:5.8,3.2,.8);ctx.fill();
  ctx.strokeStyle=p.light;ctx.lineWidth=.8;beadRoundRect(ctx,side?2.2:1.65,.25,side?6.1:6.7,5.15,1.65);ctx.fill();ctx.stroke();ctx.strokeStyle=p.dark;ctx.lineWidth=.4;ctx.stroke();
  ctx.strokeStyle=p.light;ctx.lineWidth=.55;ctx.beginPath();ctx.moveTo(side?3.1:2.8,.95);ctx.lineTo(6.4,.95);ctx.stroke();
  if(back){
    ctx.fillStyle=p.dark;beadRoundRect(ctx,3.35,5.1,3.3,2.55,.5);ctx.fill();ctx.fillStyle=p.light;ctx.fillRect(3.8,5.65,2.4,.35);
    ctx.strokeStyle=p.dark;ctx.lineWidth=.35;ctx.beginPath();ctx.moveTo(3,4.55);ctx.lineTo(7,4.55);ctx.stroke();
  }else if(side){
    ctx.fillStyle=p.dark;beadRoundRect(ctx,1.45,5.1,1.55,2.35,.4);ctx.fill();
    ctx.fillStyle='#FFF8E9';ctx.beginPath();ctx.arc(7.15,2.8,.38,0,Math.PI*2);ctx.fill();ctx.fillStyle=p.dark;ctx.beginPath();ctx.arc(7.3,2.8,.18,0,Math.PI*2);ctx.fill();
  }else{
    ctx.fillStyle='#FFF8E9';ctx.beginPath();ctx.arc(3.8,2.8,.34,0,Math.PI*2);ctx.arc(6.2,2.8,.34,0,Math.PI*2);ctx.fill();
    ctx.fillStyle=p.dark;ctx.beginPath();ctx.arc(3.85,2.8,.15,0,Math.PI*2);ctx.arc(6.15,2.8,.15,0,Math.PI*2);ctx.fill();
    ctx.strokeStyle=p.dark;ctx.lineWidth=.28;ctx.beginPath();ctx.moveTo(4.55,3.7);ctx.lineTo(5.45,3.7);ctx.stroke();
  }
}

function buildBoard(){
  if(boardBuilt)return;boardCanvas=board.querySelector('canvas');const doc=board.ownerDocument||document;
  boardCache=doc.createElement('canvas');spriteAtlas=doc.createElement('canvas');
  boardContext=boardCanvas.getContext('2d');cacheContext=boardCache.getContext('2d');boardBuilt=true;resizeBoard(baseW,baseH,1);
}
function resizeBoard(width,height,dpr=1){
  const ratio=Math.max(1,Math.min(Number(dpr)||1,2)),w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
  if(w===boardPixelWidth&&h===boardPixelHeight)return false;boardPixelWidth=w;boardPixelHeight=h;
  boardCanvas.width=boardCache.width=w;boardCanvas.height=boardCache.height=h;spriteCell=Math.max(10,Math.ceil(10*w/baseW));
  const colors=Object.keys(PALETTE);spriteAtlas.width=colors.length*spriteCell*2;spriteAtlas.height=spriteCell*5;const ctx=spriteAtlas.getContext('2d');spriteIndices.clear();
  colors.forEach((color,index)=>{spriteIndices.set(color,index);for(let row=0;row<5;row++)for(let pose=0;pose<2;pose++){ctx.save();ctx.translate((index*2+pose)*spriteCell,row*spriteCell);ctx.scale(spriteCell/10,spriteCell/10);drawPersonSprite(ctx,PALETTE[color],pose,row>=2,row===3?'right':row===4?'up':'down');if(row===1){ctx.strokeStyle=personTone(PALETTE[color]).light;ctx.lineWidth=.65;ctx.beginPath();ctx.moveTo(3.4,8.8);ctx.lineTo(5,9.5);ctx.lineTo(6.6,8.8);ctx.stroke();ctx.fillStyle=personTone(PALETTE[color]).dark;ctx.fillRect(1.7,9.2,2.4,.75);ctx.fillStyle=personTone(PALETTE[color]).light;ctx.fillRect(.4,6.6,.65,1);}ctx.restore();}});
  boardContext.imageSmoothingEnabled=false;cacheContext.imageSmoothingEnabled=false;cacheContext.setTransform(w/baseW,0,0,h/baseH,0,0);for(const row of prevGrid)row.fill(undefined);for(const row of frontierMask)row.fill(0);frontierRows.fill(-1);
  syncBoard(engine.state.grid);return true;
}
function getBoardLevel(){return activeBoardIndex;}
function setBoardLevel(index){
  if(!Number.isInteger(index)||index<0||index>=LEVELS.length)throw new RangeError('invalid board level index');
  const rows=LEVELS[index].rows;if(rows.length!==boardRows||rows.some(row=>row.length!==boardColumns))throw new RangeError('board levels must use the same grid dimensions');
  const changed=index!==activeBoardIndex;activeBoardIndex=index;originalGrid=rows;
  if(!boardBuilt){buildBoard();return index;}
  if(changed){for(const row of prevGrid)row.fill(undefined);for(const row of frontierMask)row.fill(0);frontierRows.fill(-1);boardAccessibleLabel=null;}
  syncBoard(engine.state.grid);return index;
}
function updateBoardLabel(){
  const label=LEVELS[activeBoardIndex].name+'小人盘，还剩'+engine.state.remaining+'人。与底边连通的空隙旁，同色小人会走出上车。';
  if(label===boardAccessibleLabel)return;boardAccessibleLabel=label;board.setAttribute('aria-label',label);
}
function paintBoardColumn(x,grid){
  const ctx=cacheContext;ctx.clearRect(x*10,0,10,baseH);
  for(let y=0;y<boardRows;y++){
    const color=grid[y][x];if(color==null)continue;ctx.globalAlpha=1;
    ctx.drawImage(spriteAtlas,spriteIndices.get(color)*2*spriteCell,frontierMask[y][x]?spriteCell:0,spriteCell,spriteCell,x*10,y*10,10,10);
  }ctx.globalAlpha=1;
}
function presentBoardColumn(x){
  const left=Math.floor(x*boardPixelWidth/boardColumns),right=Math.ceil((x+1)*boardPixelWidth/boardColumns),width=right-left;
  boardContext.clearRect(left,0,width,boardPixelHeight);boardContext.drawImage(boardCache,left,0,width,boardPixelHeight,left,0,width,boardPixelHeight);
}
function syncBoard(grid,removed=null){
  if(!boardBuilt){buildBoard();return;}
  for(const bead of removed||[])if(!Number.isInteger(bead.x)||bead.x<0||bead.x>=boardColumns)throw new RangeError('board delta has an invalid column');
  if(removed?.length===0)return;
  const reachable=(grid===engine.state.grid&&engine.frontier)?engine.frontier:walkable(grid),next=new Set(reachable.map(b=>b.y*boardColumns+b.x)),dirty=[];
  // A hole can expose a neighbour in another column. Compare small masks, repaint only changed columns.
  for(let x=0;x<boardColumns;x++){
    let changed=false,lowest=-1;
    for(let y=0;y<boardRows;y++){
      const alive=grid[y][x]!=null,ready=next.has(y*boardColumns+x)?1:0;
      if(alive&&grid[y][x]!==originalGrid[y][x])throw new RangeError('board grid differs from the original level');
      if(ready)lowest=y;if(prevGrid[y][x]!==alive||frontierMask[y][x]!==ready)changed=true;
      prevGrid[y][x]=alive;frontierMask[y][x]=ready;
    }frontierRows[x]=lowest;if(changed){paintBoardColumn(x,grid);dirty.push(x);}
  }
  if(dirty.length===boardColumns){boardContext.clearRect(0,0,boardPixelWidth,boardPixelHeight);boardContext.drawImage(boardCache,0,0);}else for(const x of dirty)presentBoardColumn(x);
  if(removed==null)updateBoardLabel();
}
// END INCREMENTAL BOARD
// BEGIN PARTICLE_LAYER
/** Small, deterministic crowd. Every frame only blits cached poses. */
class ParticleLayer {
  constructor(canvas,{onArrival=()=>{},reducedMotion=false,max=4}={}){
    this.canvas=canvas;this.onArrival=typeof onArrival==='function'?onArrival:()=>{};
    this.reducedMotion=!!reducedMotion;this.max=max;this.particles=[];this.impacts=[];
    this.width=this.height=0;this.dpr=1;this.surfaceReady=false;this.surfaceDirty=false;this.paused=false;this.pausedAt=0;this.serial=0;this.epoch=0;
    this.directionRows={down:2,right:3,left:3,up:4};this.doorReservations=new Map();
    try{this.ctx=canvas?.getContext?.('2d',{alpha:true})||null;}catch{this.ctx=null;}
  }
  get count(){return this.particles.length;}
  resize(width,height,dpr=1){
    const nextWidth=Math.max(0,Number(width)||0),nextHeight=Math.max(0,Number(height)||0),nextDpr=Number.isFinite(dpr)&&dpr>0?Math.min(dpr,2):1;
    if(this.surfaceReady&&nextWidth===this.width&&nextHeight===this.height&&nextDpr===this.dpr)return false;
    this.width=nextWidth;this.height=nextHeight;this.dpr=nextDpr;
    if(this.canvas){this.canvas.width=Math.round(this.width*this.dpr);this.canvas.height=Math.round(this.height*this.dpr);}
    this.ctx?.setTransform?.(this.dpr,0,0,this.dpr,0,0);if(this.ctx)this.ctx.imageSmoothingEnabled=false;
    this.surfaceReady=true;this.surfaceDirty=false;return true;
  }
  _heading(a,b){return Math.abs(b.x-a.x)>=Math.abs(b.y-a.y)?(b.x>=a.x?'right':'left'):(b.y>=a.y?'down':'up');}
  _route(p){
    const source=p.route?.length?p.route:[{x:p.fromX,y:p.fromY},{x:p.toX,y:p.toY}],points=[];
    for(const value of source){
      if(!value||!Number.isFinite(value.x)||!Number.isFinite(value.y))continue;
      const point={x:value.x,y:value.y},previous=points.at(-1);
      if(previous&&previous.x===point.x&&previous.y===point.y)continue;
      // Grid paths are already orthogonal. This also gives the desk approach
      // an explicit elbow if an older save/renderer supplied a diagonal.
      if(previous&&previous.x!==point.x&&previous.y!==point.y)points.push({x:previous.x,y:point.y});
      points.push(point);
    }
    if(!points.length)points.push({x:p.fromX,y:p.fromY});
    if(points.length===1)points.push({x:p.toX,y:p.toY});
    const compact=[points[0]];
    for(let i=1;i<points.length;i++){
      const point=points[i],last=compact.at(-1),before=compact.at(-2);
      if(before&&this._heading(before,last)===this._heading(last,point))compact[compact.length-1]=point;
      else compact.push(point);
    }
    return compact;
  }
  _prepare(p){
    const route=this._route(p),segments=[];let length=0;
    for(let i=1;i<route.length;i++){
      const from=route[i-1],to=route[i],distance=Math.hypot(to.x-from.x,to.y-from.y);if(!distance)continue;
      segments.push({from,to,length:distance,start:length,end:length+distance,heading:this._heading(from,to)});length+=distance;
    }
    const final=segments.at(-1),boardDistance=Math.min(p.size*.48,final?.length||0),walkLength=Math.max(0,length-boardDistance);
    const startMs=Math.min(80,p.duration*.09),boardMs=p.cohort?Math.min(110,p.duration*.12):Math.min(150,p.duration*.15),doorMs=Math.min(70,p.duration*.07),walkMs=Math.max(1,p.duration-startMs-boardMs-doorMs)+(p.flowDelay||0);
    // A cohort eases its pace along the whole route instead of stacking twenty
    // people at one capped waiting point and then sprinting through the door.
    const queueSetback=p.cohort?Math.min(walkLength*.08,p.size*.22*(p.queueIndex%3)):Math.min(walkLength*.24,p.size*.85*p.queueIndex),stagingDistance=Math.max(0,walkLength-queueSetback);
    const turns=segments.slice(0,-1).filter(s=>s.end<stagingDistance-.001),turnMs=Math.min(42,walkMs*.24/Math.max(1,turns.length));
    const moveMs=Math.max(1,walkMs-turnMs*turns.length),timeline=[];let clock=0;
    for(const [index,segment]of segments.entries()){
      if(segment.start>=stagingDistance)break;
      const end=Math.min(stagingDistance,segment.end),part=end-segment.start;
      const duration=stagingDistance?moveMs*part/stagingDistance:0;
      timeline.push({kind:'walk',at:clock,end:clock+duration,startDistance:segment.start,endDistance:end,heading:segment.heading});clock+=duration;
      if(segment.end<stagingDistance-.001&&index+1<segments.length){timeline.push({kind:'turn',at:clock,end:clock+turnMs,distance:segment.end,from:segment.heading,to:segments[index+1].heading});clock+=turnMs;}
    }
    p.motion={source:p.route,segments,length,walkLength,stagingDistance,startMs,walkMs,doorMs,boardMs,timeline,
      approachMs:Math.min(140,Math.max(0,queueSetback/(Math.max(1,walkLength)/walkMs))),queueSetback,stride:Math.max(p.size*.95,(stagingDistance/Math.max(1,moveMs))*(p.gaitMs||150))};
    p.routeLength=length;
  }
  add(data){
    const requested=Number.isFinite(data.t)?data.t:0,duration=this.reducedMotion?0:Math.max(0,Number.isFinite(data.duration)?data.duration:1000);
    if((duration>0||this.paused)&&this.particles.length>=Math.max(1,Math.floor(this.max)||4))return{accepted:false,reason:'capacity'};
    const t=this.paused?this.pausedAt:requested,key=String(data.carId??('slot-'+data.slot));
    const ahead=this.particles.filter(person=>person.carKey===key&&!person.arrived).length;
    const p={...data,id:++this.serial,fromX:Number(data.fromX)||0,fromY:Number(data.fromY)||0,toX:Number(data.toX)||0,toY:Number(data.toY)||0,
      color:typeof data.color==='string'?data.color:'#48D5E3',size:Math.max(1,Number(data.size)||10),t,duration,carKey:key,queueIndex:ahead,arrived:false};
    this._prepare(p);
    const boardBase=t+duration-p.motion.boardMs,previous=this.doorReservations.get(key)??-Infinity;
    const headway=p.cohort?(data.boardGap||65):Math.min(130,Math.max(70,p.motion.boardMs));
    p.boardingAt=duration?Math.max(boardBase,previous+headway):t;
    p.queueDelay=duration?Math.max(0,p.boardingAt-boardBase):0;p.totalDuration=duration+p.queueDelay;
    if(p.cohort){p.flowDelay=p.queueDelay;p.queueDelay=0;this._prepare(p);}
    if(duration)this.doorReservations.set(key,p.boardingAt);
    const instant=!duration&&!this.paused;
    if(instant)this._arrive(p,t);else this.particles.push(p);
    return{accepted:true,id:p.id,instant};
  }
  setReducedMotion(enabled,now){
    enabled=!!enabled;if(enabled===this.reducedMotion)return enabled;
    this.reducedMotion=enabled;
    if(enabled){
      // Keep the original arrival callbacks and cancellation epoch. Paused
      // scenes settle only after resume, never inside an OS preference event.
      for(const p of this.particles){p.totalDuration=0;p.reducedAt=Number.isFinite(now)?now:p.t;}
      this.doorReservations.clear();this.impacts=[];this.surfaceDirty=!!this.ctx;
    }
    return enabled;
  }
  setPaused(paused,now){
    paused=!!paused;if(paused===this.paused)return;
    if(paused){this.paused=true;this.pausedAt=now;return;}
    const offset=Math.max(0,now-this.pausedAt);
    for(const p of this.particles){p.t+=offset;p.boardingAt+=offset;}
    for(const impact of this.impacts)impact.t+=offset;
    for(const [key,time]of this.doorReservations)this.doorReservations.set(key,time+offset);
    this.paused=false;
  }
  clear(){
    this.epoch++;this.particles=[];this.impacts=[];this.doorReservations.clear();
    this.ctx?.clearRect?.(0,0,this.width,this.height);this.surfaceDirty=false;
  }
  _arrive(p,now){
    if(p.arrived)return;p.arrived=true;
    if(!this.reducedMotion&&this.ctx){this.impacts.push({x:p.toX,y:p.toY,color:p.color,t:now});if(this.impacts.length>12)this.impacts.shift();}
    this.onArrival(p);
  }
  _atDistance(p,distance){
    const segments=p.motion.segments;
    if(!segments.length)return{x:p.toX,y:p.toY,heading:'down'};
    for(const s of segments)if(distance<=s.end||s===segments.at(-1)){
      const u=Math.max(0,Math.min(1,(distance-s.start)/s.length));return{x:s.from.x+(s.to.x-s.from.x)*u,y:s.from.y+(s.to.y-s.from.y)*u,heading:s.heading};
    }
    return{x:p.toX,y:p.toY,heading:'down'};
  }
  _sample(p,age){
    if(p.motion.source!==p.route)this._prepare(p);
    const m=p.motion,smooth=u=>u*u*(3-2*u),elapsed=Math.max(0,age);
    let distance=0,stage='start',phase=0,turnFrom=null,turnTo=null,turnBlend=0;
    if(elapsed<m.startMs){phase=m.startMs?elapsed/m.startMs:1;}
    else if(elapsed<m.startMs+m.walkMs){
      const time=elapsed-m.startMs;stage='walk';
      for(const segment of m.timeline){if(time<=segment.end||segment===m.timeline.at(-1)){
        phase=Math.max(0,Math.min(1,(time-segment.at)/Math.max(.001,segment.end-segment.at)));
        if(segment.kind==='turn'){distance=segment.distance;stage='turn';turnFrom=segment.from;turnTo=segment.to;turnBlend=smooth(phase);}
        else distance=segment.startDistance+(segment.endDistance-segment.startDistance)*phase;break;
      }}
    }else{
      const doorTime=elapsed-m.startMs-m.walkMs,queueMs=m.doorMs+p.queueDelay,hold=Math.max(0,queueMs-m.approachMs);
      if(doorTime<hold){stage='queue';phase=hold?doorTime/hold:1;distance=m.stagingDistance;}
      else if(doorTime<queueMs){stage='approach';phase=(doorTime-hold)/Math.max(.001,queueMs-hold);distance=m.stagingDistance+(m.walkLength-m.stagingDistance)*smooth(phase);}
      else{stage='board';phase=Math.max(0,Math.min(1,(doorTime-queueMs)/Math.max(.001,m.boardMs)));distance=m.walkLength+(m.length-m.walkLength)*smooth(phase);}
    }
    const point=this._atDistance(p,distance),stride=m.stride,gait=distance/stride+(p.id%2)*.5;
    const moving=stage==='walk'||stage==='approach',pose=moving?Math.floor(gait)%2:stage==='board'&&phase<.58?1:0;
    const bob=moving?Math.abs(Math.sin(gait*Math.PI))*.72:stage==='board'?Math.sin(phase*Math.PI)*2.1:stage==='start'?-Math.sin(phase*Math.PI)*.6:0;
    const crowd=Number.isFinite(p.boardBottom)?Math.max(.5,Math.min(1,(p.cellSize||p.size)/p.size)):1,emerge=Number.isFinite(p.boardBottom)?smooth(Math.max(0,Math.min(1,(point.y-p.boardBottom)/(Math.max(1,p.cellSize||10)*1.5)))):1;
    return{...point,distance,stage,phase,pose,bob,turnFrom,turnTo,turnBlend,
      scale:(stage==='start'?.86+.14*smooth(phase):stage==='board'?1-.63*smooth(phase):1)*(crowd+(1-crowd)*emerge),
      opacity:stage==='board'&&phase>.78?1-(phase-.78)/.22:1,
      lean:moving?Math.sin(gait*Math.PI)*.035:stage==='turn'?Math.sin(phase*Math.PI)*.045:stage==='board'?.04*Math.sin(phase*Math.PI):0};
  }
  _point(p,u){const sample=this._sample(p,Math.max(0,Math.min(1,u))*p.totalDuration);return{x:sample.x,y:sample.y};}
  _drawSprite(p,sample,heading,alpha){
    const ctx=this.ctx,cell=this.spriteCell,index=this.spriteIndices.get(p.paletteColor),row=this.directionRows[heading]??2;
    ctx.save();ctx.translate(sample.x,sample.y-sample.bob);ctx.rotate(sample.lean);
    ctx.scale((heading==='left'?-1:1)*sample.scale,sample.scale);ctx.globalAlpha=sample.opacity*alpha;
    ctx.drawImage(this.spriteAtlas,(index*2+sample.pose)*cell,row*cell,cell,cell,-p.size/2,-p.size/2,p.size,p.size);ctx.restore();
  }
  _drawParticle(p,age,prepared=null){
    const ctx=this.ctx;if(!ctx||this.reducedMotion)return;const sample=prepared||this._sample(p,age);p.presentation=sample;
    if(this.spriteAtlas&&this.spriteIndices?.has(p.paletteColor)){
      if(sample.stage==='turn'){
        this._drawSprite(p,sample,sample.turnFrom,1-sample.turnBlend);this._drawSprite(p,sample,sample.turnTo,sample.turnBlend);
      }else this._drawSprite(p,sample,sample.heading,1);
    }else{ctx.globalAlpha=sample.opacity;ctx.fillStyle=p.color;ctx.beginPath();ctx.ellipse(sample.x,sample.y-sample.bob,p.size*.25*sample.scale,p.size*.5*sample.scale,0,0,Math.PI*2);ctx.fill();}
    ctx.globalAlpha=1;this.surfaceDirty=true;
  }
  frame(now){
    const time=this.paused?this.pausedAt:now,epoch=this.epoch;
    if(!this.particles.length&&!this.impacts.length&&!this.surfaceDirty)return;
    this.ctx?.clearRect?.(0,0,this.width,this.height);this.surfaceDirty=false;
    const live=[],arrived=[];
    for(const p of this.particles){
      const age=Math.max(0,time-p.t);
      if(!this.paused&&age>=p.totalDuration)arrived.push(p);else live.push(p);
    }
    if(this.ctx&&!this.reducedMotion){
      for(const p of live)p.presentation=this._sample(p,Math.max(0,time-p.t));
      // Feet closer to the viewer are drawn last; head/shoulder overlaps then
      // read as a little crowd rather than people pasted over one another.
      const ordered=live.slice().sort((a,b)=>a.presentation.y-b.presentation.y||a.id-b.id);
      for(const p of ordered)this._drawParticle(p,Math.max(0,time-p.t),p.presentation);
    }
    this.particles=live;
    for(const p of arrived){if(epoch!==this.epoch)break;this._arrive(p,time);}
    if(epoch!==this.epoch)return;
    this.impacts=this.impacts.filter(impact=>time-impact.t<100);const ctx=this.ctx;if(!ctx||this.reducedMotion)return;
    for(const impact of this.impacts){
      const u=Math.max(0,(time-impact.t)/100),radius=4+2*u;
      ctx.globalAlpha=(1-u)*.65;ctx.strokeStyle=impact.color;ctx.lineWidth=1;
      ctx.beginPath();ctx.arc(impact.x,impact.y,radius,0,Math.PI*2);ctx.stroke();
      ctx.beginPath();ctx.moveTo(impact.x+radius+1,impact.y-3);ctx.lineTo(impact.x+radius+5,impact.y-3);
      ctx.moveTo(impact.x+radius+3,impact.y-5);ctx.lineTo(impact.x+radius+3,impact.y-1);ctx.stroke();
    }ctx.globalAlpha=1;if(this.impacts.length)this.surfaceDirty=true;
  }
}
// END PARTICLE_LAYER
// BEGIN HAPTIC_CUE
/** iOS audio/visual feedback companion; this is not system vibration. */
class HapticCue {
  constructor({enabled=true,ios=HapticCue.isIOS()}={}) {
    this.enabled=!!enabled;this.ios=!!ios;this.unlocked=false;
    this._context=null;this._gain=null;this._buffer=null;this._paused=false;
    this._voices=new Set();this._epoch=0;this._voiceLimit=4;
  }
  static isIOS(nav=globalThis.navigator) {
    return !!nav&&(/iPad|iPhone|iPod/i.test(nav.userAgent||'')||(nav.platform==='MacIntel'&&nav.maxTouchPoints>1));
  }
  async unlock() {
    if(!this.enabled||!this.ios||this._paused)return false;
    if(this.unlocked&&this._context?.state==='running')return true;
    // Call from pointer/touch/key activation. Missing activation APIs defer to
    // the browser policy; an existing authorized context can resume later.
    if(!this.unlocked&&globalThis.navigator?.userActivation?.isActive===false)return false;
    const epoch=this._epoch;let creating=false;
    try {
      if(!this._context){
        const Context=globalThis.AudioContext||globalThis.webkitAudioContext;
        if(typeof Context!=='function')return false;
        creating=true;this._context=new Context();this._gain=this._context.createGain();
        this._gain.gain.value=.08;this._gain.connect(this._context.destination);
        const rate=this._context.sampleRate||44100;
        this._buffer=this._context.createBuffer(1,Math.round(rate*.09),rate);
        HapticCue.fillPCM(this._buffer.getChannelData(0),rate);creating=false;
      }
      if(this._context.state==='closed')return false;
      if(this._context.state!=='running')await this._context.resume();
      if(epoch!==this._epoch||!this.enabled||this._paused){this._suspend();return false;}
      this.unlocked=this._context.state==='running';return this.unlocked;
    }catch{
      this.unlocked=false;this._stopVoices();this._suspend();
      if(creating){const context=this._context;this._context=this._gain=this._buffer=null;try{Promise.resolve(context?.close?.()).catch(()=>{});}catch{}}
      return false;
    }
  }
  setEnabled(enabled) {
    enabled=!!enabled;if(enabled===this.enabled)return enabled;
    this.enabled=enabled;this._epoch++;
    if(!enabled){this._stopVoices();this._suspend();}
    else if(this.unlocked&&!this._paused)void this.unlock();
    return enabled;
  }
  setPaused(paused) {
    paused=!!paused;if(paused===this._paused)return paused;
    this._paused=paused;this._epoch++;
    if(paused){this._stopVoices();this._suspend();}
    else if(this.enabled&&this.unlocked)void this.unlock();
    return paused;
  }
  play() {
    if(!this.enabled||!this.ios||this._paused||!this.unlocked||this._context?.state!=='running'||this._voices.size>=this._voiceLimit)return false;
    let source,voice;
    try{
      source=this._context.createBufferSource();source.buffer=this._buffer;source.connect(this._gain);
      voice={source};this._voices.add(voice);source.onended=()=>this._release(voice);
      source.start(this._context.currentTime);return true;
    }catch{if(voice)this._stopVoice(voice);else{try{source?.disconnect();}catch{}}return false;}
  }
  _suspend(){if(!this._context||this._context.state==='closed')return;try{Promise.resolve(this._context.suspend()).catch(()=>{});}catch{}}
  _release(voice){if(!this._voices.delete(voice))return;voice.source.onended=null;try{voice.source.disconnect();}catch{}}
  _stopVoice(voice){voice.source.onended=null;try{voice.source.stop();}catch{}this._release(voice);}
  _stopVoices(){for(const voice of [...this._voices])this._stopVoice(voice);}
  static fillPCM(data,rate){
    for(let i=0;i<data.length;i++){
      const envelope=Math.sin(Math.PI*i/Math.max(1,data.length-1))**2;
      data[i]=.5*Math.sin(2*Math.PI*50*i/rate)*envelope;
    }
    if(data.length){data[0]=0;data[data.length-1]=0;}
  }
}
// END HAPTIC_CUE

// BEGIN DESK_AUDIO
/** Quiet procedural PCM: wooden resonances, paper/noise and a small music box. */
class DeskAudio {
  constructor({ enabled = false, volume = .35 } = {}) {
    this.enabled = !!enabled;
    this.volume = DeskAudio.clamp(volume, .35);
    this.unlocked = false;
    this._context = null;
    this._master = null;
    this._damping = null;
    this._paused = false;
    this._voices = new Set();
    this._buffers = new Map();
    this._voiceLimit = 6;
  }

  static clamp(value, fallback = 0) {
    const number = Number(value);
    return Number.isNaN(number) ? fallback : Math.max(0, Math.min(1, number));
  }

  async unlock() {
    if (!this.enabled || this._paused) return false;
    if (this._context?.state === 'running' && this.unlocked) return true;
    // Where available, enforce the browser's real transient user activation.
    // Older engines without this API still enforce their AudioContext policy.
    if (globalThis.navigator?.userActivation?.isActive === false) return false;
    let creatingGraph = false;
    try {
      if (!this._context) {
        const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (typeof Context !== 'function') return false;
        creatingGraph = true;
        const context = new Context();
        this._context = context;
        this._master = context.createGain();
        this._master.connect(context.destination);
        if (typeof context.createBiquadFilter === 'function') {
          this._damping = context.createBiquadFilter();
          this._damping.type = 'lowpass';
          this._damping.frequency.value = 3600;
          this._damping.Q.value = .45;
          this._damping.connect(this._master);
        }
        this._applyVolume();
        creatingGraph = false;
      }
      if (this._context.state === 'closed') return false;
      if (this._context.state !== 'running') await this._context.resume();
      if (!this.enabled || this._paused) { this._suspend(); return false; }
      this.unlocked = this._context.state === 'running';
      return this.unlocked;
    } catch {
      this.unlocked = false;
      this._stopVoices();
      this._suspend();
      if (creatingGraph) {
        const context = this._context;
        this._context = this._master = this._damping = null;
        try { Promise.resolve(context?.close?.()).catch(() => {}); } catch {}
      }
      return false;
    }
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this._applyVolume();
    if (!this.enabled) { this._stopVoices(); this._suspend(); }
    else if (this.unlocked && !this._paused) this._resume();
    return this.enabled;
  }

  setVolume(volume) {
    this.volume = DeskAudio.clamp(volume);
    this._applyVolume();
    if (!this.volume) this._stopVoices();
    return this.volume;
  }

  setPaused(paused) {
    paused = !!paused;
    if (paused === this._paused) return paused;
    this._paused = paused;
    this._applyVolume();
    if (this._paused) { this._stopVoices(); this._suspend(); }
    else if (this.enabled && this.unlocked) this._resume();
    return this._paused;
  }

  play(kind, { color } = {}) {
    if (!this.enabled || !this.volume || !this.unlocked || this._paused || this._context?.state !== 'running') return false;
    const aliases = { bead: 'arrival', arrive: 'arrival', plip: 'arrival' };
    kind = aliases[kind] || kind;
    if (!['arrival', 'dispatch', 'gulp', 'depart', 'rescue', 'lost', 'paste', 'win'].includes(kind)) return false;
    if (this._voices.size >= this._voiceLimit) return false;
    let source, voice;
    try {
      source = this._context.createBufferSource();
      source.buffer = this._bufferFor(kind);
      const rates = { K: .91, V: .95, B: .97, L: .99, C: 1, G: 1.01, P: 1.02, W: 1.03, R: 1.04, O: 1.05, Y: 1.07 };
      source.playbackRate.value = kind === 'arrival' ? rates[color] || 1 : 1;
      source.connect(this._damping || this._master);
      voice = { source };
      this._voices.add(voice);
      source.onended = () => this._release(voice);
      source.start(this._context.currentTime);
      return true;
    } catch {
      if (voice) this._stopVoice(voice);
      else { try { source?.disconnect(); } catch {} }
      return false;
    }
  }

  _applyVolume() {
    if (this._master) this._master.gain.value = this.enabled && !this._paused ? this.volume * .18 : 0;
  }

  _resume() {
    if (!this._context || this._context.state === 'closed') return;
    try {
      Promise.resolve(this._context.resume()).then(() => {
        if (!this.enabled || this._paused) this._suspend();
      }).catch(() => {});
    } catch {}
  }

  _suspend() {
    if (!this._context || this._context.state === 'closed') return;
    try { Promise.resolve(this._context.suspend()).catch(() => {}); } catch {}
  }

  _release(voice) {
    if (!this._voices.delete(voice)) return;
    voice.source.onended = null;
    try { voice.source.disconnect(); } catch {}
  }

  _stopVoice(voice) {
    voice.source.onended = null;
    try { voice.source.stop(); } catch {}
    this._release(voice);
  }

  _stopVoices() { for (const voice of [...this._voices]) this._stopVoice(voice); }

  _bufferFor(kind) {
    if (this._buffers.has(kind)) return this._buffers.get(kind);
    const duration = { arrival: .13, dispatch: .18, gulp: .17, depart: .29, rescue: .38, lost: .42, paste: .24, win: 1.35 }[kind];
    const rate = this._context.sampleRate || 44100;
    const buffer = this._context.createBuffer(1, Math.ceil(duration * rate), rate);
    DeskAudio.fillPCM(kind, buffer.getChannelData(0), rate);
    this._buffers.set(kind, buffer);
    return buffer;
  }

  static fillPCM(kind, data, rate) {
    let seed = 1709, low = 0, breath = 0, peak = 0;
    const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 2147483648 - 1; };
    // Inharmonic, independently damped wooden modes plus a short noisy strike.
    // These are cached PCM samples; no oscillator or per-bead filter is made.
    const wood = (time, base, decay, amount = 1) => {
      if (time < 0) return 0;
      const attack = 1 - Math.exp(-time * 1600);
      return amount * attack * (
        .32 * Math.sin(2 * Math.PI * base * time) * Math.exp(-time * decay) +
        .19 * Math.sin(2 * Math.PI * base * 2.71 * time) * Math.exp(-time * decay * 1.7) +
        .12 * Math.sin(2 * Math.PI * base * 4.13 * time) * Math.exp(-time * decay * 2.6) +
        .06 * Math.sin(2 * Math.PI * base * 5.43 * time) * Math.exp(-time * decay * 3.8));
    };
    for (let i = 0; i < data.length; i++) {
      const t = i / rate, white = noise();
      low += .16 * (white - low); breath += .025 * (white - breath);
      let sample = 0;
      if (kind === 'arrival') {
        sample = wood(t, 670, 55, .72) + wood(t, 185, 70, .24) + .20 * (white - low) * Math.exp(-t * 300);
      } else if (kind === 'dispatch') {
        sample = wood(t, 170, 42, .58) + wood(t - .043, 340, 65, .4) + .24 * (white - low) * Math.exp(-t * 240);
      } else if (kind === 'gulp' || kind === 'depart') {
        const length = kind === 'gulp' ? .17 : .29;
        const envelope = Math.sin(Math.PI * Math.min(1, t / length)) ** 2;
        sample = .20 * (white - low) * envelope * Math.exp(-t * 5);
        const clicks = kind === 'gulp' ? 3 : 5;
        for (let n = 0; n < clicks; n++) sample += wood(t - n * .035, 170 + n * 57, 100, .21);
      } else if (kind === 'rescue') {
        const envelope = (1 - Math.exp(-t * 100)) * Math.exp(-t * 11);
        sample = .42 * breath * envelope + .12 * Math.tanh(2.5 * Math.sin(2 * Math.PI * 49 * t)) * envelope;
        sample += wood(t, 110, 28, .25) + wood(t - .09, 230, 75, .18) + wood(t - .19, 290, 75, .12);
      } else if (kind === 'lost') {
        for (let n = 0; n < 3; n++) sample += wood(t - n * .105, 430 + n * 90, 35, .4);
        sample += .07 * low * Math.exp(-t * 12);
      } else if (kind === 'paste') {
        const envelope = Math.sin(Math.PI * Math.min(1, t / .24)) ** 2;
        sample = .35 * (low - breath) * envelope + wood(t - .15, 210, 75, .28);
      } else if (kind === 'win') {
        const purr = .045 * (1 + Math.sin(2 * Math.PI * 27 * t)) * Math.tanh(7 * low) * Math.exp(-t * 2.9);
        sample = purr;
        for (const [at, hz, amount] of [[.035, 523.25, .25], [.18, 659.25, .22], [.325, 783.99, .20], [.54, 1046.5, .17]]) {
          const age = t - at;
          if (age >= 0) sample += wood(age, hz, 8, amount) + .014 * white * Math.exp(-age * 220);
        }
      }
      // Quiet boundaries avoid clicks on cached-source start/end.
      const edge = Math.min(1, i / (rate * .0015), (data.length - 1 - i) / (rate * .018));
      data[i] = sample * Math.max(0, edge);
      peak = Math.max(peak, Math.abs(data[i]));
    }
    if (peak > .8) for (let i = 0; i < data.length; i++) data[i] *= .8 / peak;
  }
}
// END DESK_AUDIO
const levelTitles=LEVELS.map(level=>level.title||level.name);
const previewCache=new Map();
const CAR_BASE=CAR_SVG.replace(/<circle cx="(?:16|50)" cy="68.2"[^>]*\/>/g,'').replace(/<path d="M24 72h18"[^>]*\/>/,'');
function readLocal(key){try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}}
function classicCollection(){
  if(classicCollection.cache)return classicCollection.cache;
  const source=readLocal(CLASSIC_STORAGE),stickers=[];
  if(!source||source.version!==2)return classicCollection.cache={available:false,stickers};
  for(let index=0;index<CLASSIC_LEVELS.length;index++){
    const value=source.stickers?.[index];if(!value||value.completed!==true)continue;
    const item={index,completed:true,pasted:value.pasted===true},stats=value.stats,total=CLASSIC_LEVELS[index].rows.reduce((n,row)=>n+[...row].filter(c=>c!=='.').length,0);
    if(stats?.beads===total&&Number.isInteger(stats.moves)&&stats.moves>0&&Number.isFinite(stats.elapsed)&&stats.elapsed>=0)item.stats={beads:stats.beads,moves:stats.moves,elapsed:stats.elapsed};
    stickers.push(item);
  }
  const available=stickers.length>0||[0,1,2].some(index=>source.levels?.[index]?.snapshot?.state);
  return classicCollection.cache={available,stickers};
}
function classicPastedCount(){return classicCollection().stickers.filter(item=>item.pasted).length;}
function classicAlbumMarkup(){
  const archive=classicCollection();if(!archive.available)return'';
  const cards=archive.stickers.map(item=>'<section class="album-sticker '+(item.pasted?'pasted':'pending')+'" data-classic-sticker="'+item.index+'">'+artImage(item.index,'sticker-art',true)+'<strong class="sticker-name">'+CLASSIC_LEVELS[item.index].name+'</strong><span class="postcard-stamp">'+(item.pasted?'贴好了':'收好了 · 待贴')+'</span><div class="album-actions"><button type="button" data-classic-export="'+item.index+'">保存 PNG</button><button type="button" data-classic-share="'+item.index+'">分享</button></div></section>').join('');
  return '<section class="classic-album"><h2>旧明信片 · 已贴 '+classicPastedCount()+' 张</h2><p>旧画和旧局都收在这里，新图另记进度。</p>'+(cards?'<div class="album-grid">'+cards+'</div>':'')+(/^https?:$/.test(location.protocol)?'<a class="classic-link" tabindex="0" href="classic.html">回旧明信片接着玩 ↗</a>':'')+'</section>';
}
function newLevelEngine(index){return new GameEngine({grid:gridFor(LEVELS[index]),lanes:4,slots:5,maxCapacity:28,seed:index+7});}
function loadCampaignState(){
  const saved=readLocal(STORAGE);
  campaign=normalizeCampaign(saved);
  if(!saved){
    const classic=readLocal(CLASSIC_STORAGE),legacy=readLocal(LEGACY_STORAGE);
    const settings=classic?.version===2?classic.settings:legacy;
    if(settings)campaign.settings=normalizeCampaign({version:2,settings}).settings;
    campaign.noteDismissed=classic?.noteDismissed===true;
  }
  currentLevel=campaign.currentLevel;engine=newLevelEngine(currentLevel);elapsed=0;history=[];
  const state=campaign.levels[currentLevel];
  if(state){engine.restore(state.snapshot);elapsed=state.elapsed;history=state.history.slice();}
  speed=campaign.settings.speed;vibration=campaign.settings.vibration;noteDismissed=campaign.noteDismissed;
  audio.setEnabled(campaign.settings.sound);audio.setVolume(campaign.settings.volume);
}
function recordCompletion(){
  const existing=campaign.stickers[currentLevel];
  if(existing?.completed)return;
  if(engine.state.status==='won')campaign=awardCampaignSticker(campaign,currentLevel,{beads:engine.state.collected,moves:engine.state.moves,elapsed},Date.now());
}
function persistCampaign(){
  if(!campaign)return;
  campaign=mergeCampaignStickers(campaign,readLocal(STORAGE));recordCompletion();
  campaign=captureCampaign(campaign,currentLevel,engine,elapsed,history);
  campaign={...campaign,currentLevel,noteDismissed,settings:{speed,vibration,sound:audio.enabled,volume:audio.volume}};
  try{localStorage.setItem(STORAGE,JSON.stringify(campaign));}catch{say('这次进度留在桌上，存档空间有点满。');}
}
function sound(kind,color){return audio?.play(kind,{color});}
function pageSound(){
  if(sound('paste'))return;const token=collectionEpoch;
  audio.unlock().then(ok=>{if(ok&&token===collectionEpoch&&!document.hidden)sound('paste');});
}
async function toggleSound(button){
  const token=++collectionEpoch;audio.setEnabled(!audio.enabled);button.textContent='轻音效：'+(audio.enabled?'开':'关');button.setAttribute('aria-pressed',String(audio.enabled));refreshDeskLabels();save();
  if(!audio.enabled){syncAudioPause();return;}
  audio.setPaused(false);const ok=await audio.unlock();
  if(token!==collectionEpoch||!ok||document.hidden){syncAudioPause();return;}
  sound('arrival','C');setTimeout(()=>{if(token===collectionEpoch)syncAudioPause();},170);
}
function syncAudioPause(){const paused=document.hidden||modalKind==='pause';audio?.setPaused(paused);haptic?.setPaused(paused);}
function textIfChanged(node,value){if(node&&node.textContent!==value)node.textContent=value;}
function pastedCount(){return Object.values(campaign?.stickers||{}).filter(s=>s.pasted).length;}
function refreshDeskLabels(){
  if(!campaign)return;
  const old=classicPastedCount();textIfChanged($('album-label'),old?'画册 '+(pastedCount()+old)+' 张':'画册 '+pastedCount()+'/3');
  textIfChanged($('radio-label'),'收音机 · '+(audio.enabled?'开':'关'));
  $('radio').setAttribute('aria-label','收音机，声音'+(audio.enabled?'已开':'已关')+'，暂停与设置');
  $('album').setAttribute('aria-label','贴纸画册，新图已贴'+pastedCount()+'幅，共3幅'+(old?'；旧明信片'+old+'幅':''));
  $('postcards').classList.toggle('completed',!!campaign.stickers[currentLevel]);
  $('postcards').setAttribute('aria-label','明信片，第'+(currentLevel+1)+'幅'+levelTitles[currentLevel]+'，选择关卡');
}
function artPreviewURL(index,classic=false){
  const key=classic?'classic-'+index:index,level=(classic?CLASSIC_LEVELS:LEVELS)[index],width=level.rows[0].length,height=level.rows.length;
  if(previewCache.has(key))return previewCache.get(key);
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');
  let url;
  if(ctx){
    level.rows.forEach((row,y)=>[...row].forEach((c,x)=>{if(c!=='.'){ctx.fillStyle=PALETTE[c].hex;ctx.fillRect(x,y,1,1);}}));
    url=canvas.toDataURL('image/png');
  }else{
    const pixels=level.rows.map((row,y)=>[...row].map((c,x)=>c==='.'?'':'<path d="M'+x+' '+y+'h1v1h-1z" fill="'+PALETTE[c].hex+'"/>').join('')).join('');
    url='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'">'+pixels+'</svg>');
  }
  previewCache.set(key,url);return url;
}
function artImage(index,cls='finished-art',classic=false){const level=(classic?CLASSIC_LEVELS:LEVELS)[index];return '<img class="'+cls+'" src="'+artPreviewURL(index,classic)+'" alt="'+(classic?level.name:levelTitles[index])+'珠画" width="240" height="'+Math.round(240*level.rows.length/level.rows[0].length)+'">';}
function updateDeskArt(){
  textIfChanged(document.querySelector('.tray-title'),'第 '+String(currentLevel+1).padStart(2,'0')+' 幅 · '+levelTitles[currentLevel]);
  $('postcard-preview').setAttribute('href',artPreviewURL(currentLevel));
  document.querySelector('.tray').setAttribute('aria-label',levelTitles[currentLevel]+'珠盘');refreshDeskLabels();
}
function levelProgress(index){
  const sticker=campaign.stickers[index],state=index===currentLevel?engine.state:campaign.levels[index]?.snapshot.state;
  if(sticker)return sticker.pasted?'已贴进画册':'收好了 · 待贴';
  if(!state)return '新明信片';
  return state.status==='lost'?'车库满了 · 可继续':'已收 '+state.collected+'/'+state.total+' 颗';
}
function postcardMarkup(){
  return '<div class="postcard-grid">'+LEVELS.map((level,index)=>'<button type="button" class="postcard-choice '+(index===currentLevel?'is-current':'')+'" aria-current="'+(index===currentLevel)+'" data-level="'+index+'" aria-label="第'+(index+1)+'幅'+levelTitles[index]+'，'+levelProgress(index)+'">'+artImage(index,'postcard-art')+'<span class="postcard-info"><span class="postcard-title">第0'+(index+1)+'幅 · '+levelTitles[index]+'</span><span class="postcard-progress">'+levelProgress(index)+'</span></span>'+(campaign.stickers[index]?'<span class="postcard-stamp">收好了</span>':'')+'</button>').join('')+'</div>';
}
function showPostcards(){if(entryControlBusy())return;recordCompletion();openModal('postcards','抽一张明信片',postcardMarkup(),action('resume','回到桌上'));pageSound();}
function switchLevel(index,fresh=false){
  if(!Number.isInteger(index)||index<0||index>=LEVELS.length||entryControlBusy())return;
  save();clearAutoEffects();currentLevel=index;engine=newLevelEngine(index);elapsed=0;history=[];
  const stored=campaign.levels[index];if(stored&&!fresh){engine.restore(stored.snapshot);elapsed=stored.elapsed;history=stored.history.slice();}
  setBoardLevel(index);resetPresentation();updateDeskArt();geometryDirty=true;closeModal();lastCollect=performance.now();save();say('第'+(index+1)+'张，慢慢铺。');maybeRevealTerminal();
}
function requestLevel(index){
  if(index===currentLevel){resumeGameOrResult();return;}
  if(campaign.levels[index]?.snapshot.state.status==='won'){
    openModal('replay','再铺一幅'+levelTitles[index]+'？','<p>贴纸和印章会留在画册里。</p>',action('postcards','先看看别的')+'<button type="button" data-replay="'+index+'">重新铺这幅</button>');
  }else switchLevel(index);
}
function nextPostcard(){
  const next=LEVELS.findIndex((_,i)=>i!==currentLevel&&!campaign.stickers[i]);
  if(next>=0)switchLevel(next);else showAlbum();
}
function albumMarkup(){
  return '<p class="album-count">新明信片 · 已贴 '+pastedCount()+' / 3</p><div class="album-grid">'+LEVELS.map((_,index)=>{
    const s=campaign.stickers[index];
    if(!s)return '<section class="album-sticker empty"><span class="sticker-placeholder">第0'+(index+1)+'幅</span><strong class="sticker-name">'+levelTitles[index]+'</strong><p>等这张明信片收好</p><button type="button" data-level="'+index+'">去铺这一幅</button></section>';
    return '<section class="album-sticker '+(s.pasted?'pasted':'pending')+'" data-sticker="'+index+'">'+artImage(index,'sticker-art')+'<strong class="sticker-name">'+levelTitles[index]+'</strong>'+(s.pasted?'<span class="postcard-stamp">贴好了</span>':'<button type="button" data-paste="'+index+'">贴上这张</button>')+'<div class="album-actions"><button type="button" data-export="'+index+'">保存 PNG</button><button type="button" data-share="'+index+'">分享</button></div></section>';
  }).join('')+'</div>'+classicAlbumMarkup();
}
function showAlbum(playPageSound=true){if(entryControlBusy())return;recordCompletion();openModal('album','猫掌柜的小小画册',albumMarkup(),action('postcards','看看明信片')+action('resume','回到桌上'));if(playPageSound)pageSound();}
async function pasteSticker(index){
  if(!campaign.stickers[index]){
    if(index===currentLevel&&engine.state.status==='won')recordCompletion();
    if(!campaign.stickers[index])return;
  }
  const image=$('modal').querySelector('.finished-art')||$('modal').querySelector('[data-sticker="'+index+'"] .sticker-art');
  const token=++collectionEpoch;
  campaign=pasteCampaignSticker(campaign,index);save();refreshDeskLabels();
  const animation=playMotion(image,[{translate:'0 0',rotate:'0deg'},{translate:'0 -8px',rotate:'-4deg',offset:.4},{translate:'0 6px',rotate:'2deg'}],{duration:360,easing:'ease-in-out'});
  await Promise.race([finished(animation),new Promise(resolve=>setTimeout(resolve,450))]);
  if(token!==collectionEpoch)return;
  showAlbum(false);pageSound();say('贴好了，第'+pastedCount()+'张。');
}
function visualsSettled(){return fx.count===0&&!visualSlots.some(Boolean);}
function resumeGameOrResult(){if(engine.state.status==='won'&&visualsSettled())showWon();else closeModal();}
function celebrateWin(){
  if(motion.matches||celebratedEngines.has(engine))return;
  celebratedEngines.add(engine);const overlay=$('overlay');if(!overlay)return;
  const colors=Object.values(PALETTE).map(p=>p.hex),layer=document.createElement('div');
  layer.className='win-confetti';layer.setAttribute('aria-hidden','true');
  let seed=currentLevel*97+13;const rand=()=>((seed=(seed*1103515245+12345)%2147483648)/2147483648);
  for(let i=0;i<26;i++){
    const bit=document.createElement('i'),size=3.5+rand()*3.2;
    bit.style.cssText='left:'+(5+rand()*90).toFixed(2)+'%;--c:'+colors[i%colors.length]+';--delay:'+(rand()*.55).toFixed(2)+'s;--dur:'+(1.5+rand()*1.1).toFixed(2)+'s;--size:'+size.toFixed(1)+'px;--drift:'+((rand()*2-1)*26).toFixed(1)+'px;--spin:'+((rand()*2-1)*320).toFixed(0)+'deg';
    layer.append(bit);
  }
  overlay.append(layer);setTimeout(()=>layer.remove(),3200);
}
function showWon(){
  if(engine.state.status==='won'&&!visualsSettled()){closeModal();return;}
  recordCompletion();refreshDeskLabels();
  const pasted=campaign.stickers[currentLevel]?.pasted;
  const body='<p class="won-caption">每一颗珠子，都坐上了自己的小车。</p><div class="won-art">'+artImage(currentLevel)+'<span class="won-seal" aria-hidden="true">收好了<small>猫掌柜</small></span></div><dl class="paper-stats"><div><dt>珠子</dt><dd>'+engine.state.collected+'颗</dd></div><div><dt>出发</dt><dd>'+engine.state.moves+'辆</dd></div><div><dt>用时</dt><dd>'+formatTime(elapsed)+'</dd></div></dl>';
  const primary=pasted?'<button type="button" class="primary" data-action="album">看看画册</button>':'<button type="button" class="primary" data-action="paste-current">贴进画册</button>';
  openModal('won','这一幅，收好了',body,primary);
  $('modal').querySelector('.paper-actions').insertAdjacentHTML('beforeend',action('next','下一张明信片')+'<button type="button" data-export="'+currentLevel+'">保存 PNG</button>'+action('restart','再铺这幅'));
  if(typeof celebrateWin==='function')celebrateWin();
}
function showPause(){
  const volume=Math.round(audio.volume*100);
  openModal('pause','歇一会儿','<ol class="paper-rules"><li>点车自动入位；也可按 1–4。</li><li>车停稳，同色小人结伴出发，上车才计数。</li><li>堵住了叫拖车，免费拖走3辆。</li></ol><div class="paper-settings"><button type="button" data-action="sound" aria-pressed="'+audio.enabled+'">轻音效：'+(audio.enabled?'开':'关')+'</button><label class="setting-row"><span>音量</span> <input id="sound-volume" type="range" min="0" max="100" value="'+volume+'" aria-label="音效音量"><output id="sound-volume-value">'+volume+'%</output></label></div>',action('vibration','轻震动：'+(vibration?'开':'关'))+action('phone','收进手机')+action('resume','继续开张'));
}
function carFace(color){
  const mouth={V:'M26 73h14',K:'M26 74q7-4 14 0',C:'M27 73q6 5 12 0',P:'M26 72q7 8 14 0'}[color]||'M26 72q7 5 14 0';
  const sleepy=color==='V'||color==='L';
  return '<svg class="car-face" viewBox="0 0 66 90" aria-hidden="true"><g class="car-eyes"><circle cx="16" cy="68.2" r="1.5" fill="#2B2622"/><circle cx="50" cy="68.2" r="1.5" fill="#2B2622"/>'+(sleepy?'<path d="M12 66h8m26 0h8" stroke="#5c5041" stroke-width="1.2"/>':'')+'</g><path class="car-mouth" d="'+mouth+'" fill="none" stroke="var(--dark)" stroke-width="2" stroke-linecap="round"/><path class="car-sweat" d="M59 45q6 7 0 9q-6-2 0-9" fill="#9ad8df" stroke="#5b9ca4" stroke-width=".8"/><path class="car-sigh" d="M59 32q8-4 2-8m0 11q10 0 6-6" fill="none" stroke="#8c826b" stroke-width="1"/></svg>';
}
function setMood(node,mood){if(node&&node.dataset.mood!==mood)node.dataset.mood=mood;}
function catGesture(mood){
  const cat=document.querySelector('.cat');setMood(cat,mood);
  if(frameTime-lastCatGesture<1200)return;lastCatGesture=frameTime;
  playMotion(cat.querySelector('svg'),[{rotate:'0deg'},{rotate:'-3deg'},{rotate:'2deg'},{rotate:'0deg'}],{duration:360});
}
function onCarGulp(slot){refreshCarProgress(slot);setMood(slotViews[slot].car,'gulp');sound('gulp',visualSlots[slot]?.color);catGesture('pleased');}
function onCarDeparture(slot){refreshCarProgress(slot);setMood(slotViews[slot].car,'bye');sound('depart',visualSlots[slot]?.color);catGesture('waving');}
function refreshApronLive(){
  const node=$('apron-live');if(!node)return;
  const riding=fx?fx.count:0,leaving=visualSlots.some(c=>c&&c.remaining===0&&c.phase!=='parked');
  node.classList.toggle('show',riding>0||leaving);
  textIfChanged($('apron-live-text'),riding?'上车中 · '+riding+' 位':leaving?'坐满 · 出发':'候车 0 位');
}
function inviteFirstLane(){
  if(motion.matches||!$('overlay').hidden)return;
  const lane=engine.state.queues.findIndex(q=>q.length),button=queueButtons[lane];
  if(!button)return;clearTimeout(inviteFirstLane.timer);
  button.classList.remove('lane-invite');void button.offsetWidth;button.classList.add('lane-invite');
  inviteFirstLane.timer=setTimeout(()=>button.classList.remove('lane-invite'),2700);
}
function updateCharacters(now){
  if(now-lastCharacterTick<1000||presentationPaused)return;lastCharacterTick=now;
  refreshEntryNote(now);const colors=new Set(engine.frontier.map(b=>b.color));
  for(let slot=0;slot<5;slot++){
    const v=visualSlots[slot];if(!v)continue;refreshCarProgress(slot,now);if(v.phase!=='parked')continue;
    const mood=engine.state.status==='lost'?'worried':now-(v.lastArrival||0)<450?'collecting':colors.has(v.color)?'ready':now-v.spawnAt>5000?'waiting':'quiet';
    setMood(slotViews[slot].car,mood);
  }
}
function renderPostcardPNG(index,classic=false){
  const level=(classic?CLASSIC_LEVELS:LEVELS)[index],title=classic?level.name:levelTitles[index];
  const canvas=document.createElement('canvas');canvas.width=960;canvas.height=1280;const ctx=canvas.getContext('2d');if(!ctx)throw new Error('canvas-unavailable');
  ctx.fillStyle='#F3E7CF';ctx.fillRect(0,0,960,1280);ctx.strokeStyle='#b99b6e';ctx.lineWidth=2;ctx.strokeRect(26,26,908,1228);
  ctx.fillStyle='#2B2622';ctx.font='40px PingFang SC,Microsoft YaHei,sans-serif';ctx.fillText('第0'+(index+1)+'幅 · '+title,80,85);
  const width=level.rows[0].length,height=level.rows.length,cell=Math.min(24,Math.floor(Math.min(768/width,912/height))),left=(960-width*cell)/2,top=130;
  level.rows.forEach((row,y)=>[...row].forEach((c,x)=>{if(c==='.')return;const p=PALETTE[c];ctx.fillStyle=p.dark;ctx.fillRect(left+x*cell,top+y*cell+2,cell-1,cell-1);ctx.fillStyle=p.hex;ctx.fillRect(left+x*cell,top+y*cell,cell-1,cell-2);ctx.fillStyle=p.light;ctx.fillRect(left+x*cell+3,top+y*cell+2,cell-7,2);}));
  ctx.fillStyle='#6E5F4E';ctx.font='28px PingFang SC,Microsoft YaHei,sans-serif';ctx.fillText('这一幅，收好了。',80,1120);
  const stats=classic?classicCollection().stickers.find(item=>item.index===index)?.stats:campaign.stickers[index]?.stats;if(stats)ctx.fillText(stats.beads+'颗珠子  ·  '+stats.moves+'辆小车  ·  '+formatTime(stats.elapsed),80,1170);
  ctx.strokeStyle='#b9503b';ctx.lineWidth=3;ctx.strokeRect(736,1100,135,104);ctx.fillStyle='#b9503b';ctx.font='27px Kaiti SC,STKaiti,serif';ctx.fillText('猫掌柜',756,1140);ctx.fillText('珠珠铺',756,1180);
  return canvas;
}
async function pngFile(index,classic=false){
  if(classic?!classicCollection().stickers.some(item=>item.index===index):!campaign.stickers[index])return null;
  const canvas=renderPostcardPNG(index,classic),blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw new Error('png-unavailable');
  return new File([blob],'猫掌柜-'+(classic?'旧作-':'')+'第0'+(index+1)+'幅-'+(classic?CLASSIC_LEVELS[index].name:levelTitles[index])+'.png',{type:'image/png'});
}
function downloadFile(file){const url=URL.createObjectURL(file),a=document.createElement('a');a.href=url;a.download=file.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
async function exportSticker(index,share=false,classic=false){
  try{
    const file=await pngFile(index,classic);if(!file)return;
    if(share&&navigator.canShare?.({files:[file]})&&navigator.share){
      try{await navigator.share({files:[file],title:(classic?CLASSIC_LEVELS[index].name:levelTitles[index])+' · 猫掌柜的珠珠铺'});return;}catch(error){if(error?.name==='AbortError')return;}
    }
    downloadFile(file);say(share?'图片已保存，可以从相册分享。':'PNG保存好了。');
  }catch(error){if(error?.name!=='AbortError')say('这次没能保存，请再试一次。');}
}

function save(){persistCampaign();}
function checkpoint(){history.push(engine.snapshot());if(history.length>40)history.shift();}
function vibrate(ms){if(vibration){try{navigator.vibrate?.(ms);}catch{}}}
function say(text){
  $('live').textContent=text;
  $('cat-message').textContent=engine.state.status==='lost'?'满了，去打电话。':engine.state.status==='won'?'这一幅收好了。':text.includes('拖走')?'拖走3辆啦。':text.includes('停好')?'停好了。':text.includes('擦掉')?'再来一次。':text.includes('快')?'快一点。':text.includes('慢')?'慢慢来。':text.length<=12?text:'慢慢来。';
}
function blocked(){return busy||!$('overlay').hidden;}
function carHTML(car){const p=personTone(PALETTE[car.color]);return '<div class="car '+(['W','Y','L'].includes(car.color)?'light-car':'')+'" data-mood="quiet" data-car-id="'+car.id+'" data-color="'+car.color+'" style="--body:'+p.hex+';--light:'+p.light+';--dark:'+p.dark+'">'+CAR_BASE+carFace(car.color)+'<span class="car-door" aria-hidden="true"></span><span class="car-count">'+car.remaining+'</span><span class="car-name">'+names[car.color]+'</span></div>';}


function entryFeedback(text,reason='info'){
  entryControl.feedbackText=text;entryControl.feedbackUntil=performance.now()+1900;
  say(text);refreshEntryNote();
  if(['full','lost','reserved'].includes(reason))playMotion(document.querySelector('.garage'),[{translate:'0 0'},{translate:'-2px 0'},{translate:'2px 0'},{translate:'0 0'}],{duration:180});
}
function refreshEntryNote(now=performance.now()){
  const note=$('entry-note');if(!note)return;
  const recent=entryControl.feedbackUntil>now&&entryControl.feedbackText;
  const text=recent|| (entryControl.rescuePending?'等车停好，再叫拖车':entryControl.queue.length?'已排'+entryControl.queue.length+'辆，依次入位':entryControl.active?'前车入位中，可继续点':freePhysicalSlotCount()===0?'5位都停了':'点车入位');
  textIfChanged(note,text);if(note.parentElement&&note.parentElement.dataset.feedback!==String(text.length>4))note.parentElement.dataset.feedback=String(text.length>4);
}
function refreshCarProgress(slot,now=performance.now()){
  const view=slotViews[slot],v=visualSlots[slot];if(!view?.status)return;
  if(!v){textIfChanged(view.status,'空位');if(view.progressKey!=='empty')view.meter.style.transform='scaleX(0)';view.progressKey='empty';if(view.flagColor)view.bay.style.removeProperty('--bay-color');view.flagColor=null;return;}
  const capacity=v.capacity,received=Math.max(0,Math.min(capacity,capacity-v.remaining));
  const label=v.entering?'入位中':v.phase==='gulp'?'已接满':v.phase==='depart'?'出发啦':(v.pendingArrivals>0||(v.lastArrival>0&&now-v.lastArrival<600)?'接':'等')+received+'/'+capacity;
  textIfChanged(view.status,label);const key=capacity+':'+received;if(view.progressKey!==key){view.meter.style.transform='scaleX('+(received/capacity)+')';view.progressKey=key;}
  const color=personTone(PALETTE[v.color]).hex;if(view.flagColor!==color){view.bay.style.setProperty('--bay-color',color);view.flagColor=color;}
  view.bay.setAttribute('aria-label','P'+(slot+1)+'，'+names[v.color]+'，'+(v.entering?'正在入位，':'')+'已接'+received+'位，共'+capacity+'位，'+(v.remaining?'还差'+v.remaining+'位':'已接满'));
}
function syncEntryControls(){
  const free=freePhysicalSlotCount(),reserved=entryControl.queue.length;
  for(let lane=0;lane<queueButtons.length;lane++){
    const button=queueButtons[lane],head=engine.state.queues[lane][0],queued=!!head&&entryControl.queue.some(q=>q.carId===head.id);
    const unavailable=document.hidden||presentationPaused||!$('overlay').hidden||entryControlBusy()||engine.state.status!=='playing'||free<=reserved;
    const state=!head?'empty':queued?'queued':unavailable?(free<=reserved?'full':'waiting'):'ready';
    button.disabled=!head||engine.state.status==='won';button.dataset.entry=state;
    button.setAttribute('aria-disabled',String(state==='full'||state==='waiting'||state==='empty'));
    button.setAttribute('aria-busy',String(queued));
    const suffix=queued?'，这辆已排队':state==='full'?'，五个车位已停好或已预约':state==='waiting'?'，暂时等一下':'，可点入位';
    const label=(button.dataset.baseLabel||button.getAttribute('aria-label')||'第'+(lane+1)+'车道')+suffix;
    if(button.getAttribute('aria-label')!==label)button.setAttribute('aria-label',label);
  }
  refreshEntryNote();
}

function createParking(){
  for(let slot=0;slot<5;slot++){
    const bay=document.createElement('button');bay.type='button';bay.className='tin-bay';bay.dataset.slot=slot;
    bay.innerHTML='<span class="bay-number">P'+(slot+1)+'</span><span class="bay-status" aria-hidden="true">空位</span><span class="bay-meter" aria-hidden="true"><i></i></span><span class="car-holder"></span><span class="tyre-marks"></span><span class="barrier"></span>';
    $('parking').append(bay);slotViews[slot]={bay,holder:bay.querySelector('.car-holder'),id:null,car:null,counter:null,status:bay.querySelector('.bay-status'),meter:bay.querySelector('.bay-meter>i'),feedback:{}};
  }
}
function renderParking(slots=[0,1,2,3,4],force=false){
  for(const slot of slots){
    const v=visualSlots[slot],view=slotViews[slot],id=v?.id||null;
    if(force||view.id!==id){
      view.holder.innerHTML=v?carHTML(v):'';view.id=id;view.car=view.holder.querySelector('.car');view.counter=view.holder.querySelector('.car-count');view.feedback={};
    }
    view.bay.classList.toggle('parked',!!v);
    view.bay.setAttribute('aria-label','P'+(slot+1)+(v?'，'+names[v.color]+'，还需'+v.remaining+'位':'，空车位'));refreshCarProgress(slot);
  }
}
// BEGIN QUEUE_RENDER
const queueRenderKeys=[];
function renderQueue(){
  const queue=$('queue');
  for(let lane=0;lane<engine.state.queues.length;lane++){
    let button=queueButtons[lane];
    if(!button){
      button=document.createElement('button');button.type='button';button.className='front-car';button.dataset.lane=String(lane);
      queue.append(button);queueButtons[lane]=button;
    }
    const car=engine.state.queues[lane][0],next=engine.state.queues[lane][1],key=car?JSON.stringify([car.id,car.color,car.remaining,next?.id,next?.color,next?.remaining]):'empty';
    // Keep button/focus and unchanged SVG trees. IDs alone can repeat on another postcard.
    if(queueRenderKeys[lane]!==key){
      button.innerHTML=car?(next?'<div class="next-car" aria-hidden="true">'+carHTML(next)+'</div>':'')+carHTML(car):'<span class="empty-lane">收工</span>';
      queueRenderKeys[lane]=key;
    }
    const label='第'+(lane+1)+'车道'+(car?'，'+names[car.color]+'，'+car.remaining+'颗，点击出车'+(next?'；下一辆'+names[next.color]+'，'+next.remaining+'人':'；后面已空'):'，已空');
    if(button.dataset.baseLabel!==label)button.dataset.baseLabel=label;
    if(button.getAttribute('aria-label')!==label)button.setAttribute('aria-label',label);
  }
  const depths=engine.state.queues.map(q=>Math.max(0,q.length-1));
  textIfChanged($('queue-depth-text'),depths.every(n=>n===depths[0])?'每列 ×'+depths[0]:'后排共 '+depths.reduce((a,b)=>a+b,0)+' 辆');
}
// END QUEUE_RENDER

// A departing car keeps its physical bay until every passenger and its exit finish.
function firstPhysicalFreeSlot(){return engine.state.slots.findIndex((car,slot)=>!car&&!visualSlots[slot]);}
function renderStatus(){
  const s=engine.state,ready=s.status==='lost'&&fx.count===0&&visualSlots.every(c=>!c||c.pendingArrivals===0);
  desk.dataset.status=s.status==='lost'&&!ready?'settling':s.status;desk.setAttribute('aria-busy',String(busy));
  textIfChanged($('remaining'),'还剩 '+s.remaining+' 位');textIfChanged($('speed-label'),'发条 · '+(speed===1?'慢':'快'));
  $('speed').setAttribute('aria-label','发条，当前'+(speed===1?'慢速，慢慢走':'快速，快步走'));$('speed').setAttribute('aria-pressed',String(speed===2));
  $('undo').disabled=!history.length||entryControlBusy();$('rescue').disabled=entryControlBusy()||s.status==='won'||!s.slots.some(Boolean);
  $('full-sign').hidden=!ready;$('rescue').classList.toggle('needed',ready);
  desk.classList.toggle('note-dismissed',noteDismissed);document.querySelector('.rules-note').hidden=noteDismissed;document.querySelector('.cat-paw')?.classList.toggle('note-away',noteDismissed);
  syncEntryControls();
  refreshDeskLabels();
}
// Reuse the compact desk when browser chrome or a safe area reduces usable height.
// Updating the existing media lists keeps their cascade order and full-size text.
function fitDeskToViewport(){
  if(typeof getComputedStyle!=='function'||!document.styleSheets)return;
  if(compactMediaLists===null){
    compactMediaLists=[];
    for(const sheet of Array.from(document.styleSheets)){
      try{for(const rule of Array.from(sheet.cssRules||[]))if(rule.media&&/^\(max-width:\s*389px\)$/.test(rule.media.mediaText))compactMediaLists.push(rule.media);}catch{}
    }
  }
  const style=getComputedStyle(desk),top=Math.max(0,parseFloat(style.paddingTop)||0),bottom=Math.max(0,parseFloat(style.paddingBottom)||0),threshold=Math.ceil(843+top+bottom);
  if(threshold!==compactHeightThreshold){
    for(const media of compactMediaLists)media.mediaText='(max-width: 389px), (max-height: '+threshold+'px)';
    compactHeightThreshold=threshold;
  }
  return{threshold,rules:compactMediaLists.length};
}
function cacheGeometry(){
  const r=desk.getBoundingClientRect(),b=board.getBoundingClientRect();if(!b.width||!b.height)return;
  resizeBoard(b.width,b.height,devicePixelRatio||1);
  geometry.beads=Array.from({length:boardRows},(_,y)=>Array.from({length:boardColumns},(_,x)=>({x:b.left-r.left+(x+.5)*b.width/boardColumns,y:b.top-r.top+(y+.5)*b.height/boardRows})));
  geometry.cell=Math.min(b.width/boardColumns,b.height/boardRows);geometry.boardRect={x:b.left-r.left,y:b.top-r.top,width:b.width,height:b.height};
  const garage=document.querySelector('.garage').getBoundingClientRect(),compact=r.width<390,cw=compact?35:44,ch=compact?46:63;
  geometry.corridorY=b.bottom-r.top+geometry.cell*.9;geometry.curbY=garage.top-r.top+geometry.cell*.9;
  geometry.trunkMin=r.width*.28;geometry.trunkMax=r.width*.68;geometry.doors=[];
  geometry.slots=slotViews.map(({bay},slot)=>{const q=bay.getBoundingClientRect(),x=q.left+q.width/2-r.left,y=q.top+ch*.475-r.top;geometry.doors[slot]={x:x-cw*.44,y};return{x:x-cw*.1,y};});
  fx.resize(r.width,r.height,Math.min(devicePixelRatio||1,2));fx.spriteAtlas=spriteAtlas;fx.spriteCell=spriteCell;fx.spriteIndices=spriteIndices;
  for(const p of fx.particles){const from=geometry.beads[p.row][p.column],to=geometry.slots[p.slot];p.fromX=from.x;p.fromY=from.y;p.toX=to.x;p.toY=to.y;p.cellSize=geometry.cell;p.boardBottom=geometry.boardRect.y+geometry.boardRect.height;p.size=Math.max(12,geometry.cell*1.65);p.route=passengerRoute(p);p.routeLength=p.route.reduce((n,q,i,all)=>i?n+Math.hypot(q.x-all[i-1].x,q.y-all[i-1].y):0,0);}
  fx.impacts=[];geometryDirty=false;
}

function playMotion(element,keyframes,options){
  if(!element||motion.matches||!element.animate)return null;
  const animation=element.animate(keyframes,options);activeAnimations.add(animation);
  animation.finished.then(()=>activeAnimations.delete(animation),()=>activeAnimations.delete(animation));
  if(presentationPaused)animation.pause();return animation;
}
function finished(animation){return animation?animation.finished.catch(()=>{}):Promise.resolve();}
function setPresentationPaused(paused,now){
  if(paused===presentationPaused)return;
  fx.setPaused(paused,now);
  if(paused)pausedAt=now;else{const shift=Math.max(0,now-pausedAt);for(const c of visualSlots)if(c&&c.phase!=='parked')c.phaseStart+=shift;}
  presentationPaused=paused;lastCollect=lastFrame=now;
  for(const a of activeAnimations){try{paused?a.pause():a.play();}catch{}}
}
function clearAutoEffects(){
  animationEpoch++;collectionEpoch++;cancelEntryWork();terminalShown=null;fx.clear();desk.classList?.remove?.('has-walkers');for(const view of slotViews){view?.bay?.classList?.remove?.('approach');view?.car?.classList?.remove?.('door-open');}for(const a of activeAnimations)a.cancel();activeAnimations.clear();
}
function visualCar(car){return car?{...copy(car),phase:'parked',phaseStart:0,pendingArrivals:0,logicalDone:false,spawnAt:performance.now(),lastArrival:0}:null;}
function resetPresentation(){
  clearAutoEffects();visualSlots=engine.state.slots.map(visualCar);renderParking(undefined,true);syncBoard(engine.state.grid);renderQueue();renderStatus();geometryDirty=true;lastLogicStatus=engine.state.status;
}
function pulseArrival(slot){
  const view=slotViews[slot],v=visualSlots[slot];if(v){v.lastArrival=frameTime;setMood(view.car,'collecting');sound('arrival',v.color);catGesture('pleased');}
  for(const [name,element,frames] of [
    ['hit',view.bay,[{translate:'0 0',backgroundColor:'#f8e7a944'},{translate:'0 1.5px',offset:.4},{translate:'0 0',backgroundColor:'transparent'}]],
    ['chomp',view.car,[{scale:'1 1'},{scale:'1.06 .94',offset:.45},{scale:'1 1'}]],
    ['pop',view.counter,[{scale:1},{scale:1.18,offset:.4},{scale:1}]]
  ]){
    view.feedback[name]?.cancel();element.classList.add(name);const a=playMotion(element,frames,{duration:150});view.feedback[name]=a;
    finished(a).then(()=>{if(view.feedback[name]===a)element.classList.remove(name);});
  }
}
// BEGIN ARRIVAL_MODEL
let cohortSerial=0;
function passengerRoute(p){
  const origin=geometry.beads[0][0],dx=geometry.beads[0][1].x-origin.x,dy=geometry.beads[1][0].y-origin.y;
  const points=(p.path?.length?p.path:[{x:p.column,y:p.row},{x:p.column,y:geometry.beads.length}]).map(q=>({x:origin.x+q.x*dx,y:origin.y+q.y*dy}));
  const exit=points[points.length-1],lane=p.cohort?(p.cohortIndex||0)%3:0,corridor=(geometry.corridorY??exit.y+geometry.cell*.4)+lane*geometry.cell*.22,curb=(geometry.curbY??p.toY-geometry.cell*2)-lane*geometry.cell*.22;
  const door=geometry.doors?.[p.slot]??{x:p.toX-geometry.cell,y:p.toY},min=geometry.trunkMin??door.x,max=geometry.trunkMax??door.x,base=Math.max(min,Math.min(max,door.x));
  // Three narrow paths only on the clear apron; the engine's grid route is
  // untouched. Companions spread their shoulders, then merge at their own door.
  const width=p.cohort?Math.max(0,Math.min(max-min,geometry.cell*1.8)):0,trunk=Math.max(min,Math.min(max-width,base-width/2))+lane*width/2;
  points.push({x:exit.x,y:corridor},{x:trunk,y:corridor},{x:trunk,y:curb},{x:door.x,y:curb},{x:door.x,y:door.y},{x:p.toX,y:p.toY});return points;
}
function emitQa(event){if(typeof qaEvents!=='undefined'&&qaEvents){qaEvents.push(event);if(qaEvents.length>2048)qaEvents.shift();}}
function syncBoardingState(slot){
  const pending=!!visualSlots[slot]?.pendingArrivals,view=slotViews[slot];view?.bay?.classList?.toggle?.('approach',pending);view?.car?.classList?.toggle?.('door-open',pending);
  desk.classList?.toggle?.('has-walkers',fx.count>0||visualSlots.some(c=>c?.pendingArrivals>0));refreshCarProgress(slot);
}

function processAutoResult(result,now=frameTime){
  if(!result.removed.length){maybeRevealTerminal();return;}
  const groups=new Map(),done=new Set(result.departed.map(car=>car.id)),cohortId=++cohortSerial;
  for(const bead of result.removed){
    const v=visualSlots[bead.slot];if(!v||v.id!==bead.carId)throw new Error('collected bead has no matching visual car');
    if(!groups.has(bead.carId))groups.set(bead.carId,{slot:bead.slot,car:v,count:0,index:0});groups.get(bead.carId).count++;
  }
  // Register the whole cohort before add(): reduced motion can deliver inside
  // add itself. Every visible seat is either still logical or already in flight.
  for(const group of groups.values()){
    const v=group.car;if(v.pendingArrivals+group.count>v.remaining)throw new Error('cohort exceeds remaining seats');
    v.pendingArrivals+=group.count;if(done.has(v.id))v.logicalDone=true;
  }
  syncBoard(engine.state.grid,result.removed);$('remaining').textContent='还剩 '+engine.state.remaining+' 位';fx.max=140;
  emitQa({type:'cohort',cohortId,at:now,count:result.removed.length,cars:[...groups].map(([carId,g])=>({carId,slot:g.slot,count:g.count}))});
  for(const bead of result.removed){
    const group=groups.get(bead.carId),index=group.index++,from=geometry.beads[bead.y][bead.x],to=geometry.slots[bead.slot];
    const launchDelay=motion.matches?0:Math.floor(index/4)*(speed===2?18:25)+(index%4)*3;
    const p={fromX:from.x,fromY:from.y,toX:to.x,toY:to.y,column:bead.x,row:bead.y,path:bead.path,paletteColor:bead.color,color:PALETTE[bead.color].hex,slot:bead.slot,carId:bead.carId,epoch:animationEpoch,t:now+launchDelay,duration:(speed===2?750:900)+Math.min(200,Math.max(0,(bead.path?.length||2)-2)*9),size:Math.max(12,geometry.cell*1.65),gaitMs:speed===2?125:170,cellSize:geometry.cell,boardBottom:geometry.boardRect?geometry.boardRect.y+geometry.boardRect.height:undefined,cohort:cohortId,cohortId,cohortIndex:index,cohortSize:group.count,boardGap:speed===2?45:65};
    p.route=passengerRoute(p);const launched=fx.add(p);if(!launched.accepted)throw new Error('passenger capacity must be reserved before tick');
    if(typeof qaEvents!=='undefined'&&qaEvents)emitQa({type:'launch',id:launched.id,at:now,departureAt:p.t,launchDelay,cohortId,cohortIndex:index,cohortSize:group.count,carId:bead.carId,slot:bead.slot,row:bead.y,column:bead.x,x:from.x,y:from.y,path:copy(bead.path||[]),route:copy(p.route),duration:p.duration});
  }
  for(const group of groups.values())syncBoardingState(group.slot);
  if(result.departed.length||result.status!==lastLogicStatus){lastLogicStatus=result.status;renderStatus();updateBoardLabel();}
}
function receiveBead(p,now=frameTime){
  const v=visualSlots[p.slot];if(p.epoch!==animationEpoch||!v||v.id!==p.carId||v.phase!=='parked')return;
  v.pendingArrivals--;v.remaining--;const view=slotViews[p.slot];view.counter.textContent=v.remaining;
  view.bay.setAttribute('aria-label','P'+(p.slot+1)+'，'+names[v.color]+'，还需'+v.remaining+'位');
  pulseArrival(p.slot);vibrate(6);haptic?.play();syncBoardingState(p.slot);emitQa({type:'arrival',id:p.id,at:now,carId:p.carId,slot:p.slot,row:p.row,column:p.column,remaining:v.remaining});
  if(v.logicalDone&&v.pendingArrivals===0&&v.remaining===0){
    v.phase='gulp';v.phaseStart=now;view.feedback.chomp?.cancel();onCarGulp(p.slot);
    playMotion(view.car,[{scale:'1 1'},{scale:'1.08 .92',offset:.55},{scale:'1 1'}],{duration:120});
  }
  maybeRevealTerminal();
}
function processDepartures(now){
  for(let slot=0;slot<visualSlots.length;slot++){
    const v=visualSlots[slot];if(!v)continue;
    if(v.phase==='gulp'&&now-v.phaseStart>=(motion.matches?0:120)){
      v.phase='depart';v.phaseStart=now;onCarDeparture(slot);
      playMotion(slotViews[slot].car,[{translate:'0 0',opacity:1},{translate:'0 -70px',opacity:0}],{duration:420,easing:'ease-in'});vibrate(18);
      playMotion(desk,[{translate:'0 0'},{translate:'2px 0'},{translate:'-2px 0'},{translate:'0 0'}],{duration:160});
    }
    if(v.phase==='depart'&&now-v.phaseStart>=(motion.matches?0:420)){
      visualSlots[slot]=null;renderParking([slot]);renderStatus();save();
    }
  }
  maybeRevealTerminal();
}
function maybeRevealTerminal(){
  const status=engine.state.status,key=animationEpoch+':'+status;
  if(status==='playing'||terminalShown===key||busy||presentationPaused||fx.count||visualSlots.some(c=>c&&c.pendingArrivals))return;
  if(status==='won'&&visualSlots.some(Boolean))return;
  terminalShown=key;revealResult();
}
// END ARRIVAL_MODEL
function revealResult(){
  renderStatus();updateBoardLabel();save();
  if(engine.state.status==='lost'){sound('lost');setMood(document.querySelector('.cat'),'calling');vibrate(20);say('车库满了。点拖车，免费拖走3辆；也能用铅笔撤回。');playMotion($('rescue'),[{translate:'45px 0'},{translate:'0 0'}],{duration:400});}
  else if(engine.state.status==='won'){sound('win');setMood(document.querySelector('.cat'),'proud');say('这一幅，收好了。');showWon();}
}
// BEGIN ENTRY_REQUESTS
// Accepted taps reserve real space; repeated taps on the same car share one request.
const entryControl={queue:[],active:null,serial:0,rescuePending:false,feedbackText:'',feedbackUntil:0};
function entryControlBusy(){return (busy&&!entryControl.active)||entryControl.rescuePending;}
function freePhysicalSlotCount(){return engine.state.slots.reduce((n,car,slot)=>n+(!car&&!visualSlots[slot]?1:0),0);}
function settleEntryRequest(request,ok,reason='cancelled'){
  if(request.settled)return;request.settled=true;request.resolve(ok);
  if(!ok)emitQa({type:'entry-cancelled',requestId:request.id,lane:request.lane,carId:request.carId,reason,at:performance.now()});
}
function cancelQueuedEntries(reason='cancelled'){
  const pending=entryControl.queue.splice(0);for(const request of pending)settleEntryRequest(request,false,reason);return pending.length;
}
function cancelEntryWork(reason='reset'){
  cancelQueuedEntries(reason);const active=entryControl.active;
  if(active){entryControl.active=null;busy=false;settleEntryRequest(active,false,reason);}
  entryControl.rescuePending=false;entryControl.feedbackText='';entryControl.feedbackUntil=0;
}
function dispatch(lane,expectedCarId=null){
  const id=++entryControl.serial,head=engine.state.queues?.[lane]?.[0],carId=expectedCarId||head?.id;
  emitQa({type:'entry-request',requestId:id,lane,carId,at:performance.now()});
  const reject=(reason,text)=>{entryFeedback(text,reason);emitQa({type:'entry-rejected',requestId:id,lane,carId,reason,at:performance.now()});return Promise.resolve(false);};
  if(document.hidden||presentationPaused||!$('overlay').hidden)return reject('paused','歇一会儿，回桌再点');
  if(entryControlBusy())return reject('rescue','拖车在忙，等一下');
  const duplicate=[entryControl.active,...entryControl.queue].find(request=>request&&request.carId===carId&&request.epoch===animationEpoch);
  if(duplicate){entryFeedback('这辆已经排好了','merged');emitQa({type:'entry-merged',requestId:id,into:duplicate.id,lane,carId,at:performance.now()});return duplicate.promise;}
  if(!head)return reject('empty','这条车道收工啦');
  if(head.id!==carId)return reject('changed','这辆已出发，再点新车');
  if(engine.state.status!=='playing')return reject(engine.state.status,engine.state.status==='lost'?'5位都停了，叫拖车':'这一幅已收好');
  const free=freePhysicalSlotCount();
  if(free<=entryControl.queue.length)return reject(free===0?'full':'reserved',free===0?'5位都停了':'空位已排好，等一下');
  let resolve;const promise=new Promise(done=>{resolve=done;}),request={id,lane,carId,epoch:animationEpoch,resolve,promise,settled:false};
  entryControl.queue.push(request);emitQa({type:'entry-accepted',requestId:id,lane,carId,at:performance.now()});
  entryFeedback(entryControl.active?'已排队，等前车让一让':'已接单，开进空位','accepted');renderStatus();void pumpEntryRequests();return promise;
}
async function pumpEntryRequests(){
  if(entryControl.active||busy||entryControl.rescuePending)return;
  if(document.hidden||presentationPaused||!$('overlay').hidden||engine.state.status!=='playing'){cancelQueuedEntries('not-playing');renderStatus();return;}
  const request=entryControl.queue.shift();if(!request)return;
  const slot=firstPhysicalFreeSlot(),head=engine.state.queues?.[request.lane]?.[0];
  if(request.epoch!==animationEpoch||head?.id!==request.carId||slot<0){settleEntryRequest(request,false,'stale');entryFeedback('这辆已变，重新点一下','changed');renderStatus();void pumpEntryRequests();return;}
  entryControl.active=request;busy=true;let ok=false;
  try{ok=await enterCar(request,slot);}
  finally{
    const current=entryControl.active===request;
    if(current){entryControl.active=null;busy=false;renderStatus();if(ok&&typeof advanceAutoCollection==='function')advanceAutoCollection(performance.now(),true);maybeRevealTerminal();}
    settleEntryRequest(request,ok,request.epoch===animationEpoch?'entry-failed':'reset');
    if(current){if(document.hidden||presentationPaused||!$('overlay').hidden)cancelQueuedEntries('paused');else void pumpEntryRequests();}
  }
}
async function enterCar(request,slot){
  const lane=request.lane,before=engine.snapshot(),source=$('queue').querySelector('[data-lane="'+lane+'"] > .car'),rect=source?.getBoundingClientRect();
  const result=engine.dispatch(lane,slot);if(!result.ok){entryFeedback(result.reason==='lost'?'5位都停了，叫拖车':'等车位腾出来吧',result.reason);return false;}
  history.push(before);if(history.length>40)history.shift();noteDismissed=true;
  const epoch=animationEpoch;visualSlots[result.slot]=visualCar(result.car);visualSlots[result.slot].entering=true;
  renderParking([result.slot]);renderQueue();renderStatus();updateBoardLabel();vibrate(12);save();
  emitQa({type:'entry-start',requestId:request.id,lane,carId:request.carId,slot:result.slot,at:performance.now()});
  const destination=slotViews[result.slot].car;
  if(rect&&destination&&!motion.matches){
    const end=destination.getBoundingClientRect(),r=desk.getBoundingClientRect(),ghost=destination.cloneNode(true);ghost.classList.add('travelling-car');
    ghost.style.cssText+=';left:'+(end.left-r.left)+'px;top:'+(end.top-r.top)+'px;width:'+end.width+'px;height:'+end.height+'px;';desk.append(ghost);destination.style.opacity='0';
    await finished(playMotion(ghost,[{transform:'translate('+(rect.left-end.left)+'px,'+(rect.top-end.top)+'px)'},{transform:'translate(0,0)'}],{duration:300,easing:'ease-out'}));ghost.remove();destination.style.opacity='';
  }
  if(epoch!==animationEpoch)return false;
  await finished(playMotion(destination,[{translate:'0 0'},{translate:'0 2px'},{translate:'0 0'}],{duration:120}));
  if(epoch!==animationEpoch)return false;
  visualSlots[result.slot].entering=false;refreshCarProgress(result.slot);sound('dispatch',result.car.color);catGesture('watching');
  emitQa({type:'entry-end',requestId:request.id,lane,carId:request.carId,slot:result.slot,at:performance.now()});return true;
}
// END ENTRY_REQUESTS
async function rescue(){
  if(!$('overlay').hidden||entryControlBusy()||engine.state.status==='won'||!engine.state.slots.some(Boolean))return;
  cancelQueuedEntries('rescue');
  if(entryControl.active){
    const epoch=animationEpoch,active=entryControl.active;entryControl.rescuePending=true;renderStatus();entryFeedback('等车停好，再叫拖车','rescue');
    await active.promise;
    if(epoch!==animationEpoch||!entryControl.rescuePending||document.hidden||!$('overlay').hidden)return;
    entryControl.rescuePending=false;renderStatus();
  }
  if(blocked()||engine.state.status==='won'||!engine.state.slots.some(Boolean))return;
  if(fx.count){busy=true;renderStatus();say('等这几位上车，再叫拖车。');const token=animationEpoch;while(fx.count&&token===animationEpoch)await new Promise(resolve=>requestAnimationFrame(resolve));if(token!==animationEpoch)return;busy=false;if(!engine.state.slots.some(Boolean)){renderStatus();return;}}
  cancelQueuedEntries('rescue');clearAutoEffects();checkpoint();const before=engine.snapshot(),result=engine.rescue(3),epoch=animationEpoch;
  visualSlots=before.state.slots.map(visualCar);renderParking(undefined,true);busy=true;renderStatus();save();vibrate(18);sound('rescue');say('拖走3辆，腾点地方。');
  await Promise.all(result.departed.map((c,i)=>finished(playMotion(slotViews[c.slot].car,[{translate:'0 0'},{translate:'140px -50px',opacity:0}],{duration:650,delay:i*80,easing:'ease-in-out'}))));
  if(epoch!==animationEpoch)return;visualSlots=engine.state.slots.map(visualCar);renderParking(undefined,true);syncBoard(engine.state.grid);busy=false;lastCollect=performance.now();renderStatus();say('车位腾出来了。');maybeRevealTerminal();
}
function undo(){if(entryControlBusy()||!$('overlay').hidden||!history.length)return;engine.restore(history.pop());resetPresentation();lastCollect=performance.now();save();say('擦掉上一步，重新来。');}
function focusables(){return [...$('modal').querySelectorAll('button:not(:disabled),input:not(:disabled),[tabindex="0"]')];}
function openModal(kind,title,body,actions){
  if(entryControlBusy())return;document.querySelectorAll?.('.win-confetti').forEach(layer=>layer.remove());const cancelled=cancelQueuedEntries('modal');if(cancelled)body='<p class="entry-cancel-note">待入位的'+cancelled+'辆已取消，回桌后可再点。</p>'+body;collectionEpoch++;if($('overlay').hidden)returnFocus=document.activeElement;modalKind=kind;
  $('modal').innerHTML=(["postcards","album","pause"].includes(kind)?'<button type="button" class="paper-close" data-action="resume" aria-label="'+(engine.state.status==='won'?'回到收好纸卡':'回到桌上')+'">×</button>':'')+'<h1 id="paper-title">'+title+'</h1>'+body+'<div class="paper-actions">'+actions+'</div>';$('modal').setAttribute('aria-labelledby','paper-title');$('modal').setAttribute('aria-modal','true');
  $('overlay').hidden=false;scene.inert=true;setPresentationPaused(true,performance.now());syncAudioPause();renderStatus();save();(focusables()[0]||$('modal')).focus();
}
function closeModal(){collectionEpoch++;$('overlay').hidden=true;scene.inert=false;modalKind='';setPresentationPaused(document.hidden,performance.now());syncAudioPause();audio.unlock();renderStatus();(returnFocus?.isConnected?returnFocus:board).focus();}
const action=(id,text)=>'<button type="button" data-action="'+id+'">'+text+'</button>';
function confirmRestart(){openModal('restart','换张新纸？','<p>这张会从头铺，已经收好的珠子也会回到盘里。</p>',action('resume','先不换')+action('restart-confirm','换张新纸'));}
function restart(){closeModal();engine=newLevelEngine(currentLevel);elapsed=0;history=[];setBoardLevel(currentLevel);resetPresentation();updateDeskArt();lastCollect=performance.now();save();say('今天也开张了。');}
function formatTime(seconds){const n=Math.floor(seconds);return Math.floor(n/60)+'分'+String(n%60).padStart(2,'0')+'秒';}

// BEGIN CLICK_ONLY_INPUT
let tapRecord=null,lastTouch=-Infinity;
function beginTap(x,y,lane,now,carId=null){tapRecord={x,y,lane,carId,at:now,moved:false,ended:false,allowed:false};}
function moveTap(x,y){if(tapRecord&&!tapRecord.ended&&Math.hypot(x-tapRecord.x,y-tapRecord.y)>8)tapRecord.moved=true;}
function finishTap(x,y,now){if(!tapRecord)return;moveTap(x,y);tapRecord.allowed=!tapRecord.moved&&now-tapRecord.at<450;tapRecord.ended=true;tapRecord.end=now;}
function acceptQueueClick(event,lane,now){
  if(event.detail===0){tapRecord=null;return true;}
  const record=tapRecord;tapRecord=null;
  return !record||(record.lane===lane&&record.ended&&record.allowed&&now-record.end<700);
}
// END CLICK_ONLY_INPUT
$('queue').addEventListener('mousedown',e=>{if(e.button!==0||performance.now()-lastTouch<800)return;const b=e.target.closest('[data-lane]');if(b)beginTap(e.clientX,e.clientY,Number(b.dataset.lane),performance.now(),b.querySelector(':scope > .car')?.dataset.carId);});
window.addEventListener('mousemove',e=>moveTap(e.clientX,e.clientY),{passive:true});
window.addEventListener('mouseup',e=>{if(performance.now()-lastTouch>=800)finishTap(e.clientX,e.clientY,performance.now());},{passive:true});
$('queue').addEventListener('touchstart',e=>{lastTouch=performance.now();const b=e.target.closest('[data-lane]'),t=e.touches[0];if(b&&t)beginTap(t.clientX,t.clientY,Number(b.dataset.lane),lastTouch,b.querySelector(':scope > .car')?.dataset.carId);},{passive:true});
$('queue').addEventListener('touchmove',e=>{const t=e.touches[0];if(t)moveTap(t.clientX,t.clientY);},{passive:true});
$('queue').addEventListener('touchend',e=>{lastTouch=performance.now();const t=e.changedTouches[0];if(t)finishTap(t.clientX,t.clientY,lastTouch);},{passive:true});
$('queue').addEventListener('touchcancel',()=>{if(tapRecord){tapRecord.allowed=false;tapRecord.ended=true;}},{passive:true});
$('queue').addEventListener('click',e=>{const b=e.target.closest('[data-lane]'),carId=e.detail===0?null:tapRecord?.carId;if(b&&!b.disabled&&acceptQueueClick(e,Number(b.dataset.lane),performance.now())){if(carId)dispatch(Number(b.dataset.lane),carId);else dispatch(Number(b.dataset.lane));}});
$('parking').addEventListener('click',e=>{const b=e.target.closest('[data-slot]');if(blocked()||!b)return;const c=visualSlots[Number(b.dataset.slot)];say(c?names[c.color]+'会自己收，收满就走。':'点公路上的车，就会自动入位。');});
$('modal').addEventListener('click',e=>{
  const button=e.target.closest('button');if(!button||button.disabled)return;
  if(button.dataset.level!=null){requestLevel(Number(button.dataset.level));return;}
  if(button.dataset.replay!=null){switchLevel(Number(button.dataset.replay),true);return;}
  if(button.dataset.paste!=null){pasteSticker(Number(button.dataset.paste));return;}
  if(button.dataset.export!=null){exportSticker(Number(button.dataset.export));return;}
  if(button.dataset.share!=null){exportSticker(Number(button.dataset.share),true);return;}
  if(button.dataset.classicExport!=null){exportSticker(Number(button.dataset.classicExport),false,true);return;}
  if(button.dataset.classicShare!=null){exportSticker(Number(button.dataset.classicShare),true,true);return;}
  const id=button.dataset.action;
  if(id==='resume')resumeGameOrResult();
  else if(id==='phone')installOnPhone();
  else if(id==='vibration'){vibration=!vibration;haptic.setEnabled(vibration);if(vibration)haptic.unlock();button.textContent='轻震动：'+(vibration?'开':'关');save();}
  else if(id==='sound')toggleSound(button);
  else if(id==='restart-confirm')restart();else if(id==='restart')confirmRestart();else if(id==='postcards')showPostcards();else if(id==='album')showAlbum();else if(id==='paste-current')pasteSticker(currentLevel);else if(id==='next')nextPostcard();
});
$('modal').addEventListener('input',e=>{if(e.target.id==='sound-volume'){audio.setVolume(Number(e.target.value)/100);$('sound-volume-value').textContent=Math.round(audio.volume*100)+'%';}});
$('modal').addEventListener('change',e=>{if(e.target.id==='sound-volume')save();});
$('speed').addEventListener('click',()=>{if(entryControlBusy()||!$('overlay').hidden)return;speed=speed===1?2:1;lastCollect=performance.now();renderStatus();save();say(speed===1?'慢慢来。':'快一点。');});
$('undo').addEventListener('click',undo);$('rescue').addEventListener('click',rescue);$('restart').addEventListener('click',confirmRestart);$('radio').addEventListener('click',showPause);$('postcards').addEventListener('click',showPostcards);
$('album').addEventListener('click',()=>showAlbum());
$('got-it').addEventListener('click',()=>{noteDismissed=true;renderStatus();save();inviteFirstLane();say('开始吧，点一辆小车。');});
document.addEventListener('keydown',e=>{
  if(!$('overlay').hidden){if(e.key==='Tab'){const items=focusables(),i=items.indexOf(document.activeElement);if(e.shiftKey&&i<=0){e.preventDefault();items.at(-1)?.focus();}else if(!e.shiftKey&&i===items.length-1){e.preventDefault();items[0]?.focus();}}else if(e.key==='Escape'){e.preventDefault();resumeGameOrResult();}else if(/^[1-4uph]$/i.test(e.key))e.preventDefault();return;}
  if(e.repeat)return;audio.unlock();haptic.unlock();if(/^[1-4]$/.test(e.key)){e.preventDefault();dispatch(Number(e.key)-1);}else if(!entryControlBusy()&&e.key.toLowerCase()==='u'){e.preventDefault();undo();}else if(!entryControlBusy()&&(e.key.toLowerCase()==='p'||e.key==='Escape')){e.preventDefault();showPause();}
});
document.addEventListener('focusin',e=>{if(!$('overlay').hidden&&!$('modal').contains(e.target))(focusables()[0]||$('modal')).focus();});
function advanceAutoCollection(now,force=false){
  const interval=speed===2?160:240;
  if(busy||presentationPaused||document.hidden||!$('overlay').hidden||engine.state.status!=='playing'||(typeof entryControl!=='undefined'&&entryControl.rescuePending)||visualSlots.some(car=>car?.entering)){lastCollect=now;return;}
  fx.max=140;const seats=engine.state.slots.reduce((n,car)=>n+(car?.remaining||0),0),budget=Math.min(seats,Math.max(0,fx.max-fx.count));
  if(!budget){lastCollect=now;return;}
  if(!force&&now-lastCollect<interval)return;lastCollect=now;processAutoResult(engine.tick(budget),now);
}
function frame(now){
  frameTime=now;setPresentationPaused(document.hidden||!$('overlay').hidden,now);
  if(geometryDirty){cacheGeometry();if(geometryDirty){lastCollect=lastFrame=now;requestAnimationFrame(frame);return;}}fx.frame(now);
  if(!presentationPaused){if(engine.state.status==='playing')elapsed+=Math.min((now-lastFrame)/1000,.1);processDepartures(now);advanceAutoCollection(now);updateCharacters(now);}lastFrame=now;
  if(now-lastApronTick>180){refreshApronLive();lastApronTick=now;}
  if(now-lastSave>4000){save();lastSave=now;}requestAnimationFrame(frame);
}
audio=new DeskAudio();loadCampaignState();haptic=new HapticCue({enabled:vibration});
fx=new ParticleLayer($('fx'),{onArrival:p=>receiveBead(p,frameTime),reducedMotion:motion.matches,max:speed===2?6:4});
fitDeskToViewport();createParking();setBoardLevel(currentLevel);resetPresentation();updateDeskArt();cacheGeometry();
document.addEventListener('click',()=>{audio.unlock();haptic.unlock();},{capture:true});
document.addEventListener('pointerdown',()=>{audio.unlock();haptic.unlock();},{capture:true,passive:true});
document.addEventListener('touchend',()=>{audio.unlock();haptic.unlock();},{capture:true,passive:true});
window.addEventListener('resize',()=>{fitDeskToViewport();geometryDirty=true;});
motion.addEventListener?.('change',event=>{
  fx.setReducedMotion(event.matches,performance.now());
  if(event.matches){for(const animation of activeAnimations)animation.cancel();activeAnimations.clear();}
});
window.addEventListener('pagehide',()=>{cancelQueuedEntries('pagehide');save();});
window.addEventListener('storage',event=>{if(event.key===CLASSIC_STORAGE){classicCollection.cache=null;refreshDeskLabels();if(modalKind==='album')showAlbum(false);}});
document.addEventListener('visibilitychange',()=>{const now=performance.now();setPresentationPaused(document.hidden||!$('overlay').hidden,now);syncAudioPause();if(document.hidden){entryControl.rescuePending=false;if(!entryControlBusy()&&$('overlay').hidden&&engine.state.status==='playing')showPause();else cancelQueuedEntries('hidden');save();}});
requestAnimationFrame(frame);maybeRevealTerminal();

let phoneInstallPrompt=null;
function setupMobileShell(){
  if(location.protocol!=='https:'&&location.protocol!=='http:')return;
  for(const [rel,href] of [['manifest','manifest.webmanifest'],['apple-touch-icon','icons/icon-192.png']]){
    const link=document.createElement('link');link.rel=rel;link.href=new URL(href,location.href).href;document.head.appendChild(link);
  }
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();phoneInstallPrompt=event;});
  if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register(new URL('sw.js',location.href),{scope:'./',updateViaCache:'none'}).catch(()=>{});
}
async function installOnPhone(){
  if(phoneInstallPrompt){const prompt=phoneInstallPrompt;phoneInstallPrompt=null;try{await prompt.prompt();await prompt.userChoice;}catch{}return;}
  if(document.documentElement.requestFullscreen&&!document.fullscreenElement){try{await document.documentElement.requestFullscreen();return;}catch{}}
  say('用浏览器菜单“添加到主屏幕”，下次就能整屏打开。');
}
setupMobileShell();
// Opt-in local QA readout. No metrics leave the device and normal play has no HUD.
if(new URLSearchParams(location.search).get('fps')==='1'){
  const hud=document.createElement('output');hud.id='phone-fps';hud.setAttribute('aria-live','off');document.body.appendChild(hud);
  let start=0,first=0,last=0,frames=0,slow=0,clicks=0;
  document.getElementById('queue').addEventListener('click',()=>clicks++,{capture:true});
  function samplePhoneFrame(now){
    if(document.hidden){start=first=last=frames=slow=clicks=0;requestAnimationFrame(samplePhoneFrame);return;}
    if(!start){start=now;hud.textContent='手机帧率：准备中';}
    if(now-start<1000){requestAnimationFrame(samplePhoneFrame);return;}
    if(!first)first=now;
    if(last&&now-last>50)slow++;last=now;frames++;
    const elapsed=now-first,fps=elapsed?(frames-1)*1000/elapsed:0;
    if(frames%30===0||elapsed>=20000)hud.textContent=(elapsed>=20000?'20秒平均':'采样 '+Math.floor(elapsed/1000)+' / 20秒')+'：'+fps.toFixed(1)+' fps\n慢帧 '+slow+' · 点击 '+clicks;
    if(elapsed<20000)requestAnimationFrame(samplePhoneFrame);
  }
  requestAnimationFrame(samplePhoneFrame);
}

// Read-only QA is opt-in, has no production HUD and never overrides game rules.
if(qaEvents){
  Object.defineProperty(window,'__catshopQA',{value:Object.freeze({
    snapshot(){const now=presentationPaused?pausedAt:performance.now(),r=desk.getBoundingClientRect();return{status:engine.state.status,remaining:engine.state.remaining,level:currentLevel,fxCount:fx.count,speed,paused:presentationPaused,entries:{active:entryControl.active?{id:entryControl.active.id,lane:entryControl.active.lane,carId:entryControl.active.carId}:null,queued:entryControl.queue.map(q=>({id:q.id,lane:q.lane,carId:q.carId})),reserved:visualSlots.filter(Boolean).length+entryControl.queue.length,rescuePending:entryControl.rescuePending},slots:visualSlots.map(c=>c?{id:c.id,color:c.color,remaining:c.remaining,phase:c.phase,pendingArrivals:c.pendingArrivals}:null),walkers:fx.particles.map(p=>{const q=fx._sample(p,Math.max(0,now-p.t));return{id:p.id,carId:p.carId,slot:p.slot,row:p.row,column:p.column,x:q.x,y:q.y,heading:q.heading,stage:q.stage,pose:q.pose,distance:q.distance,size:p.size,totalDuration:p.totalDuration,cohortId:p.cohortId,cohortIndex:p.cohortIndex,cohortSize:p.cohortSize,departureAt:p.t,boardingAt:p.boardingAt,flowDelay:p.flowDelay||0};}),geometry:{boardRect:copy(geometry.boardRect),corridorY:geometry.corridorY,curbY:geometry.curbY,doors:copy(geometry.doors),obstacles:[...document.querySelectorAll('[data-walk-obstacle]')].filter(n=>{const c=getComputedStyle(n);return !n.hidden&&c.display!=='none'&&c.visibility!=='hidden';}).map(n=>{const q=n.getBoundingClientRect();return{id:n.id||n.className,x:q.left-r.left,y:q.top-r.top,width:q.width,height:q.height};})}};},
    events(){return copy(qaEvents);}
  }),configurable:false,writable:false});
}
