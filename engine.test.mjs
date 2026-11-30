import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine, bottomFrontier, generateQueues, countBeads } from './dist/engine.js';

function settle(game) {
  for (let i = 0; i < 10000; i++) {
    const result = game.tick(100);
    if (!result.removed.length || game.state.status !== 'playing') return;
  }
  throw new Error('settle did not converge');
}

const car = (color, capacity = 1) => ({ color, capacity });

test('legacy bottomFrontier stays available while an occupied one-column stack blocks upper beads', () => {
  assert.deepEqual(bottomFrontier([['red', 'blue'], [null, 'red'], ['green', null]]), [
    { x: 0, y: 2, color: 'green' }, { x: 1, y: 1, color: 'red' },
  ]);
  const game = new GameEngine({ grid: [['red'], ['blue']], queues: [[car('red')], [car('blue')]] });
  game.dispatch(0);
  assert.equal(game.tick(10).removed.length, 0);
  game.dispatch(1);
  settle(game);
  assert.equal(game.state.status, 'won');
});

test('a car leaves only after exact quota; partial loads wait without consuming hidden beads', () => {
  const game = new GameEngine({ grid: [['red', 'blue'], ['blue', 'red']], queues: [[car('red', 2)], [car('blue', 2)]] });
  game.dispatch(0);
  const partial = game.tick(10);
  assert.equal(partial.removed.length, 1);
  assert.equal(game.state.slots[0].remaining, 1);
  assert.equal(game.state.remaining, 3);
  game.dispatch(1);
  settle(game);
  assert.equal(game.state.status, 'won');
  assert.ok(game.state.slots.every(slot => !slot));
});

test('five full slots do not lose while a matching reachable target can still be collected', () => {
  const game = new GameEngine({ grid: [['r', 'g', 'b', 'y', 'p']], queues: ['r', 'g', 'b', 'y', 'p'].map(c => [car(c)]) });
  for (let lane = 0; lane < 5; lane++) assert.equal(game.dispatch(lane).ok, true);
  assert.equal(game.state.status, 'playing');
  settle(game);
  assert.equal(game.state.status, 'won');
});

test('blocked full slots lose, and rescue recovers by removing exact hidden color quotas', () => {
  const game = new GameEngine({ grid: [['r', 'g', 'b', 'y', 'p'], ['x', 'x', 'x', 'x', 'x']], queues: ['r', 'g', 'b', 'y', 'p'].map(c => [car(c)]) });
  for (let lane = 0; lane < 5; lane++) game.dispatch(lane);
  assert.equal(game.state.status, 'lost');
  assert.equal(game.dispatch(0).reason, 'lost');
  const rescue = game.rescue(3);
  assert.equal(rescue.removed.length, 3);
  assert.equal(rescue.departed.length, 3);
  assert.equal(game.state.remaining, 7);
  assert.equal(game.state.status, 'playing');
});

test('snapshots restore grid, cars, queue, counters, and restart without shared references', () => {
  const game = new GameEngine({ grid: [['r', 'g'], ['r', 'g']], maxCapacity: 2 });
  const original = game.snapshot();
  game.dispatch(0);
  game.tick(1);
  const middle = game.snapshot();
  game.tick(20);
  assert.notDeepEqual(game.snapshot(), middle);
  game.restore(middle);
  assert.deepEqual(game.snapshot(), middle);
  middle.state.grid[0][0] = 'mutated';
  assert.notEqual(game.state.grid[0][0], 'mutated');
  game.restart();
  assert.deepEqual(game.snapshot(), original);
});

test('generated car color totals equal board totals and reference sequence solves varied boards', () => {
  for (let seed = 1; seed <= 24; seed++) {
    const grid = Array.from({ length: 18 }, (_, y) => Array.from({ length: 20 }, (_, x) => ((x * 7 + y * 13 + seed) % 9 === 0) ? null : ['a', 'b', 'c', 'd', 'e'][(x * x + y * 3 + seed) % 5]));
    const generated = generateQueues(grid, { seed, maxCapacity: 17 });
    const sums = new Map();
    for (const c of generated.cars) sums.set(c.color, (sums.get(c.color) || 0) + c.capacity);
    for (const [color, total] of sums) assert.equal(grid.flat().filter(c => c === color).length, total);
    assert.equal(generated.cars.reduce((sum, c) => sum + c.capacity, 0), countBeads(grid));
    const game = new GameEngine({ grid, seed, maxCapacity: 17 });
    for (const lane of game.solution) {
      assert.equal(game.dispatch(lane).ok, true);
      settle(game);
      assert.notEqual(game.state.status, 'lost');
    }
    assert.equal(game.state.status, 'won');
  }
});

test('hint-based actual play clears a multi-color board without losing', () => {
  const grid = Array.from({ length: 24 }, (_, y) => Array.from({ length: 24 }, (_, x) => ['red', 'blue', 'green', 'yellow'][Math.floor(y / 4 + x / 6) % 4]));
  const game = new GameEngine({ grid, maxCapacity: 23 });
  let dispatches = 0;
  while (game.state.status === 'playing' && dispatches++ < 200) {
    settle(game);
    if (game.state.status === 'won') break;
    const hint = game.hint();
    assert.ok(hint && Number.isInteger(hint.lane));
    assert.equal(game.dispatch(hint.lane).ok, true);
  }
  settle(game);
  assert.equal(game.state.status, 'won');
});

