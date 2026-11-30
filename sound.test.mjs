import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const gameURL = new URL('./dist/game.js', import.meta.url);
const source = readFileSync(gameURL, 'utf8');
const beginMarker = '// BEGIN DESK_AUDIO';
const start = source.indexOf(beginMarker);
const end = source.indexOf('// END DESK_AUDIO', start);
assert.ok(start >= 0 && end > start, 'The shipped DeskAudio implementation must be present');
// Use the same global AudioContext mocks while isolating the class declaration.
const DeskAudio = vm.runInThisContext(`(() => {\n${source.slice(start + beginMarker.length, end)}\nreturn DeskAudio;\n})()`, { filename: gameURL.pathname });

function mockContext({ rejectResume = false, deferredResume = false, failStart = false } = {}) {
  class Node {
    constructor() { this.connections = []; this.disconnects = 0; }
    connect(node) { this.connections.push(node); return node; }
    disconnect() { this.disconnects++; this.connections = []; }
  }
  return class MockAudioContext {
    static instances = [];
    constructor() {
      this.state = 'suspended'; this.sampleRate = 22050; this.currentTime = 0;
      this.destination = new Node(); this.sources = []; this.buffers = []; this.gains = []; this.filters = [];
      this.resumes = 0; this.suspends = 0;
      MockAudioContext.instances.push(this);
    }
    createGain() { const node = new Node(); node.gain = { value: 1 }; this.gains.push(node); return node; }
    createBiquadFilter() { const node = new Node(); node.frequency = { value: 0 }; node.Q = { value: 0 }; this.filters.push(node); return node; }
    createBuffer(channels, length, rate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buffer = { length, duration: length / rate, sampleRate: rate, getChannelData: channel => data[channel] };
      this.buffers.push(buffer); return buffer;
    }
    createBufferSource() {
      const node = new Node();
      node.playbackRate = { value: 1 }; node.starts = 0; node.stops = 0; node.onended = null;
      node.start = () => { node.starts++; if (failStart) throw new Error('device unavailable'); };
      node.stop = () => { node.stops++; node.onended?.(); };
      node.end = () => node.onended?.();
      this.sources.push(node); return node;
    }
    resume() {
      this.resumes++;
      if (rejectResume) return Promise.reject(new Error('autoplay blocked'));
      if (deferredResume) return new Promise(resolve => { this.finishResume = () => { this.state = 'running'; resolve(); }; });
      this.state = 'running'; return Promise.resolve();
    }
    suspend() { this.suspends++; this.state = 'suspended'; return Promise.resolve(); }
  };
}

async function environment(Context, callback, { active = true } = {}) {
  const keys = ['AudioContext', 'webkitAudioContext', 'navigator'];
  const descriptors = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const activation = { isActive: active };
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, writable: true, value: Context });
  Object.defineProperty(globalThis, 'webkitAudioContext', { configurable: true, writable: true, value: undefined });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userActivation: activation } });
  try { await callback(activation); }
  finally { keys.forEach((key, i) => { if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i]); else delete globalThis[key]; }); }
}

test('construction, play and ordinary settings never create a context without an enabled user unlock', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio();
    assert.equal(audio.enabled, false); assert.equal(audio.volume, .35); assert.equal(audio.unlocked, false);
    assert.equal(audio.play('arrival'), false);
    assert.equal(await audio.unlock(), false, 'A muted desk does not allocate an audio context');
    audio.setEnabled(true); audio.setVolume(.6); audio.setPaused(true); audio.setPaused(false);
    assert.equal(audio.play('dispatch'), false);
    assert.equal(await audio.unlock(), false, 'A non-gesture unlock must not allocate a context');
    assert.equal(Context.instances.length, 0);
  }, { active: false });
});

