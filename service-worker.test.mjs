import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('./dist/sw.js',import.meta.url),'utf8');
function worker({badAsset=null,outside=false}={}){
  const origin='https://game.example',handlers={},records=new Map(),fetches=[];let offline=false,waiting=0;
  const cache={async put(request,response){const url=typeof request==='string'?request:request.url;records.set(url,{response:new Response(await response.arrayBuffer(),{status:response.status,headers:response.headers}),redirected:response.redirected});}};
  const context=vm.createContext({URL,Headers,Response,Map,Set,Promise,Error,
    Request:class{constructor(input,options){return new Request(new URL(input,origin+'/'),options);}},
    self:{location:{origin},registration:{scope:origin+'/'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting(){waiting++;},clients:{claim(){}}},
    caches:{open:async()=>cache,keys:async()=>[],delete:async()=>true,match:async key=>records.get(String(key))?.response.clone()},
    fetch:async request=>{if(offline)throw Error('offline');const url=request.url||String(request);fetches.push(url);const path=new URL(url).pathname,redirected=path.endsWith('.html');const response=new Response(path.includes('classic')?'classic-page':path.includes('single')?'single-page':'asset:'+path,{status:path===badAsset?404:200,headers:{'content-type':redirected?'text/html':'text/plain',...(redirected?{'content-encoding':'gzip','content-length':'123'}:{})}});Object.defineProperties(response,{url:{value:outside&&path.includes('classic')?'https://other.example/classic':url.replace(/\.html$/,'')},redirected:{value:redirected}});return response;},
  });vm.runInContext(source,context);
  return{records,fetches,get waiting(){return waiting;},offline(){offline=true;},
    async install(){let pending;handlers.install({waitUntil:p=>pending=p});await pending;},
    async page(path,mode='navigate'){let pending;handlers.fetch({request:{url:origin+path,method:'GET',mode},respondWith:p=>pending=p,waitUntil(){}});return pending?await pending:null;},
  };
}
test('precache stores canonicalized HTML as fresh non-redirected responses',async()=>{
  const w=worker();await w.install();assert.equal(w.waiting,1);
  assert.ok(!w.fetches.includes('https://game.example/classic'),'precache does not fetch an extensionless path absent on a static dev server');
  const entry=w.records.get('https://game.example/classic.html');assert.ok(entry);assert.equal(entry.redirected,false);
  assert.equal(entry.response.headers.get('content-encoding'),null);assert.equal(entry.response.headers.get('content-length'),null);assert.equal(entry.response.headers.get('content-type'),'text/html');
});
test('both HTML and canonical new/classic navigation routes remain available offline',async()=>{
  const w=worker();await w.install();w.offline();
  for(const path of ['/classic','/classic.html','/classic?old=1'])assert.equal(await(await w.page(path)).text(),'classic-page');
  for(const path of ['/single','/single.html','/single?new=1'])assert.equal(await(await w.page(path)).text(),'single-page');
  assert.equal(await w.page('/unrelated'),null,'unknown routes are not hijacked');
});
test('a missing or cross-origin installation asset cannot silently complete installation',async()=>{
  for(const options of [{badAsset:'/classic.html'},{outside:true}]){const w=worker(options);await assert.rejects(w.install(),/Offline asset unavailable/);assert.equal(w.waiting,0);}
});
