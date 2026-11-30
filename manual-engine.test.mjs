import test from 'node:test';
import assert from 'node:assert/strict';
import { GameEngine, countBeads } from './dist/engine.js';

const car = (color, capacity = 1) => ({ color, capacity });

function conserved(game) {
  const s = game.state;
  assert.equal(countBeads(s.grid), s.remaining);
  assert.equal(s.remaining + s.collected, s.total);
  const beads = new Map(), loads = new Map();
  for (const color of s.grid.flat().filter(color => color != null)) beads.set(color, (beads.get(color) || 0) + 1);
  for (const c of [...s.queues.flat(), ...s.slots.filter(Boolean)]) loads.set(c.color, (loads.get(c.color) || 0) + c.remaining);
  for (const color of new Set([...beads.keys(), ...loads.keys()])) assert.equal(loads.get(color) || 0, beads.get(color) || 0, color);
}

function rejectsWithoutMutation(game, column, slot, reason) {
  const before = game.snapshot();
  const result = game.pull(column, slot);
  assert.equal(result.ok, false);
  assert.equal(result.reason, reason);
  assert.deepEqual(game.snapshot(), before);
}

test('manual dispatch honors an explicit empty slot while default dispatch keeps first-empty behavior', () => {
  const game = new GameEngine({ grid: [['R', 'G', 'B']], queues: [[car('R')], [car('G')], [car('B')]] });
  const chosen = game.dispatch(0, 4);
  assert.equal(chosen.ok, true);
  assert.equal(chosen.slot, 4);
  assert.equal(game.state.slots[4].id, chosen.car.id);
  assert.equal(game.dispatch(1).slot, 0);
  assert.equal(game.dispatch(2, null).slot, 1);
  assert.equal(game.state.moves, 3);
  assert.equal(game.state.collected, 0);
  conserved(game);
});

test('manual dispatch rejects occupied, out-of-range and non-integer slots without shifting the queue', () => {
  const game = new GameEngine({ grid: [['R', 'G']], queues: [[car('R')], [car('G')]] });
  game.dispatch(0, 2);
  for (const slot of [2, -1, 5, 1.5, '1', false, NaN]) {
    const before = game.snapshot();
    const result = game.dispatch(1, slot);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no-slot');
    assert.deepEqual(game.snapshot(), before);
  }
  assert.equal(game.dispatch(1, 3).ok, true);
  conserved(game);
});

test('pull takes a bottom-up contiguous same-color segment and stops at the first different color', () => {
  const game = new GameEngine({
    grid: [['R','B'], ['B','B'], ['R','B'], ['R','B'], [null,'B']],
    queues: [[car('R', 3)], [car('B', 6)]],
  });
  const sent = game.dispatch(0, 2);
  const result = game.pull(0, 2);
  assert.equal(result.ok, true);
  assert.deepEqual(result.removed.map(({path,...bead})=>bead), [
    { x:0, y:3, color:'R', slot:2, carId:sent.car.id },
    { x:0, y:2, color:'R', slot:2, carId:sent.car.id },
  ]);
  assert.deepEqual(result.departed, []);
  assert.equal(result.car.remaining, 1);
  assert.equal(result.column, 0);
  assert.equal(result.slot, 2);
  assert.equal(game.state.grid[1][0], 'B');
  assert.equal(game.state.grid[0][0], 'R');
  result.car.remaining = 99;
  assert.equal(game.state.slots[2].remaining, 1, 'returned car is a detached snapshot');
  assert.equal(game.state.moves, 1, 'pull does not count as another dispatch');
  conserved(game);
});

test('pull finds a frontier above bottom blanks but never jumps an internal gap within one gesture', () => {
  const game = new GameEngine({ grid: [['R'], [null], ['R'], [null]], queues: [[car('R', 2)]] });
  game.dispatch(0);
  const first = game.pull(0, 0);
  assert.equal(first.ok, true);
  assert.deepEqual(first.removed.map(bead => bead.y), [2]);
  assert.equal(game.state.grid[0][0], 'R');
  assert.equal(game.state.slots[0].remaining, 1);
  assert.equal(first.status, 'playing');
  conserved(game);
  const second = game.pull(0, 0);
  assert.deepEqual(second.removed.map(bead => bead.y), [0]);
  assert.equal(second.status, 'won');
  assert.equal(second.departed.length, 1);
  conserved(game);
});