test('a real activation unlocks one context and exposes readable state', async () => {
  const Context = mockContext();
  await environment(Context, async activation => {
    const audio = new DeskAudio({ enabled: true });
    assert.equal(await audio.unlock(), true);
    assert.equal(audio.unlocked, true);
    assert.equal(Context.instances.length, 1);
    assert.equal(Context.instances[0].resumes, 1);
    activation.isActive = false;
    assert.equal(await audio.unlock(), true, 'An already running authorized context may be reused');
    assert.equal(Context.instances.length, 1);
    assert.equal(Context.instances[0].resumes, 1);
  });
});

test('muted, zero-volume and locked play attempts create no voices or cached samples', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true, volume: 0 });
    assert.equal(audio.play('win'), false);
    await audio.unlock();
    const context = Context.instances[0];
    assert.equal(audio.play('arrival'), false);
    audio.setVolume(.3); audio.setEnabled(false);
    assert.equal(audio.play('rescue'), false);
    assert.equal(context.sources.length, 0);
    assert.equal(context.buffers.length, 0);
  });
});

test('volume clamps to 0..1 and master gain stays deliberately quiet', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true, volume: 8 });
    assert.equal(audio.volume, 1);
    assert.equal(audio.setVolume(-4), 0);
    assert.equal(audio.setVolume(Infinity), 1);
    assert.equal(audio.setVolume(NaN), 0);
    assert.equal(audio.setVolume(.62), .62);
    await audio.unlock();
    assert.equal(Context.instances[0].gains[0].gain.value, .62 * .18);
    assert.equal(audio.setVolume(-Infinity), 0);
    assert.equal(Context.instances[0].gains[0].gain.value, 0);
  });
});

test('turning sound off immediately stops and disconnects all voices, without queued replay', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    const context = Context.instances[0];
    assert.equal(audio.play('dispatch'), true); assert.equal(audio.play('arrival'), true);
    audio.setEnabled(false);
    assert.equal(audio._voices.size, 0);
    assert.equal(context.gains[0].gain.value, 0);
    assert.equal(context.state, 'suspended');
    assert.ok(context.sources.every(source => source.stops === 1 && source.disconnects === 1));
    assert.equal(audio.play('win'), false);
    audio.setEnabled(true); await Promise.resolve();
    assert.equal(context.sources.length, 2, 'Re-enabling sound must not replay earlier events');
    assert.equal(audio.play('arrival'), true);
  });
});

test('pause is idempotent, cleans voices and resumes only an existing authorized context', async () => {
  const Context = mockContext();
  await environment(Context, async activation => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    const context = Context.instances[0]; audio.play('win');
    audio.setPaused(true); audio.setPaused(true);
    assert.equal(context.suspends, 1);
    assert.equal(audio._voices.size, 0);
    assert.equal(audio.play('arrival'), false);
    activation.isActive = false;
    audio.setPaused(false); audio.setPaused(false); await Promise.resolve();
    assert.equal(context.resumes, 2);
    assert.equal(context.sources.length, 1, 'Resume never queues old sounds');
    assert.equal(audio.play('arrival'), true);
  });
});

test('six-voice cap bounds bead nodes and a natural ended event frees capacity', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    const context = Context.instances[0];
    for (let i = 0; i < 6; i++) assert.equal(audio.play('arrival', { color: 'C' }), true);
    assert.equal(audio.play('arrival'), false);
    assert.equal(context.sources.length, 6);
    assert.equal(context.buffers.length, 1, 'Beads reuse one cached PCM sample');
    assert.equal(context.gains.length, 1, 'Voices share the master gain');
    assert.equal(context.filters.length, 1, 'Voices share one damping filter');
    context.sources[0].end();
    assert.equal(context.sources[0].disconnects, 1);
    assert.equal(audio.play('arrival'), true);
    assert.equal(audio._voices.size, 6);
  });
});

test('arrival colors subtly alter pitch while sharing the same wooden PCM buffer', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    for (const color of ['C', 'Y', 'K', 'unknown']) assert.equal(audio.play('arrival', { color }), true);
    const sources = Context.instances[0].sources;
    assert.deepEqual(sources.map(source => source.playbackRate.value), [1, 1.07, .91, 1]);
    assert.ok(sources.every(source => source.buffer === sources[0].buffer));
  });
});

