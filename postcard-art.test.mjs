import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Blob, File } from 'node:buffer';
import vm from 'node:vm';
import { LEVELS, PALETTE, CLASSIC_LEVELS } from './dist/levels.js';
const totalFor=level=>level.rows.reduce((n,row)=>n+[...row].filter(c=>c!=='.').length,0);
const TOTAL=totalFor(LEVELS[0]);

const source = readFileSync(new URL('./dist/game.js', import.meta.url), 'utf8');

function actualConstant(name) {
  const match = source.match(new RegExp('^const\\s+' + name + '\\s*=.*;$', 'm'));
  assert.ok(match, 'actual game.js must define ' + name);
  return match[0];
}

// These functions contain strings/comments, but no regular-expression literals.
// Scan their real brace boundaries instead of copying their implementation.
function actualFunction(name) {
  const match = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(source);
  assert.ok(match, 'actual game.js must define ' + name);
  const opening = source.indexOf('{', match.index);
  let depth = 0, quote = '', lineComment = false, blockComment = false;
  for (let i = opening; i < source.length; i++) {
    const char = source[i], next = source[i + 1];
    if (lineComment) { if (char === '\n') lineComment = false; continue; }
    if (blockComment) { if (char === '*' && next === '/') { blockComment = false; i++; } continue; }
    if (quote) { if (char === '\\') i++; else if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue; }
    if (char === '/' && next === '/') { lineComment = true; i++; continue; }
    if (char === '/' && next === '*') { blockComment = true; i++; continue; }
    if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return source.slice(match.index, i + 1);
  }
  throw new Error('unclosed actual function ' + name);
}

const functionNames = [
  'artPreviewURL', 'artImage', 'carFace', 'carHTML', 'renderPostcardPNG', 'pngFile',
  'postcardMarkup', 'albumMarkup', 'levelProgress', 'pastedCount', 'formatTime',
  'beadRoundRect','drawPersonSprite','readLocal','classicCollection','classicPastedCount','classicAlbumMarkup',
];
const toneStart=source.indexOf('const PERSON_TONES='),toneEnd=source.indexOf('function drawPersonSprite(',toneStart);
assert.ok(toneStart>=0&&toneEnd>toneStart,'actual shared person/car display palette must exist');
const toneCode=source.slice(toneStart,toneEnd);
const extracted = ['CAR_SVG', 'names', 'levelTitles', 'previewCache', 'CAR_BASE']
  .map(actualConstant).concat(toneCode,functionNames.map(actualFunction)).join('\n');

class CanvasContextCommands {
  constructor() { this.calls = []; this.fillStyle = ''; this.strokeStyle = ''; this.lineWidth = 1; this.font = ''; }
  fillRect(x, y, width, height) { this.calls.push({ op: 'fillRect', x, y, width, height, color: this.fillStyle }); }
  strokeRect(x, y, width, height) { this.calls.push({ op: 'strokeRect', x, y, width, height, color: this.strokeStyle, lineWidth: this.lineWidth }); }
  fillText(text, x, y) { this.calls.push({ op: 'fillText', text, x, y, color: this.fillStyle, font: this.font }); }
  beginPath(){} moveTo(){} lineTo(){} arcTo(){} closePath(){} ellipse(){} arc(){}
  fill(){this.calls.push({op:'fill',color:this.fillStyle});}
  stroke(){this.calls.push({op:'stroke',color:this.strokeStyle,lineWidth:this.lineWidth});}
}

class CanvasStub {
  constructor(serial, { noContext = false, nullBlob = false } = {}) {
    this.serial = serial;
    this.width = this.height = 0;
    this.context = noContext ? null : new CanvasContextCommands();
    this.nullBlob = nullBlob;
    this.dataURLCalls = [];
    this.blobCalls = [];
  }
  getContext(type) { assert.equal(type, '2d'); return this.context; }
  toDataURL(type) {
    this.dataURLCalls.push(type);
    // This is a cache token, deliberately not encoded image data.
    return 'data:' + type + ';base64,' + Buffer.from('mock canvas ' + this.serial + ' ' + this.width + 'x' + this.height).toString('base64');
  }
  toBlob(callback, type) {
    this.blobCalls.push(type);
    // Test PNG export commands and File metadata, NOT actual PNG encoding or
    // decoder compatibility. Browser/export artifact QA must check real bytes.
    const blob = this.nullBlob ? null : new Blob(['mock canvas bytes ' + this.width + 'x' + this.height], { type });
    queueMicrotask(() => callback(blob));
  }
}

