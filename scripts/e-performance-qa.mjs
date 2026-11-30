import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

// A single bounded run. The E workload retains the C.4 protocol: first enabled lane every
// 650ms, rescue on loss, 390x844 / DPR2, default motion, 1s idle warmup.
const flags={};
for(let i=2;i<process.argv.length;i++){
  const key=process.argv[i];
  if(!['--file','--cpu','--duration','--trace','--out'].includes(key)||!process.argv[i+1])throw Error('Invalid argument: '+key);
  flags[key]=process.argv[++i];
}
const cpu=Number(flags['--cpu']||4),duration=Number(flags['--duration']||10000);
if(![1,4].includes(cpu)||(cpu===1&&duration!==20000)||(cpu===4&&duration!==10000))throw Error('E acceptance requires --cpu 1 --duration 20000 or --cpu 4 --duration 10000');
const minimumFps=cpu===4?55:59;
if(flags['--trace']&&!['true','false'].includes(flags['--trace']))throw Error('--trace must be true or false');
const traced=flags['--trace']==='true',file=resolve(flags['--file']||'dist/single.html'),out=resolve(flags['--out']||'qa/e-perf');
await mkdir(out,{recursive:true});
const bytes=await readFile(file),profile=await mkdtemp(join(tmpdir(),'catshop-e-perf-'));
const storageKey=/^const STORAGE = '([^']+)'/m.exec(bytes.toString())?.[1];if(!storageKey)throw Error('No declared campaign storage key');
const report={storageKey,version:'E',purpose:'E steady-state performance acceptance; no engine or game-rule overrides',startedAt:new Date().toISOString(),file,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,cpuRate:cpu,requestedDurationMs:duration,traced,
  environment:'Installed desktop Chrome headless; isolated temporary profile; 390x844, DPR2, mobile=false. Synthetic button clicks; not phone FPS or native audio QA.',
  workload:'Original 650ms first-enabled-lane driver; rescue on loss; 1000ms idle warmup before CPU throttle. No warmed gameplay or altered rules.',
  thresholds:{minimumFps,longTasks:0},actionCarIdSelector:':scope > .car',status:'RUNNING'};
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
 '--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=390,844','about:blank',
],{stdio:['ignore','ignore','pipe']});
let chromeLog='',client,traceStarted=false,profilerStarted=false;
chrome.stderr.on('data',b=>chromeLog+=b);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const deadline=setTimeout(()=>{report.status='GLOBAL_TIMEOUT';chrome.kill('SIGKILL');},duration+90000);
class CDP{
 constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=[];this.waiters=[];
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=this.pending.get(m.id);if(!p)return;clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else{this.events.push(m);for(const w of [...this.waiters])if(w.method===m.method){clearTimeout(w.timer);this.waiters.splice(this.waiters.indexOf(w),1);w.resolve(m.params);}}});
 }
 static async open(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('WebSocket timeout')),10000);ws.addEventListener('open',()=>{clearTimeout(t);resolve();},{once:true});ws.addEventListener('error',e=>{clearTimeout(t);reject(e);},{once:true});});return new CDP(ws);}
 send(method,params={},timeout=20000){const id=++this.next;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(method+' timed out'));},timeout);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}));});}
 event(method,timeout=30000){return new Promise((resolve,reject)=>{const w={method,resolve,reject};w.timer=setTimeout(()=>{this.waiters.splice(this.waiters.indexOf(w),1);reject(Error(method+' event timed out'));},timeout);this.waiters.push(w);});}
 async eval(expression,timeout=20000){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},timeout);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
 close(){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('CDP closed'));}for(const w of this.waiters){clearTimeout(w.timer);w.reject(Error('CDP closed'));}this.pending.clear();this.waiters=[];this.ws.close();}
}
async function wait(c,expression,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await c.eval(expression))return;await sleep(80);}throw Error('Timed out: '+expression);}
async function traceToFile(c){const complete=c.event('Tracing.tracingComplete');await c.send('Tracing.end');traceStarted=false;const {stream}=await complete;const chunks=[];try{for(;;){const r=await c.send('IO.read',{handle:stream,size:1048576});chunks.push(Buffer.from(r.data,r.base64Encoded?'base64':'utf8'));if(r.eof)break;}}finally{await c.send('IO.close',{handle:stream});}await writeFile(join(out,'trace.json'),Buffer.concat(chunks));return'trace.json';}
try{
 let port;
 for(let n=0;n<150;n++){if(chrome.exitCode!==null)throw Error('Chrome exited: '+chromeLog.slice(-1200));try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}}
 if(!port)throw Error('Chrome did not start: '+chromeLog.slice(-1200));
 const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT',signal:AbortSignal.timeout(10000)})).json();
 client=await CDP.open(target.webSocketDebuggerUrl);const c=client;
 await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');
 await c.send('WebAudio.enable').catch(()=>{});
 await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:false});
 const seed=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`try{localStorage.removeItem(${JSON.stringify(storageKey)});localStorage.removeItem('catshop-desk-b-v1');}catch{}`});
 await c.send('Page.navigate',{url:pathToFileURL(file).href});await c.send('Page.bringToFront');
 await wait(c,"document.readyState==='complete'&&!!document.getElementById('queue')?.children.length");
 await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:seed.identifier});
 await c.eval("document.getElementById('got-it')?.click();document.fonts.ready");
 const warmupStart=await c.eval('performance.now()');await sleep(1000);
 report.startup=await c.eval(`(()=>{const n=performance.getEntriesByType('navigation')[0];return{timeOrigin:performance.timeOrigin,collectedAtPerformanceMs:performance.now(),warmupStartPerformanceMs:${warmupStart},requestedIdleWarmupMs:1000,navigation:n?{type:n.type,startTime:n.startTime,duration:n.duration,fetchStart:n.fetchStart,responseStart:n.responseStart,responseEnd:n.responseEnd,domInteractive:n.domInteractive,domContentLoadedEventStart:n.domContentLoadedEventStart,domContentLoadedEventEnd:n.domContentLoadedEventEnd,domComplete:n.domComplete,loadEventStart:n.loadEventStart,loadEventEnd:n.loadEventEnd}:null,paint:performance.getEntriesByType('paint').map(p=>({name:p.name,startTime:p.startTime,duration:p.duration})),note:'Navigation, loading, onboarding dismissal and idle warmup run at CPU1x, matching the original harness. Requested throttle is applied only after this startup sample.'};})()`);
 report.initial=await c.eval(`(()=>{const s=JSON.parse(localStorage.getItem(${JSON.stringify(storageKey)})||'null'),level=s?.currentLevel??0;return{visibility:document.visibilityState,remaining:document.getElementById('remaining').textContent,status:document.getElementById('desk').dataset.status,currentLevel:level,moves:s?.levels?.[level]?.snapshot?.state?.moves??0,savedSettings:s?.settings??null,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,userActivation:navigator.userActivation?{isActive:navigator.userActivation.isActive,hasBeenActive:navigator.userActivation.hasBeenActive}:null};})()`);
 report.throttle={rate:cpu,beforeApplyPerformanceMs:await c.eval('performance.now()'),appliedAfterStartupAndWarmup:true};
 await c.send('Emulation.setCPUThrottlingRate',{rate:cpu});
 report.throttle.afterApplyPerformanceMs=await c.eval('performance.now()');
 if(traced){
  await c.send('Profiler.enable');await c.send('Profiler.setSamplingInterval',{interval:1000});await c.send('Profiler.start');profilerStarted=true;
  await c.send('Tracing.start',{categories:'toplevel,devtools.timeline,v8,blink.user_timing,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack',transferMode:'ReturnAsStream'});traceStarted=true;
 }
 report.measurement=await c.eval(`new Promise(resolve=>{
  const start=performance.now(),frames=[],tasks=[],actions=[],visibilityChanges=[];let ticks=0,clicks=0,rescues=0,moves=${report.initial.moves};
  const state=()=>({status:document.getElementById('desk').dataset.status,busy:document.getElementById('desk').getAttribute('aria-busy'),remaining:document.getElementById('remaining').textContent,parked:document.querySelectorAll('#parking .parked').length,moves});
  const onVisibility=()=>visibilityChanges.push({at:performance.now()-start,visibility:document.visibilityState});document.addEventListener('visibilitychange',onVisibility);
  const collect=list=>{for(const e of list)if(e.startTime>=start&&e.duration>50)tasks.push({start:e.startTime-start,duration:e.duration,name:e.name,attribution:[...(e.attribution||[])].map(a=>({name:a.name,containerType:a.containerType,containerName:a.containerName,containerId:a.containerId}))});};
  const observer=new PerformanceObserver(list=>collect(list.getEntries()));observer.observe({type:'longtask'});
  performance.mark('e-bench-start');
  const driver=setInterval(()=>{
   const at=performance.now()-start,before=state();ticks++;let action='idle',lane=null,carId=null,button;
   if(!document.getElementById('overlay').hidden)action='overlay';
   else if(before.status==='lost'){button=document.getElementById('rescue');if(!button.disabled){action='rescue';rescues++;}else action='rescue-disabled';}
   else{button=document.querySelector('#queue [data-lane]:not([disabled])');if(button){action='dispatch';lane=Number(button.dataset.lane);carId=button.querySelector(':scope > .car')?.dataset.carId;clicks++;}else action='no-enabled-lane';}
   performance.mark('e-action-'+ticks+'-'+action+'-start');const clickStart=performance.now();if(action==='rescue'||action==='dispatch')button.click();const synchronousClickMs=performance.now()-clickStart;
   const after=state();if(action==='dispatch'&&before.busy!=='true'&&after.busy==='true'){moves++;after.moves=moves;}
   performance.mark('e-action-'+ticks+'-'+action+'-end');
   actions.push({tick:ticks,at,action,lane,carId,synchronousClickMs,before,after});
  },650);
  function frame(t){frames.push(t);if(t-start<${duration})return requestAnimationFrame(frame);
   clearInterval(driver);collect(observer.takeRecords());observer.disconnect();document.removeEventListener('visibilitychange',onVisibility);performance.mark('e-bench-end');
   const intervals=frames.slice(1).map((x,i)=>x-frames[i]),sorted=[...intervals].sort((a,b)=>a-b),quantile=q=>sorted[Math.min(sorted.length-1,Math.floor(sorted.length*q))];
   resolve({startPerformanceMs:start,startTimeOrigin:performance.timeOrigin,durationMs:t-start,measuredFrameSpanMs:frames.at(-1)-frames[0],frames:frames.length,fps:(frames.length-1)*1000/(frames.at(-1)-frames[0]),p95FrameMs:quantile(.95),p99FrameMs:quantile(.99),maxFrameMs:Math.max(...intervals),slowFrames25ms:intervals.filter(x=>x>25).length,slowFrames50ms:intervals.filter(x=>x>50).length,frameIntervalsMs:intervals,longTasks:tasks.length,longestTaskMs:Math.max(0,...tasks.map(x=>x.duration)),tasks,clickAttempts:clicks,rescues,actions,visibilityChanges,finalState:state(),movesProvenance:'Observed accepted dispatches (busy false to true), cross-checked against saved moves after measurement; no storage parsing in measured action loop'});
  }requestAnimationFrame(frame);
 })`,duration+30000);
 if(profilerStarted){const {profile:cpuProfile}=await c.send('Profiler.stop');profilerStarted=false;await writeFile(join(out,'cpu-profile.json'),JSON.stringify(cpuProfile));report.cpuProfile='cpu-profile.json';}
 if(traceStarted)report.trace=await traceToFile(c);
 report.final=await c.eval(`(()=>{const s=JSON.parse(localStorage.getItem(${JSON.stringify(storageKey)})||'null'),level=s?.currentLevel??0;return{visibility:document.visibilityState,userAgent:navigator.userAgent,savedMoves:s?.levels?.[level]?.snapshot?.state?.moves??null,savedSettings:s?.settings??null,currentLevel:level,boardUses:document.querySelectorAll('#board use').length,boardCanvas:!!document.getElementById('board-canvas'),width:innerWidth,scrollWidth:document.documentElement.scrollWidth,userActivation:navigator.userActivation?{isActive:navigator.userActivation.isActive,hasBeenActive:navigator.userActivation.hasBeenActive}:null};})()`);
 report.audio={contexts:c.events.filter(e=>e.method.startsWith('WebAudio.')).map(e=>({method:e.method,params:e.params})),note:'Read-only WebAudio events; synthetic .click() does not grant native user activation. No audio-unlock override.'};
 report.errors=c.events.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails);
 report.movesMatchSaved=report.measurement.finalState.moves===report.final.savedMoves;
 const gate=report.measurement.fps>=minimumFps&&report.measurement.longTasks===0&&report.initial.visibility==='visible'&&report.final.visibility==='visible'&&!report.measurement.visibilityChanges.length&&!report.errors.length&&report.movesMatchSaved;
 report.gatePass=traced?null:gate;report.status=traced?'DIAGNOSTIC_TRACE_ONLY':gate?'E_DESKTOP_GATE_PASS_DEVICE_PENDING':'E_DESKTOP_GATE_NOT_MET';
 const shot=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,'final.png'),Buffer.from(shot.data,'base64'));
}catch(error){report.status='ERROR';report.error=String(error.stack||error);process.exitCode=1;}
finally{
 if(traceStarted&&client)try{report.trace=await traceToFile(client);}catch(e){report.traceError=String(e);}
 if(profilerStarted&&client)try{const p=await client.send('Profiler.stop');await writeFile(join(out,'cpu-profile.json'),JSON.stringify(p.profile));}catch{}
 client?.close();chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(2000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');clearTimeout(deadline);
 report.finishedAt=new Date().toISOString();await writeFile(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');await rm(profile,{recursive:true,force:true}).catch(()=>{});
 console.log(JSON.stringify({version:report.version,status:report.status,minimumFps,cpuRate:cpu,requestedDurationMs:duration,fps:report.measurement?.fps,longTasks:report.measurement?.longTasks,movesMatchSaved:report.movesMatchSaved,out}));
}