test('all cues use finite decaying PCM, short durations and no oscillator dependency', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    const context = Context.instances[0];
    for (const kind of ['arrival', 'dispatch', 'gulp', 'depart', 'rescue', 'lost', 'paste', 'win']) {
      assert.equal(audio.play(kind), true, kind);
      const source = context.sources.at(-1), data = source.buffer.getChannelData(0);
      assert.ok(source.buffer.duration > 0 && source.buffer.duration < 1.4);
      assert.ok(data.every(Number.isFinite));
      assert.ok(data.some(value => Math.abs(value) > .001), `${kind} must contain PCM energy`);
      assert.equal(Math.abs(data[0]), 0); assert.equal(Math.abs(data.at(-1)), 0);
      assert.ok(data.every(value => Math.abs(value) <= .801));
      assert.equal(source.starts, 1);
      source.end();
    }
    assert.equal(context.buffers.length, 8);
    assert.equal(audio.play('bead', { color: 'V' }), true);
    assert.equal(context.buffers.length, 8, 'The bead alias must reuse arrival PCM');
    assert.equal(audio.play('unknown-kind'), false);
  });
});

test('setting volume to zero clears active voices and does not queue them for later', async () => {
  const Context = mockContext();
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    const context = Context.instances[0]; audio.play('paste');
    audio.setVolume(0);
    assert.equal(audio._voices.size, 0);
    assert.equal(context.sources[0].stops, 1);
    audio.setVolume(.5);
    assert.equal(context.sources.length, 1);
  });
});

test('a pending gesture resume cannot start audio after the page has paused', async () => {
  const Context = mockContext({ deferredResume: true });
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }), unlocking = audio.unlock();
    const context = Context.instances[0];
    audio.setPaused(true); context.finishResume();
    assert.equal(await unlocking, false);
    assert.equal(audio.unlocked, false);
    assert.equal(context.state, 'suspended');
    assert.equal(audio.play('arrival'), false);
  });
});

test('missing APIs, constructor failure and rejected autoplay remain silent and safe', async t => {
  await t.test('missing API', async () => environment(undefined, async () => {
    const audio = new DeskAudio({ enabled: true });
    assert.equal(await audio.unlock(), false); assert.equal(audio.play('win'), false);
    assert.doesNotThrow(() => { audio.setEnabled(false); audio.setPaused(true); audio.setVolume(.2); });
  }));
  await t.test('constructor throws', async () => environment(class { constructor() { throw new Error('unsupported'); } }, async () => {
    const audio = new DeskAudio({ enabled: true });
    assert.equal(await audio.unlock(), false); assert.equal(audio.play('win'), false);
  }));
  await t.test('partial graph failure remains locked on repeated attempts', async () => {
    const Base = mockContext();
    class IncompleteContext extends Base { createGain() { throw new Error('audio graph unavailable'); } }
    await environment(IncompleteContext, async () => {
      const audio = new DeskAudio({ enabled: true });
      assert.equal(await audio.unlock(), false);
      assert.equal(await audio.unlock(), false);
      assert.equal(audio.unlocked, false);
      assert.equal(audio._context, null);
      assert.equal(audio.play('arrival'), false);
    });
  });
  await t.test('resume rejected', async () => {
    const Context = mockContext({ rejectResume: true });
    await environment(Context, async () => {
      const audio = new DeskAudio({ enabled: true });
      assert.equal(await audio.unlock(), false); assert.equal(audio.unlocked, false);
      assert.equal(audio.play('win'), false); assert.equal(Context.instances[0].sources.length, 0);
    });
  });
});

test('source start failure releases the attempted voice instead of leaking its slot', async () => {
  const Context = mockContext({ failStart: true });
  await environment(Context, async () => {
    const audio = new DeskAudio({ enabled: true }); await audio.unlock();
    assert.equal(audio.play('arrival'), false);
    assert.equal(audio._voices.size, 0);
    const source = Context.instances[0].sources[0];
    assert.equal(source.stops, 1); assert.equal(source.disconnects, 1);
  });
});