function campaignFixture({ completed = [], pasted = [], progress = {} } = {}) {
  return {
    version: 2,
    currentLevel: 0,
    levels: Object.fromEntries(Object.entries(progress).map(([index, state]) => [index, { snapshot: { state } }])),
    stickers: Object.fromEntries(completed.map(index => [index, {
      completed: true,
      pasted: pasted.includes(index),
      earnedAt: 1793664000000 + index,
      stats: { beads: totalFor(LEVELS[index]), moves: 104 + index, elapsed: 61 + index * 7 },
    }])),
  };
}

function fixture({ campaign = campaignFixture(), currentLevel = 0, canvasOptions = {}, state = {}, classic=null } = {}) {
  const canvases = [];
  const document = {
    createElement(tag) {
      assert.equal(tag, 'canvas', 'these pure render helpers do not create controls or read layout');
      const canvas = new CanvasStub(canvases.length, canvasOptions); canvases.push(canvas); return canvas;
    },
  };
  // Keep the live board empty. Exporting it accidentally would therefore fail
  // every original-row bead count/color assertion below.
  const engine = { state: { status: 'playing', total: TOTAL, collected: 121, remaining: TOTAL-121, grid: LEVELS[currentLevel].rows.map(row=>Array(row.length).fill(null)), ...state } };
  const oldRaw=classic?JSON.stringify(classic):null,storage={getItem:()=>oldRaw,setItem(){throw Error('art archive must not write old progress');}};
  const context = vm.createContext({ LEVELS, CLASSIC_LEVELS, PALETTE, document, campaign, currentLevel, engine, Blob, File, CLASSIC_STORAGE:'classic',localStorage:storage,location:{protocol:'https:'} });
  vm.runInContext(extracted + '\nglobalThis.artAPI={' + functionNames.join(',') + ',names,levelTitles,previewCache,personTone};', context);
  return { api: context.artAPI, context, canvases, engine };
}

const postcardCards = html => [...html.matchAll(/<button\b[^>]*class="postcard-choice[^\"]*"[^>]*>[\s\S]*?<\/button>/g)].map(match => match[0]);
const albumCards = html => [...html.matchAll(/<section\b[^>]*class="album-sticker[^\"]*"[^>]*>[\s\S]*?<\/section>/g)].map(match => match[0]);

function assertMainBeads(canvas, levelIndex,classic=false) {
  const level=(classic?CLASSIC_LEVELS:LEVELS)[levelIndex],width=level.rows[0].length,height=level.rows.length,cell=Math.min(24,Math.floor(Math.min(768/width,912/height))),left=(960-width*cell)/2;
  assert.equal(canvas.width, 960); assert.equal(canvas.height, 1280);
  const beads = canvas.context.calls.filter(call => call.op === 'fillRect' && call.width === cell-1 && call.height === cell-2);
  assert.equal(beads.length, totalFor(level), 'all original beads are rendered, despite the empty live board');
  let cursor = 0;
  level.rows.forEach((row, y) => [...row].forEach((color, x) => {
    if (color === '.') return;
    const call = beads[cursor++];
    assert.equal(call.x, left + x * cell);
    assert.equal(call.y, 130 + y * cell);
    assert.ok(call.x>=26&&call.x+call.width<=934&&call.y+call.height<1100,'every cell fits above the postcard statistics');
    assert.equal(call.color, PALETTE[color].hex, 'main bead uses the original cell color');
  }));
  assert.ok(canvas.context.calls.some(call => call.op === 'fillText' && call.text.startsWith('第0' + (levelIndex + 1) + '幅 · ')));
}

