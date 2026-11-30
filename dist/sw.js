const CACHE='catshop-offline-f-v1';
const ASSETS=['./','./index.html','./single.html','./classic.html','./style.css','./game.js','./engine.js','./levels.js','./manifest.webmanifest','./icons/icon-192.png','./icons/icon-512.png'];
const allowed=new Set(ASSETS.map(path=>new URL(path,self.registration.scope).href));
const aliases=new Map(['index','single','classic'].map(name=>[new URL('./'+name,self.registration.scope).href,new URL('./'+name+'.html',self.registration.scope).href]));
// Hosts may canonicalize *.html to extensionless pages. Keep a fresh Response
// for redirected navigations so the cached page is also usable offline.
async function cacheAsset(cache,asset){
  const request=new Request(asset,{cache:'reload'}),response=await fetch(request);
  if(!response.ok||new URL(response.url).origin!==self.location.origin)throw new Error('Offline asset unavailable');
  let stored=response;
  if(response.redirected){const headers=new Headers(response.headers);headers.delete('content-encoding');headers.delete('content-length');stored=new Response(response.body,{status:response.status,statusText:response.statusText,headers});}
  await cache.put(request,stored);
}
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>Promise.all(ASSETS.map(asset=>cacheAsset(cache,asset)))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('catshop-offline-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const key=new URL(event.request.url);key.search='';
  const cacheKey=aliases.get(key.href)||key.href;
  if(event.request.method!=='GET'||!allowed.has(cacheKey))return;
  event.respondWith(fetch(event.request).then(response=>{
    if(response.ok&&!response.redirected){const copy=response.clone();event.waitUntil(caches.open(CACHE).then(cache=>cache.put(cacheKey,copy)));}
    return response;
  }).catch(async()=>{const cached=await caches.match(cacheKey);if(cached)return cached;if(event.request.mode==='navigate')return caches.match(new URL('single.html',self.registration.scope));throw new Error('Offline asset unavailable');}));
});