test('car capacity truncates a longer strand, frees its slot, and leaves the rest for the next car', () => {
  const game = new GameEngine({ grid: [['R'], ['R'], ['R'], ['R']], queues: [[car('R',2), car('R',2)]] });
  game.dispatch(0, 3);
  const result = game.pull(0, 3);
  assert.deepEqual(result.removed.map(bead => bead.y), [3,2]);
  assert.equal(result.departed.length, 1);
  assert.equal(result.departed[0].remaining, 0);
  assert.equal(result.departed[0].slot, 3);
  assert.equal(result.car.remaining, 0);
  assert.equal(game.state.slots[3], null);
  assert.deepEqual(game.state.grid, [['R'], ['R'], [null], [null]]);
  assert.equal(game.state.remaining, 2);
  conserved(game);
  assert.equal(game.dispatch(0, 3).ok, true);
  assert.equal(game.pull(0, 3).status, 'won');
  conserved(game);
});

test('wrong color, empty or invalid column, and missing or invalid car never mutate state', () => {
  const game = new GameEngine({ grid: [['R','X',null], ['B','X',null]], queues: [[car('R')], [car('B')], [car('X',2)]] });
  game.dispatch(0, 0);
  rejectsWithoutMutation(game, 0, 0, 'color-mismatch');
  for (const column of [2, -1, 3, .5, '0', NaN]) rejectsWithoutMutation(game, column, 0, 'empty-column');
  for (const slot of [1, -1, 5, .5, '0', NaN]) rejectsWithoutMutation(game, 0, slot, 'no-car');
  conserved(game);
});

test('five occupied slots remain playable when a matching frontier exists and a full pull releases one', () => {
  const colors = ['R','G','B','Y','P'];
  const game = new GameEngine({ grid: [colors], queues: colors.map(color => [car(color)]) });
  for (let lane=0; lane<5; lane++) game.dispatch(lane, lane);
  assert.equal(game.state.status, 'playing');
  const result = game.pull(2, 2);
  assert.equal(result.ok, true);
  assert.equal(result.departed.length, 1);
  assert.equal(game.state.slots.filter(Boolean).length, 4);
  assert.equal(game.state.rescued, 0);
  assert.equal(game.state.status, 'playing');
  conserved(game);
});

test('pull exposing a blocking color evaluates the existing five-slot deadlock and rescue(3) frees exactly three', () => {
  const colors = ['R','G','B','Y','P'];
  const game = new GameEngine({
    grid: [colors, Array(5).fill('K'), ['R','K','K','K','K']],
    queues: [[car('R',2),car('K',9)], ...colors.slice(1).map(color => [car(color)])],
  });
  for (let lane=0; lane<5; lane++) game.dispatch(lane, lane);
  assert.equal(game.state.status, 'playing');
  const result = game.pull(0, 0);
  assert.equal(result.removed.length, 1);
  assert.equal(result.departed.length, 0);
  assert.equal(result.status, 'lost');
  assert.equal(game.state.slots[0].remaining, 1);
  assert.equal(game.state.slots.filter(Boolean).length, 5);
  conserved(game);
  rejectsWithoutMutation(game, 0, 0, 'lost');
  const rescue = game.rescue(3);
  assert.equal(rescue.departed.length, 3);
  assert.equal(game.state.slots.filter(Boolean).length, 2);
  assert.equal(game.state.status, 'playing');
  conserved(game);
});

test('dispatch-created five-slot failure remains unchanged and no manual operation automatically recalls a car', () => {
  const colors = ['R','G','B','Y','P'];
  const game = new GameEngine({ grid: [colors, Array(5).fill('K')], queues: colors.map(color => [car(color),car('K')]) });
  for (const [lane, slot] of [4,0,3,1,2].entries()) assert.equal(game.dispatch(lane, slot).ok, true);
  assert.equal(game.state.status, 'lost');
  assert.equal(game.state.slots.filter(Boolean).length, 5);
  assert.equal(game.state.rescued, 0);
  const failed = game.snapshot();
  assert.equal(game.dispatch(0,0).reason, 'lost');
  rejectsWithoutMutation(game, 0, 0, 'lost');
  assert.deepEqual(game.snapshot(), failed);
  game.rescue(3);
  assert.equal(game.state.slots.filter(Boolean).length, 2);
  assert.equal(game.state.rescued, 3);
  conserved(game);
});

test('manual pulls can be undone by an exact snapshot and won-state pulls are inert', () => {
  const game = new GameEngine({ grid: [['R'],['R']], queues: [[car('R',2)]] });
  game.dispatch(0,4);
  const before = game.snapshot();
  assert.equal(game.pull(0,4).status, 'won');
  rejectsWithoutMutation(game,0,4,'won');
  game.restore(before);
  assert.deepEqual(game.snapshot(),before);
  assert.equal(game.pull(0,4).status,'won');
  conserved(game);
});