test('all three postcards are selectable, correctly named, and stamped only after completion', () => {
  const campaign = campaignFixture({ completed: [0, 2], pasted: [0] });
  const f = fixture({ campaign, currentLevel: 1, state: { status: 'lost' } });
  const cards = postcardCards(f.api.postcardMarkup());
  assert.equal(cards.length, 3);
  for (let index = 0; index < 3; index++) {
    const card = cards[index];
    assert.match(card, new RegExp('data-level="' + index + '"'));
    assert.ok(card.includes('第0' + (index + 1) + '幅 · ' + f.api.levelTitles[index]));
    assert.ok(!/\sdisabled(?:\s|=|>)/.test(card), 'completed and new cards both remain selectable');
    assert.equal(card.includes('aria-current="true"'), index === 1);
    assert.equal(card.includes('class="postcard-stamp"'), index !== 1);
    assert.ok(card.includes('alt="' + f.api.levelTitles[index] + '珠画"'));
  }
  assert.equal(f.api.levelProgress(0), '已贴进画册');
  assert.equal(f.api.levelProgress(1), '车库满了 · 可继续');
  assert.equal(f.api.levelProgress(2), '收好了 · 待贴');
});

test('postcard progress distinguishes the active board, a saved blocked board, and a new postcard', () => {
  const f = fixture({ campaign: campaignFixture({ progress: { 1: { status: 'lost', collected: 400, total: TOTAL } } }) });
  assert.equal(f.api.levelProgress(0), '已收 121/'+TOTAL+' 颗');
  assert.equal(f.api.levelProgress(1), '车库满了 · 可继续');
  assert.equal(f.api.levelProgress(2), '新明信片');
});

test('album starts at 0/3 with one empty place per level and no export/share controls for incomplete art', () => {
  const f = fixture(), html = f.api.albumMarkup(), cards = albumCards(html);
  assert.equal(cards.length, 3);
  assert.equal(f.api.pastedCount(), 0);
  assert.match(html, /已贴 0 \/ 3/);
  assert.equal((html.match(/data-export=/g) || []).length, 0);
  assert.equal((html.match(/data-share=/g) || []).length, 0);
  for (let index = 0; index < 3; index++) {
    assert.ok(cards[index].includes('第0' + (index + 1) + '幅'));
    assert.ok(cards[index].includes(f.api.levelTitles[index]));
    assert.match(cards[index], new RegExp('data-level="' + index + '"'));
  }
});

test('one completed but unpasted picture exports only its own art and offers exactly one paste action', () => {
  const f = fixture({ campaign: campaignFixture({ completed: [1] }) });
  const html = f.api.albumMarkup(), cards = albumCards(html);
  assert.equal(cards.length, 3); assert.equal(f.api.pastedCount(), 0);
  for (const index of [0, 2]) assert.ok(!/data-(?:export|share|paste)=/.test(cards[index]));
  assert.equal((cards[1].match(/data-sticker="1"/g) || []).length, 1);
  assert.equal((cards[1].match(/data-paste="1"/g) || []).length, 1);
  assert.equal((cards[1].match(/data-export="1"/g) || []).length, 1);
  assert.equal((cards[1].match(/data-share="1"/g) || []).length, 1);
  assert.ok(!cards[1].includes('贴好了'));
});

test('album progresses from 0/3 through 3/3 and never duplicates a level sticker', () => {
  const f = fixture();
  for (let pasted = 0; pasted <= 3; pasted++) {
    f.context.campaign = campaignFixture({ completed: [0, 1, 2], pasted: [0, 1, 2].slice(0, pasted) });
    const html = f.api.albumMarkup(), cards = albumCards(html);
    assert.equal(cards.length, 3); assert.equal(f.api.pastedCount(), pasted);
    assert.ok(html.includes('已贴 ' + pasted + ' / 3'));
    for (let index = 0; index < 3; index++) {
      assert.equal((html.match(new RegExp('data-sticker="' + index + '"', 'g')) || []).length, 1);
      assert.equal((html.match(new RegExp('data-export="' + index + '"', 'g')) || []).length, 1);
      assert.equal((html.match(new RegExp('data-share="' + index + '"', 'g')) || []).length, 1);
      assert.equal(cards[index].includes('贴好了'), index < pasted);
      assert.equal(cards[index].includes('data-paste='), index >= pasted);
    }
  }
});

