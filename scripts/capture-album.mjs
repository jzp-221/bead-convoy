import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const file = resolve('dist/single.html');
const out = resolve('../outputs/demo');
const framesDir = join(out, process.env.FRAMES_DIR || 'frames-album');
const STORAGE = 'catshop-desk-f-v1';
const WIDTH = 390, HEIGHT = 844, DPR = 2;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const url = pathToFileURL(file);
url.searchParams.set('qa', '1');
const READY = "document.readyState==='complete'&&document.querySelectorAll('#queue>button').length===4&&typeof __catshopQA?.snapshot==='function'";
const campaign = () => ({version: 2, currentLevel: 0, settings: {speed: 1, vibration: false, sound: false, volume: .35}, levels: {}, stickers: {}, noteDismissed: true});

class CDP {
  constructor(ws) { this.ws = ws; this.next = 0; this.pending = new Map(); this.events = []; ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id) { const p = this.pending.get(m.id); if (!p) return; clearTimeout(p.timer); this.pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } else if (m.method !== 'Page.screencastFrame') this.events.push(m); }); }
  static async open(url) { const ws = new WebSocket(url); await new Promise((r, j) => { const t = setTimeout(() => j(Error('CDP open timeout')), 10000); ws.addEventListener('open', () => { clearTimeout(t); r(); }, {once: true}); ws.addEventListener('error', j, {once: true}); }); return new CDP(ws); }
  send(method, params = {}, timeout = 60000) { const id = ++this.next; return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(Error(method + ' timeout')); }, timeout); this.pending.set(id, {resolve, reject, timer}); this.ws.send(JSON.stringify({id, method, params})); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
  close() { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(Error('CDP closed')); } this.pending.clear(); this.ws.close(); }
}
async function wait(c, expression, timeout = 30000) { const start = Date.now(); while (Date.now() - start < timeout) { const value = await c.eval(expression); if (value) return value; await sleep(30); } throw Error('Timed out: ' + expression); }
async function front(c) { await c.send('Target.activateTarget', {targetId: c.targetId}); await c.send('Page.bringToFront'); await wait(c, "!document.hidden&&document.visibilityState==='visible'", 3500); }
async function click(c, selector) { if (await c.eval('document.hidden')) await front(c); const p = await c.eval(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n||n.disabled)throw Error('Missing/disabled '+${JSON.stringify(selector)});n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`); await c.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}); await c.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...p, button: 'left', clickCount: 1}); await c.send('Input.dispatchMouseEvent', {type: 'mouseReleased', ...p, button: 'left', clickCount: 1}); }
async function reset(c) { const hook = await c.send('Page.addScriptToEvaluateOnNewDocument', {source: `localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(campaign()))});`}); await c.send('Page.navigate', {url: url.href}); await front(c); await wait(c, READY); await c.send('Page.removeScriptToEvaluateOnNewDocument', {identifier: hook.identifier}); await c.eval('document.fonts.ready'); }

async function main() {
  await rm(framesDir, {recursive: true, force: true});
  await mkdir(framesDir, {recursive: true});
  const profile = await mkdtemp(join(tmpdir(), 'catshop-album-'));
  const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=' + WIDTH + ',' + HEIGHT, '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--force-device-scale-factor=' + String(DPR), 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
  let c, log = '';
  chrome.stderr.on('data', b => log += b);
  try {
    let port;
    for (let n = 0; n < 150; n++) { if (chrome.exitCode !== null) throw Error(log.slice(-1200)); try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; } catch { await sleep(100); } }
    assert.ok(port, 'DevToolsActivePort');
    const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'})).json();
    c = await CDP.open(t.webSocketDebuggerUrl); c.targetId = t.id;
    await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Emulation.setFocusEmulationEnabled', {enabled: true}).catch(() => {});
    await c.send('Emulation.setDeviceMetricsOverride', {width: WIDTH, height: HEIGHT, deviceScaleFactor: DPR, mobile: true});
    await reset(c);
    await sleep(900);

    const frames = [];
    const writes = [];
    let origin = null;
    const onFrame = e => {
      const m = JSON.parse(e.data);
      if (m.method !== 'Page.screencastFrame') return;
      const p = m.params;
      const ts = p.metadata.timestamp * 1000;
      c.ws.send(JSON.stringify({id: ++c.next, method: 'Page.screencastFrameAck', params: {sessionId: p.sessionId}}));
      if (origin === null) origin = ts;
      const name = 'frame-' + String(frames.length).padStart(5, '0') + '.jpg';
      frames.push({file: name, timestampMs: Math.round(ts - origin)});
      writes.push(writeFile(join(framesDir, name), Buffer.from(p.data, 'base64')));
    };
    c.ws.addEventListener('message', onFrame);
    await c.send('Page.setWebLifecycleState', {state: 'active'}).catch(() => {});
    await c.send('Page.startScreencast', {format: 'jpeg', quality: 80, maxWidth: WIDTH * DPR, maxHeight: HEIGHT * DPR, everyNthFrame: 2});
    const start = Date.now();
    console.log('screencast armed');

    await sleep(700);
    await click(c, '#postcards');
    await wait(c, "!document.getElementById('overlay').hidden");
    await sleep(1500);
    await click(c, '#modal [data-level="1"]');
    await wait(c, "document.getElementById('overlay').hidden&&__catshopQA.snapshot().level===1");
    await sleep(1700);
    await click(c, '#postcards');
    await wait(c, "!document.getElementById('overlay').hidden");
    await sleep(1100);
    await click(c, '#modal [data-level="2"]');
    await wait(c, "document.getElementById('overlay').hidden&&__catshopQA.snapshot().level===2");
    await sleep(1500);
    const before = await c.eval('__catshopQA.snapshot().remaining');
    await click(c, '#queue>button[data-lane="0"]');
    await wait(c, `__catshopQA.snapshot().remaining<${before}`, 20000);
    await sleep(2200);

    const seconds = (Date.now() - start) / 1000;
    await c.send('Page.stopScreencast');
    c.ws.removeEventListener('message', onFrame);
    await Promise.all(writes);
    assert.ok(frames.length > 80, 'enough frames');
    const level = await c.eval('__catshopQA.snapshot().level');
    assert.equal(level, 2);
    const manifest = {capturedAt: new Date().toISOString(), width: WIDTH * DPR, height: HEIGHT * DPR, dpr: DPR, wallSeconds: seconds, frameCount: frames.length, frames};
    await writeFile(join(framesDir, 'frames.json'), JSON.stringify(manifest));
    console.log(JSON.stringify({status: 'ALBUM_CAPTURED', frameCount: frames.length, wallSeconds: seconds, durationMs: frames.at(-1)?.timestampMs, fps: (frames.length / (frames.at(-1).timestampMs / 1000)).toFixed(1)}, null, 2));
  } finally {
    c?.close();
    if (chrome.exitCode === null) { const exit = new Promise(r => chrome.once('exit', r)); chrome.kill('SIGTERM'); await Promise.race([exit, sleep(2000)]); if (chrome.exitCode === null) chrome.kill('SIGKILL'); }
    try { await rm(profile, {recursive: true, force: true, maxRetries: 6, retryDelay: 150}); } catch {}
  }
}

await main();