test('invalid grids, quotas and inconsistent snapshots reject clearly', () => {
  assert.throws(() => new GameEngine({ grid: [['r'], ['r', 'b']] }), /equal width/);
  assert.throws(() => new GameEngine({ grid: [['r']], queues: [[car('r', 0)]] }), /positive/);
  const game = new GameEngine({ grid: [['r']] });
  const bad = game.snapshot(); bad.state.remaining = 2;
  assert.throws(() => game.restore(bad), /does not match/);
});

test('queue simulation and live collection choose identical beads on asymmetric stacks', () => {
  const grid = [
    ['c', 'b', 'a', 'd'],
    ['a', 'c', 'd', 'b'],
    ['a', 'a', 'c', 'b'],
    ['a', 'a', 'a', 'b'],
  ];
  for (let seed = 1; seed < 9; seed++) {
    const game = new GameEngine({ grid, seed, maxCapacity: 2 });
    for (const lane of game.solution) {
      assert.equal(game.dispatch(lane).ok, true);
      settle(game);
      assert.ok(game.state.slots.every(car => !car), 'every reference car must finish without requiring a later car');
    }
    assert.equal(game.state.status, 'won');
  }
});

test('preview reports full, partial, and blocked collection without mutating any game state', () => {
  const game = new GameEngine({
    grid: [['r', 'b', 'g'], ['b', 'r', 'g']],
    queues: [[car('r', 2)], [car('b', 2)], [car('g', 2)]],
  });
  game.dispatch(0);
  const before = game.snapshot();
  assert.deepEqual(game.preview('r', 2), { reachable: 1, completes: false, exposed: true });
  assert.deepEqual(game.preview('g', 2), { reachable: 2, completes: true, exposed: true });
  assert.deepEqual(game.preview('missing', 1), { reachable: 0, completes: false, exposed: false });
  for (const [color, remaining] of [['r', 1], ['r', 2], ['g', 1], ['g', 3], ['missing', 1]]) {
    const preview = game.preview(color, remaining);
    assert.equal(preview.completes, preview.reachable >= remaining);
  }
  assert.deepEqual(game.snapshot(), before, 'preview must preserve grid, queues, slots, counters, cursor and solution');
  assert.equal(game.tick(1).removed.length, 1, 'the original state must remain playable after preview');
});

test('hint options match preview and preserve legacy lane ordering with at most three candidates', () => {
  const game = new GameEngine({
    grid: [['r', 'b', 'g'], ['b', 'r', 'g']],
    queues: [[car('r', 2)], [car('b', 1)], [car('g', 2)], [car('missing', 1)]],
  });
  const before = game.snapshot();
  const hint = game.hint();
  assert.equal(hint.lane, 1, 'an earlier complete car still beats a later complete car with greater capacity');
  assert.deepEqual(hint.options, [
    { lane: 1, color: 'b', completes: true, reachable: 1 },
    { lane: 2, color: 'g', completes: true, reachable: 2 },
    { lane: 0, color: 'r', completes: false, reachable: 1 },
  ]);
  assert.equal(hint.options[0].lane, hint.lane);
  for (const option of hint.options) {
    const candidate = game.state.queues[option.lane][0];
    const preview = game.preview(candidate.color, candidate.remaining);
    assert.equal(option.reachable, preview.reachable);
    assert.equal(option.completes, preview.completes);
  }
  hint.options[0].lane = 99;
  hint.car.remaining = 99;
  assert.deepEqual(game.snapshot(), before, 'hint results must not expose mutable engine state');

  const partials = new GameEngine({
    grid: [['x', 'x', 'x'], ['r', 'b', 'b']],
    queues: [[car('r', 2)], [car('b', 3)], [car('missing', 1)]],
  });
  assert.equal(partials.hint().lane, 1, 'when none can complete, greater immediate collection still wins');
  assert.equal(partials.hint().options.length, 3);
});

test('hint wait branches have empty options and keep the existing lane contract', () => {
  const collecting = new GameEngine({ grid: [['r'], ['r']], queues: [[car('r', 2)]] });
  collecting.dispatch(0);
  assert.deepEqual(collecting.hint(), {
    lane: null, wait: true, reason: '让场上的小车先收完珠子', options: [],
  });

  const full = new GameEngine({ grid: [['r']], slots: 1, queues: [[car('r')]] });
  full.dispatch(0);
  assert.deepEqual(full.hint(), {
    lane: null, wait: true, reason: '小车正在收珠，等车位腾出来', options: [],
  });

  const noCandidates = new GameEngine({ grid: [['r']], queues: [[car('blocked')]] });
  noCandidates.dispatch(0);
  assert.deepEqual(noCandidates.hint(), {
    lane: null, wait: false, reason: '队列已空，可以撤回或救援', options: [],
  });
});