test('dimension-aware preview canvases render original cells once per level and are cached across repeated markup', () => {
  const f = fixture();
  const urls = LEVELS.map((_, index) => f.api.artPreviewURL(index));
  assert.equal(f.canvases.length, 3); assert.equal(new Set(urls).size, 3);
  f.api.postcardMarkup(); f.api.postcardMarkup();
  f.context.campaign = campaignFixture({ completed: [0, 1, 2], pasted: [0, 1, 2] });
  f.api.albumMarkup();
  for (let index = 0; index < 3; index++) {
    assert.equal(f.api.artPreviewURL(index), urls[index]);
    const canvas = f.canvases[index];
    const rows=LEVELS[index].rows,cols=rows[0].length;assert.equal(canvas.width, cols); assert.equal(canvas.height, rows.length);
    assert.deepEqual(canvas.dataURLCalls, ['image/png']);
    const pixels = canvas.context.calls.filter(call => call.op === 'fillRect');
    assert.equal(pixels.length, totalFor(LEVELS[index]));
    for (let y = 0; y < rows.length; y++) for (let x = 0; x < cols; x++) {
      const pixel = pixels[y * cols + x];
      assert.equal(pixel.x, x); assert.equal(pixel.y, y);
      assert.equal(pixel.width, 1); assert.equal(pixel.height, 1);
      assert.equal(pixel.color, PALETTE[LEVELS[index].rows[y][x]].hex);
    }
  }
  assert.equal(f.canvases.length, 3, 'building cards again does not allocate more canvases');
});

test('canvas-unavailable preview falls back to a cached inline SVG containing all original beads', () => {
  const f = fixture({ canvasOptions: { noContext: true } });
  const url = f.api.artPreviewURL(2);
  assert.ok(url.startsWith('data:image/svg+xml;charset=utf-8,'));
  const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
  assert.ok(svg.includes('viewBox="0 0 '+LEVELS[2].rows[0].length+' '+LEVELS[2].rows.length+'"'));
  assert.equal((svg.match(/<path /g) || []).length, totalFor(LEVELS[2]));
  assert.equal(f.api.artPreviewURL(2), url);
  assert.equal(f.canvases.length, 1);
});

test('960x1280 postcard drawing commands use all 1216 original main bead colors, not the consumed live grid', () => {
  const f = fixture({ campaign: campaignFixture({ completed: [0, 1, 2] }), currentLevel: 0 });
  for (let index = 0; index < 3; index++) {
    const canvas = f.api.renderPostcardPNG(index);
    assertMainBeads(canvas, index);
    assert.ok(canvas.context.calls.some(call => call.op === 'fillText' && call.text.includes((104 + index) + '辆小车')));
  }
  assert.equal(f.canvases.length, 3);
});

test('pngFile produces correct filename/type metadata from mock Blob; this is not a real PNG decoder test', async () => {
  const f = fixture({ campaign: campaignFixture({ completed: [0, 1, 2] }) });
  for (let index = 0; index < 3; index++) {
    const file = await f.api.pngFile(index);
    assert.ok(file instanceof File);
    assert.equal(file.name, '猫掌柜-第0' + (index + 1) + '幅-' + f.api.levelTitles[index] + '.png');
    assert.equal(file.type, 'image/png'); assert.ok(file.size > 0);
    assert.deepEqual(f.canvases[index].blobCalls, ['image/png']);
    assertMainBeads(f.canvases[index], index);
    assert.equal(await file.text(), 'mock canvas bytes 960x1280');
  }
});

test('incomplete art makes no export canvas, and a null mock Blob rejects explicitly', async () => {
  const empty = fixture();
  assert.equal(await empty.api.pngFile(1), null); assert.equal(empty.canvases.length, 0);
  const unavailable = fixture({ campaign: campaignFixture({ completed: [1] }), canvasOptions: { nullBlob: true } });
  await assert.rejects(unavailable.api.pngFile(1), /png-unavailable/);
});

