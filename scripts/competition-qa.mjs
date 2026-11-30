import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {GameEngine} from '../dist/engine.js';
import {LEVELS} from '../dist/levels.js';

const file = resolve('dist/single.html');
const out = resolve('../outputs/competition-qa');
const STORAGE = 'catshop-desk-f-v1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const live = process.env.QA_URL || '';
const prefix = live ? 'live-' : 'competition-';
const url = live ? new URL(live) : pathToFileURL(file);
url.searchParams.set('qa', '1');
const READY = "document.readyState==='complete'&&document.querySelectorAll('#queue>button').length===4&&typeof __catshopQA?.snapshot==='function'";
const makeGame = index => new GameEngine({grid: LEVELS[index].rows.map(row => [...row].map(c => c === '.' ? null : c)), lanes: 4, slots: 5, maxCapacity: 28, seed: index + 7});
const campaign = snapshot => ({version: 2, currentLevel: 0, settings: {speed: 1, vibration: false, sound: false, volume: .35}, levels: snapshot ? {0: {snapshot, elapsed: 0, history: []}} : {}, stickers: {}, noteDismissed: true});

class CDP {
  constructor(ws) { this.ws = ws; this.next = 0; this.pending = new Map(); this.events = []; ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id) { const p = this.pending.get(m.id); if (!p) return; clearTimeout(p.timer); this.pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); } else this.events.push(m); }); }
  static async open(url) { const ws = new WebSocket(url); await new Promise((r, j) => { const t = setTimeout(() => j(Error('CDP open timeout')), 10000); ws.addEventListener('open', () => { clearTimeout(t); r(); }, {once: true}); ws.addEventListener('error', j, {once: true}); }); return new CDP(ws); }
  send(method, params = {}, timeout = 30000) { const id = ++this.next; return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(Error(method + ' timeout')); }, timeout); this.pending.set(id, {resolve, reject, timer}); this.ws.send(JSON.stringify({id, method, params})); }); }
  async eval(expression) { const r = await this.send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
  close() { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(Error('CDP closed')); } this.pending.clear(); this.ws.close(); }
}
async function wait(c, expression, timeout = 30000) { const start = Date.now(); while (Date.now() - start < timeout) { const value = await c.eval(expression); if (value) return value; await sleep(30); } throw Error('Timed out: ' + expression); }
async function front(c) { await c.send('Target.activateTarget', {targetId: c.targetId}); await c.send('Page.bringToFront'); await wait(c, "!document.hidden&&document.visibilityState==='visible'", 3500); }
async function click(c, selector) { if (await c.eval('document.hidden')) await front(c); const p = await c.eval(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n||n.disabled)throw Error('Missing/disabled '+${JSON.stringify(selector)});n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`); await c.send('Input.dispatchMouseEvent', {type: 'mouseMoved', ...p}); await c.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...p, button: 'left', clickCount: 1}); await c.send('Input.dispatchMouseEvent', {type: 'mouseReleased', ...p, button: 'left', clickCount: 1}); }
async function reset(c, snapshot = null) { const hook = await c.send('Page.addScriptToEvaluateOnNewDocument', {source: `localStorage.setItem(${JSON.stringify(STORAGE)},${JSON.stringify(JSON.stringify(campaign(snapshot)))});`}); await c.send('Page.navigate', {url: url.href}); await front(c); await wait(c, READY); await c.send('Page.removeScriptToEvaluateOnNewDocument', {identifier: hook.identifier}); await c.eval('document.fonts.ready'); }
async function state(c) { return c.eval(`(()=>{const q=__catshopQA.snapshot(),box=n=>{const r=n.getBoundingClientRect();return{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};return{at:performance.now(),qa:q,events:__catshopQA.events(),title:document.querySelector('.tray-title').textContent,viewport:{width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth},targets:[...document.querySelectorAll('#queue>button,#parking>button,#undo,#rescue,#restart')].map(box),board:box(document.getElementById('board')),overlay:!document.getElementById('overlay').hidden};})()`); }
async function shot(c, name) { const r = await c.send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false}); const path = join(out, name); await writeFile(path, Buffer.from(r.data, 'base64')); return path; }
function layout(s) { assert.equal(s.viewport.width, s.viewport.scrollWidth); assert.equal(s.targets.length, 12); for (const r of s.targets) { assert.ok(r.width >= 43.9 && r.height >= 43.9); assert.ok(r.left >= -.5 && r.right <= s.viewport.width + .5 && r.top >= -.5 && r.bottom <= s.viewport.height + .5, 'five bays, four lanes and three tools stay inside the viewport'); } }
function lostFixture() { const e = makeGame(0); for (let n = 0; n < 300 && e.state.status === 'playing'; n++) { const lane = e.state.queues[3].length ? 3 : e.state.queues.findIndex(q => q.length); if (lane < 0) break; e.dispatch(lane); while (e.state.status === 'playing' && e.tick(10000).removed.length); } assert.equal(e.state.status, 'lost'); assert.equal(e.state.slots.filter(Boolean).length, 5); return e.snapshot(); }

async function run(width, {play}) {
  const height = width === 390 ? 844 : 568;
  const profile = await mkdtemp(join(tmpdir(), 'catshop-competition-'));
  const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=' + width + ',' + height, 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
  let c, log = '';
  chrome.stderr.on('data', b => log += b);
  const r = {width, height, status: 'RUNNING', levels: []};
  const deadline = setTimeout(() => chrome.kill('SIGKILL'), play ? 420000 : 120000);
  try {
    let port;
    for (let n = 0; n < 150; n++) { if (chrome.exitCode !== null) throw Error(log.slice(-1000)); try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; } catch { await sleep(100); } }
    assert.ok(port);
    const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'})).json();
    c = await CDP.open(t.webSocketDebuggerUrl); c.targetId = t.id;
    await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable');
    await c.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 2, mobile: true});
    await reset(c);
    for (let index = 0; index < LEVELS.length; index++) {
      if (index) { await click(c, '#postcards'); await click(c, `#modal [data-level="${index}"]`); await wait(c, `__catshopQA.snapshot().level===${index}&&document.getElementById('overlay').hidden`); }
      const s = await state(c); layout(s);
      assert.equal(s.title, '第 0' + (index + 1) + ' 幅 · ' + (LEVELS[index].title || LEVELS[index].name));
      assert.equal(s.qa.remaining, makeGame(index).state.total);
      r.levels.push({index: index + 1, title: s.title, total: s.qa.remaining, viewport: s.viewport, board: s.board, image: await shot(c, `${prefix}${width}-level${index + 1}.png`)});
    }
    if (play) {
      await reset(c);
      const model = makeGame(0), seq = [];
      const start = Date.now();
      let firstGroup = false;
      for (let move = 0; move < 40 && model.state.status === 'playing'; move++) {
        const lane = model.hint().lane;
        assert.ok(Number.isInteger(lane), 'hint supplies a lane while playing');
        const sent = model.dispatch(lane);
        while (model.state.status === 'playing' && model.tick(10000).removed.length);
        seq.push(lane);
        await click(c, `#queue>button[data-lane="${lane}"]`);
        const remaining = model.state.remaining;
        if (!firstGroup) {
          firstGroup = true;
          await wait(c, `__catshopQA.snapshot().fxCount>1`, 12000);
          r.groupImage = await shot(c, `${prefix}${width}-group.png`);
        }
        await wait(c, `__catshopQA.snapshot().remaining===${remaining}`, 45000);
        await wait(c, `__catshopQA.snapshot().slots.filter(Boolean).length===${model.state.slots.filter(Boolean).length}`, 15000);
      }
      assert.equal(model.state.status, 'won');
      await wait(c, "__catshopQA.snapshot().status==='won'", 30000);
      r.play = {moves: seq.length, seconds: (Date.now() - start) / 1000, groupImage: r.groupImage, result: await shot(c, `${prefix}${width}-won.png`)};
      await sleep(1500);
      r.play.result = await shot(c, `${prefix}${width}-won.png`);
      const saved = await c.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE)}))`);
      assert.equal(saved.stickers['0'].completed, true);
      assert.equal(saved.stickers['0'].stats.beads, 480);
      r.play.sticker = saved.stickers['0'];
    }
    const loss = lostFixture();
    await reset(c, loss);
    await wait(c, "__catshopQA.snapshot().status==='lost'&&__catshopQA.snapshot().fxCount===0");
    const before = await state(c);
    assert.equal(before.qa.slots.filter(Boolean).length, 5);
    r.rescue = {before: await shot(c, `${prefix}${width}-lost.png`)};
    await click(c, '#rescue');
    await wait(c, "document.getElementById('desk').getAttribute('aria-busy')==='false'&&__catshopQA.snapshot().slots.filter(Boolean).length===2");
    const after = await state(c);
    assert.equal(after.qa.status, 'playing');
    r.rescue.after = await shot(c, `${prefix}${width}-rescue.png`);
    r.errors = c.events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails);
    r.external = c.events.filter(e => e.method === "Network.requestWillBeSent" && /^https?:/.test(e.params.request.url) && !e.params.request.url.startsWith(url.origin)).map(e => e.params.request.url);
    assert.equal(r.errors.length, 0); assert.equal(r.external.length, 0);
    r.status = 'PASS';
  } catch (error) {
    r.status = 'FAILED'; r.error = error.stack;
    try { if (c) { r.failure = await state(c); r.failureImage = await shot(c, `${prefix}${width}-failed.png`); } } catch {}
  } finally {
    clearTimeout(deadline); c?.close();
    if (chrome.exitCode === null) { const exit = new Promise(resolve => chrome.once('exit', resolve)); chrome.kill('SIGTERM'); await Promise.race([exit, sleep(2000)]); if (chrome.exitCode === null) chrome.kill('SIGKILL'); }
    try { await rm(profile, {recursive: true, force: true, maxRetries: 6, retryDelay: 150}); r.profileRemoved = true; } catch (error) { r.cleanupWarning = String(error); }
  }
  return r;
}

await mkdir(out, {recursive: true});
const report = {startedAt: new Date().toISOString(), file, url: url.href, method: live ? 'Fresh-profile headless Chrome on the public HTTPS URL, no cookies, trusted clicks, real engine hint play at 390x844, fresh campaign storage.' : 'Private headless Chrome, file:// single.html, trusted clicks, real engine hint play at 390x844, fresh campaign storage.', runs: [], status: 'RUNNING'};
const reportFile = join(out, live ? 'live-qa.json' : 'competition-qa.json');
try {
  report.runs.push(await run(390, {play: true}));
  report.runs.push(await run(320, {play: false}));
  assert.ok(report.runs.every(r => r.status === 'PASS'));
  report.status = live ? 'LIVE_QA_PASS' : 'COMPETITION_QA_PASS';
} catch (error) { report.status = 'FAILED'; report.error = error.stack; process.exitCode = 1; }
finally { report.finishedAt = new Date().toISOString(); await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify({status: report.status, report: reportFile, play: report.runs[0]?.play, rescue: report.runs.map(r => r.rescue ? 'PASS' : r.status)})); }
