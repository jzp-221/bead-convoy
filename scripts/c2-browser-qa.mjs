import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const flags=Object.fromEntries(process.argv.slice(2).reduce((a,v,i,s)=>i%2?a:[...a,[v,s[i+1]]],[]));
const out=resolve(flags['--out']||'qa/c2-browser');await mkdir(out,{recursive:true});
const baseline=resolve(flags['--baseline']||'../../outputs/archive/C.1-20261104/珠珠车队-即点即玩.html');
const origin=flags['--url']||'http://127.0.0.1:4194/';
const profile=await mkdtemp(join(tmpdir(),'catshop-c2-chrome-'));
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=390,844','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';chrome.stderr.on('data',b=>chromeLog+=b);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
class CDP{
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=[];ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else this.events.push(m);});}
  static async open(url){const ws=new WebSocket(url);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});return new CDP(ws);}
  send(method,params={}){const id=++this.next;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
}
let port;
for(let n=0;n<100;n++){try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);break;}catch{await sleep(100);}}
if(!port)throw Error('Chrome did not start: '+chromeLog.slice(-1000));
async function page(url,{reset=false,width=390,height=844,dpr=2,mobile=false}={}){
 const target=await(await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();const c=await CDP.open(target.webSocketDebuggerUrl);
 await c.send('Page.enable');await c.send('Runtime.enable');await c.send('Network.enable');
 await c.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile});
 if(reset)await c.send('Page.addScriptToEvaluateOnNewDocument',{source:"try{localStorage.removeItem('catshop-desk-c-v2');localStorage.removeItem('catshop-desk-b-v1');}catch{}"});
 await c.send('Page.navigate',{url});await c.send('Page.bringToFront');
 await wait(c,"document.readyState==='complete'&&!!document.getElementById('queue')?.children.length");return c;
}
async function wait(c,expression,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await c.eval(expression))return;await sleep(80);}throw Error('Timed out: '+expression);}
async function close(c){await c.send('Page.navigate',{url:'about:blank'});c.ws.close();}
async function shot(c,name){const r=await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(out,name),Buffer.from(r.data,'base64'));}
async function bench(name,url,rate,duration){
 const c=await page(url,{reset:true});await c.eval("document.getElementById('got-it')?.click();document.fonts.ready");await sleep(1000);await c.send('Emulation.setCPUThrottlingRate',{rate});
 const result=await c.eval(`new Promise(resolve=>{const start=performance.now(),frames=[],tasks=[];let clicks=0,rescues=0;const observer=new PerformanceObserver(list=>{for(const e of list.getEntries())if(e.startTime>=start&&e.duration>50)tasks.push({start:e.startTime-start,duration:e.duration});});observer.observe({type:'longtask'});const driver=setInterval(()=>{if(!document.getElementById('overlay').hidden)return;if(document.getElementById('desk').dataset.status==='lost'){const b=document.getElementById('rescue');if(!b.disabled){b.click();rescues++;}return;}const b=document.querySelector('#queue [data-lane]:not([disabled])');if(b){b.click();clicks++;}},650);function frame(t){frames.push(t);if(t-start<${duration})return requestAnimationFrame(frame);clearInterval(driver);observer.disconnect();const intervals=frames.slice(1).map((t,i)=>t-frames[i]).sort((a,b)=>a-b);resolve({durationMs:t-start,frames:frames.length,fps:(frames.length-1)*1000/(frames.at(-1)-frames[0]),p95FrameMs:intervals[Math.floor(intervals.length*.95)],longTasks:tasks.length,longestTaskMs:Math.max(0,...tasks.map(x=>x.duration)),tasks,clickAttempts:clicks,rescues,remaining:document.getElementById('remaining').textContent,parked:document.querySelectorAll('#parking .parked').length,boardUses:document.querySelectorAll('#board use').length,boardCanvas:!!document.getElementById('board-canvas')});}requestAnimationFrame(frame);})`);
 result.name=name;result.cpuRate=rate;result.visibility=await c.eval('document.visibilityState');result.userAgent=await c.eval('navigator.userAgent');result.browser='Installed Chrome, isolated headless profile; desktop rendering, not a phone';result.errors=c.events.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails.text);await shot(c,name+'.png');await close(c);console.log(JSON.stringify({stage:name,fps:result.fps,longTasks:result.longTasks}));return result;
}
const report={version:'C.2',environment:'macOS installed Chrome headless, isolated temporary profile; no device measurements',userProvidedC1:{normal20s:{fps:60.09,longTasks:0},cpu4x:{fps:59.28},provenance:'User-provided; paired measurements below use this harness'},pending:['iPhone 20s and 10-minute physical-device QA','Android 20s and 10-minute physical-device QA','native OS image sharing','subjective sound and mute switch'],paired:[],layouts:[]};
try{
 report.paired.push(await bench('c1-normal',pathToFileURL(baseline).href,1,20000));
 report.paired.push(await bench('c1-cpu4x',pathToFileURL(baseline).href,4,10000));
 report.paired.push(await bench('c2-normal',pathToFileURL(resolve('dist/single.html')).href,1,20000));
 report.paired.push(await bench('c2-cpu4x',pathToFileURL(resolve('dist/single.html')).href,4,10000));
 for(const [width,height]of[[390,844],[375,812],[320,568]]){
  const c=await page(pathToFileURL(resolve('dist/single.html')).href,{reset:true,width,height,dpr:3,mobile:true});
  const layout=await c.eval(`({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,canvasWidth:document.getElementById('board-canvas').width,boardWidth:document.getElementById('board').getBoundingClientRect().width,uses:document.querySelectorAll('#board use').length,targets:[...document.querySelectorAll('#queue button,#parking button')].map(b=>{const r=b.getBoundingClientRect();return{label:b.getAttribute('aria-label'),width:r.width,height:r.height,left:r.left,right:r.right};}),errors:[]})`);
  layout.viewport=width+'x'+height;layout.pass=layout.scrollWidth<=width&&layout.targets.every(r=>r.width>=43.9&&r.height>=43.9&&r.left>=0&&r.right<=width)&&layout.canvasWidth<=Math.ceil(layout.boardWidth*2)&&layout.uses===0;
  await shot(c,'c2-'+width+'.png');report.layouts.push(layout);await close(c);
 }
 const c=await page(origin);await c.eval("document.getElementById('got-it')?.click()");
 await c.eval("document.querySelector('#queue [data-lane=\"0\"]').click()");await wait(c,"parseInt(document.getElementById('remaining').textContent.match(/\\d+/)[0])<1216");
 await wait(c,"document.querySelectorAll('#parking .parked').length===0");report.firstCar='PASS: dispatched through UI, beads collected, final car departed';
 await c.eval("document.getElementById('postcards').click()");report.postcards=await c.eval("[...document.querySelectorAll('[data-level]')].map(b=>b.textContent)");await c.eval("document.querySelector('[data-action=resume]').click()");
 for(let n=0;n<12;n++){
  if(await c.eval("document.getElementById('desk').dataset.status==='lost'"))break;
  await wait(c,"!document.querySelector('#queue [data-lane=\"0\"]').disabled");await c.eval("document.querySelector('#queue [data-lane=\"0\"]').click()");
  let previous=-1,stable=0;while(stable<1400){await sleep(100);const now=await c.eval("document.getElementById('remaining').textContent");stable=now===previous?stable+100:0;previous=now;}
 }
 await wait(c,"document.getElementById('desk').dataset.status==='lost'",10000);report.beforeRescue=await c.eval("({status:document.getElementById('desk').dataset.status,slots:document.querySelectorAll('#parking .parked').length})");await shot(c,'c2-5of5.png');
 await c.eval("document.getElementById('rescue').click()");await wait(c,"document.getElementById('desk').dataset.status==='playing'&&document.querySelectorAll('#parking .parked').length===2");report.afterRescue=await c.eval("({status:document.getElementById('desk').dataset.status,slots:document.querySelectorAll('#parking .parked').length})");await shot(c,'c2-rescue2.png');
 await wait(c,"!!navigator.serviceWorker.controller",20000);report.pwa=await c.eval("navigator.serviceWorker.ready.then(async r=>({scope:r.scope,caches:await caches.keys(),manifest:!!document.querySelector('link[rel=manifest]'),nativeShareAPI:typeof navigator.share==='function'}))");
 await c.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});await c.send('Page.reload');await wait(c,"document.readyState==='complete'&&document.querySelectorAll('#queue button').length===4");report.pwa.offlineReload='PASS';await shot(c,'c2-offline.png');await close(c);
 const normal=report.paired[2],cpu=report.paired[3];report.desktopGate=normal.longTasks===0&&normal.fps>=59.5&&cpu.fps>=55&&normal.fps>=report.paired[0].fps-.5&&cpu.fps>=report.paired[1].fps-.5&&report.layouts.every(r=>r.pass);
 report.status=report.desktopGate?'DESKTOP_PASS_DEVICE_PENDING':'DESKTOP_GATE_FAILED';
}catch(error){report.status='FAILED';report.error=String(error);console.error(error.stack);}finally{await writeFile(join(out,'c-perf.json'),JSON.stringify(report,null,2)+'\n');chrome.kill('SIGTERM');console.log('Report: '+join(out,'c-perf.json'));}
if(report.status==='FAILED'||report.status==='DESKTOP_GATE_FAILED')process.exitCode=1;
