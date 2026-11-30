import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {PALETTE} from '../dist/levels.js';
const root=resolve(import.meta.dirname,'..'),out=resolve(process.argv[2]||join(root,'docs/acceptance/D.1-visual/color-metrics'));
await mkdir(out,{recursive:true});
const current=await readFile(join(root,'dist/game.js'),'utf8'),baseline=execFileSync('git',['show','6819964:dist/game.js'],{cwd:root,encoding:'utf8'});
function fn(source,name){const m=new RegExp('function\\s+'+name+'\\s*\\(').exec(source);if(!m)throw Error('Missing '+name);for(let end=source.indexOf('}',m.index);end>=0;end=source.indexOf('}',end+1)){const code=source.slice(m.index,end+1);try{new vm.Script('('+code+')');return code}catch{}}throw Error('Could not extract '+name);}
const oldSource=[fn(baseline,'beadRoundRect'),fn(baseline,'drawPersonSprite'),'return drawPersonSprite;'].join('\n');
const tone=current.match(/const PERSON_TONES=\{[\s\S]*?\n\};/);if(!tone)throw Error('Missing PERSON_TONES');
const newSource=[fn(current,'beadRoundRect'),tone[0],fn(current,'personTone'),fn(current,'drawPersonSprite'),'return {draw:drawPersonSprite,tone:personTone};'].join('\n');
const profile=await mkdtemp(join(tmpdir(),'catshop-d1-colors-')),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']});
let logs='',ws;chrome.stderr.on('data',b=>logs+=b);const deadline=setTimeout(()=>chrome.kill('SIGKILL'),45000);
try{
 let port;for(let n=0;n<100;n++){if(chrome.exitCode!==null)throw Error(logs.slice(-1000));try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break}catch{await sleep(50)}}if(!port)throw Error('Chrome port timeout');
 const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});let serial=0;const pending=new Map();
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});
 await send('Runtime.enable');
 const expression=`(()=>{const palette=${JSON.stringify(PALETTE)},oldDraw=(new Function(${JSON.stringify(oldSource)}))(),now=(new Function(${JSON.stringify(newSource)}))();
 const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
 const hsv=([r,g,b])=>{r/=255;g/=255;b/=255;const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;let h=0;if(d){h=max===r?(g-b)/d+(g<b?6:0):max===g?(b-r)/d+2:(r-g)/d+4;h*=60;}return{h,s:max?d/max:0,v:max};};
 const colored=new Set(['P','V','C','Y','B','G','O','R']);
 const variants=[{id:'D-old-stand',draw:oldDraw,walking:false,pose:0},{id:'D1-new-stand',draw:now.draw,walking:false,pose:0},{id:'D1-new-walk0',draw:now.draw,walking:true,pose:0},{id:'D1-new-walk1',draw:now.draw,walking:true,pose:1}];
 const keys=Object.keys(palette),sheet=document.createElement('canvas');sheet.width=keys.length*110;sheet.height=variants.length*130+25;const sctx=sheet.getContext('2d');sctx.fillStyle='#eee7d9';sctx.fillRect(0,0,sheet.width,sheet.height);const samples=[];
 variants.forEach((variant,row)=>{keys.forEach((key,col)=>{const c=document.createElement('canvas');c.width=c.height=100;const ctx=c.getContext('2d');ctx.scale(10,10);variant.draw(ctx,palette[key],variant.pose,variant.walking);const pixels=ctx.getImageData(0,0,100,100).data,target=hsv(rgb(variant.id==='D-old-stand'?palette[key].hex:now.tone(palette[key]).hex));let alpha=0,color=0,cream=0,nontransparent=0;
  for(let i=0;i<pixels.length;i+=4){const a=pixels[i+3]/255;if(!a)continue;alpha+=a;if(a>=.5)nontransparent++;const R=pixels[i],G=pixels[i+1],B=pixels[i+2],v=hsv([R,G,B]),dh=Math.min(Math.abs(v.h-target.h),360-Math.abs(v.h-target.h));if(colored.has(key)&&v.s>=.2&&dh<=25)color+=a;if(key!=='W'&&R>=225&&G>=220&&B>=200&&Math.max(R,G,B)-Math.min(R,G,B)<=50)cream+=a;}
  const metrics={variant:variant.id,color:key,logical_cell:'10x10',raster_size:'100x100',alpha_coverage:alpha/10000,nontransparent_coverage:nontransparent/10000,color_area_share:colored.has(key)?color/10000:null,pale_face_area_share:key!=='W'?cream/10000:null};samples.push({...metrics,png:c.toDataURL('image/png')});sctx.drawImage(c,col*110+5,row*130+20);sctx.fillStyle='#292521';sctx.font='12px monospace';sctx.fillText(variant.id+' '+key,col*110+2,row*130+126);});});
 return{samples,sheet:sheet.toDataURL('image/png')};})()`;
 const r=await send('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));const data=r.result.value;
 await writeFile(join(out,'native-canvas-comparison.png'),Buffer.from(data.sheet.split(',')[1],'base64'));
 for(const sample of data.samples){await writeFile(join(out,sample.variant+'-'+sample.color+'.png'),Buffer.from(sample.png.split(',')[1],'base64'));delete sample.png;}
 const variants=[...new Set(data.samples.map(s=>s.variant))],mean=(list,key)=>list.filter(s=>s[key]!==null).reduce((n,s)=>n+s[key],0)/list.filter(s=>s[key]!==null).length;
 const summary=variants.map(id=>{const s=data.samples.filter(s=>s.variant===id);return{variant:id,mean_alpha_coverage:mean(s,'alpha_coverage'),mean_chromatic_color_area_share:mean(s,'color_area_share'),mean_nonwhite_pale_face_area_share:mean(s,'pale_face_area_share')}});
 const report={status:'NATIVE_CANVAS_MEASUREMENT_COMPLETE',source:{baseline_commit:'6819964',baseline_game_sha256:createHash('sha256').update(baseline).digest('hex'),current_game_sha256:createHash('sha256').update(current).digest('hex')},method:'Actual shipped drawing functions extracted and executed unchanged on native Chrome Canvas2D in about:blank. Each logical10x10 glyph is drawn at100x100 for geometric coverage. PNG is canvas.toDataURL output; no image editing or resampling after export. This measures glyph geometry/tone, not full-board screenshot color accuracy or phone perception.',definitions:{alpha_coverage:'Sum(alpha/255)/10000 over the100x100 tile; full-cell denominator, transparent background.',nontransparent_coverage:'Fraction of tile pixels with alpha>=0.5.',chromatic_color_area_share:'Alpha-weighted tile fraction for P/V/C/Y/B/G/O/R with HSV saturation>=0.2 and hue distance<=25deg from the variant body tone. W/K/L excluded from this chromatic aggregate.',pale_face_area_share:'Alpha-weighted tile fraction with RGB>=225/220/200 and max-min<=50, excluding white color W. Broad skin/white-detail proxy, not semantic face segmentation.',opacity_boundary:'Both glyph functions rendered at full opacity to isolate geometry and tones. Old board additionally used0.82 opacity; that compositing loss is not included here.'},summary,samples:data.samples};
 await writeFile(join(out,'color-metrics.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,summary,out},null,2));
}finally{ws?.close();chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(1000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');clearTimeout(deadline);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