test('classic collections keep their original pixels, paste flags and stats without completing a new postcard',async()=>{
  const classic={version:2,levels:{0:{snapshot:{state:{status:'won'}}}},stickers:{0:{completed:true,pasted:true,stats:{beads:1216,moves:53,elapsed:240}},1:{completed:true,pasted:false,stats:{beads:1216,moves:50,elapsed:180}}}};
  const f=fixture({classic}),before=JSON.stringify(f.context.campaign);
  assert.equal(f.api.pastedCount(),0);assert.equal(f.api.classicPastedCount(),1);
  const html=f.api.albumMarkup();assert.ok(html.includes('新明信片 · 已贴 0 / 3'));assert.ok(html.includes('旧明信片 · 已贴 1 张'));
  assert.ok(html.includes('data-classic-sticker="0"'));assert.ok(html.includes('data-classic-export="0"'));assert.ok(html.includes('href="classic.html"'));
  const current=f.api.artPreviewURL(0),old=f.api.artPreviewURL(0,true);assert.notEqual(current,old);
  const oldPreview=f.canvases.find(c=>c.width===32&&c.height===38);assert.ok(oldPreview);
  const pixels=oldPreview.context.calls.filter(c=>c.op==='fillRect');assert.equal(pixels.length,1216);
  CLASSIC_LEVELS[0].rows.forEach((row,y)=>[...row].forEach((c,x)=>assert.equal(pixels[y*32+x].color,PALETTE[c].hex)));
  const canvas=f.api.renderPostcardPNG(0,true);assertMainBeads(canvas,0,true);
  assert.ok(canvas.context.calls.some(c=>c.op==='fillText'&&c.text.includes('53辆小车')));
  const file=await f.api.pngFile(0,true);assert.ok(file.name.includes('旧作-'));assert.ok(file.name.includes(CLASSIC_LEVELS[0].name));assert.equal(file.type,'image/png');
  assert.equal(JSON.stringify(f.context.campaign),before,'reading/exporting old work cannot mark any new art as done');
});

test('repeated status/album reads parse the potentially large classic save only once per document',()=>{
  const f=fixture();let reads=0;f.context.localStorage.getItem=()=>{reads++;return JSON.stringify({version:2,stickers:{0:{completed:true,pasted:true}}});};
  for(let i=0;i<20;i++){assert.equal(f.api.classicPastedCount(),1);f.api.classicAlbumMarkup();}
  assert.equal(reads,1);
});

test('all named car faces contain decorative eyes/mouth/sweat/sigh without adding tools or drag input', () => {
  const f = fixture(), mouths = new Set();
  assert.equal(new Set(Object.values(f.api.names)).size, 11);
  for (const color of Object.keys(PALETTE)) {
    const face = f.api.carFace(color);
    assert.match(face, /^<svg class="car-face"/); assert.match(face, /aria-hidden="true"/);
    assert.equal((face.match(/class="car-mouth"/g) || []).length, 1);
    assert.equal((face.match(/class="car-sweat"/g) || []).length, 1);
    assert.equal((face.match(/class="car-sigh"/g) || []).length, 1);
    assert.equal((face.match(/<circle /g) || []).length, 2);
    mouths.add(face.match(/class="car-mouth" d="([^"]+)"/)[1]);
    const car = f.api.carHTML({ id: 'test-' + color, color, remaining: 28 });
    assert.ok(car.includes('<span class="car-count">28</span>'));
    assert.ok(car.includes('<span class="car-name">' + f.api.names[color] + '</span>'));
    assert.ok(car.includes('data-color="' + color + '"'));
    assert.ok(!/<(?:button|input|a)(?:\s|>)/i.test(car));
    assert.ok(!/(?:tabindex|draggable|ondrag|onpointer|onclick|data-action|data-slot|data-lane)/i.test(car));
    assert.ok(!/提示|自动演示/.test(car));
  }
  assert.ok(mouths.size >= 4, 'the palette keeps distinct lightweight mouth expressions');
});


test('vehicle body, highlights and shadows match the actual vivid person palette and expose a decorative side door',()=>{
  const f=fixture();
  for(const [color,palette]of Object.entries(PALETTE)){
    const tone=f.api.personTone(palette),car=f.api.carHTML({id:'palette-'+color,color,remaining:28});
    assert.ok(car.includes('--body:'+tone.hex+';--light:'+tone.light+';--dark:'+tone.dark),'car uses exactly the shared person tones for '+color);
    assert.equal((car.match(/class="car-door"/g)||[]).length,1);assert.match(car,/<span class="car-door" aria-hidden="true"><\/span>/);
    assert.ok(!/<(?:button|input|a)(?:\s|>)/i.test(car),'the door is part of the car, not a competing tap target');
    const canvas=new CanvasContextCommands();
    f.api.drawPersonSprite(canvas,palette,0,false);
    assert.ok(canvas.calls.some(call=>call.op==='fill'&&call.color===tone.hex),'the standing crowd actually paints the same body color');
    const walker=new CanvasContextCommands();f.api.drawPersonSprite(walker,palette,1,true,'right');
    assert.ok(walker.calls.some(call=>call.op==='fill'&&call.color===tone.hex),'the boarding walker paints the same body color');
  }
});
