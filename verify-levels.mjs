import assert from 'node:assert/strict';
import { GameEngine, countBeads, walkable } from './dist/engine.js';
import { LEVELS, PALETTE } from './dist/levels.js';

const gridFor = level => level.rows.map(row => [...row].map(c => c === '.' ? null : c));
const makeGame = (level, index) => new GameEngine({ grid: gridFor(level), lanes: 4, slots: 5, maxCapacity: 28, seed: index + 7 });
const countByColor = entries => entries.reduce((counts, [color, n]) => { counts[color] = (counts[color] || 0) + n; return counts; }, {});

function invariant(game) {
  const { grid, remaining, total, collected, queues, slots } = game.state;
  assert.equal(countBeads(grid), remaining, 'remaining must equal surviving board beads');
  assert.equal(remaining + collected, total, 'collected and remaining must conserve total');
  const beads = countByColor(grid.flat().filter(c => c != null).map(c => [c, 1]));
  const loads = countByColor([...queues.flat(), ...slots.filter(Boolean)].map(c => [c.color, c.remaining]));
  for (const color of new Set([...Object.keys(beads), ...Object.keys(loads)])) {
    assert.equal(loads[color] || 0, beads[color] || 0, `car quotas must conserve color ${color}`);
  }
}

function settle(game, pathLengths = null) {
  let shots = 0;
  for (let i = 0; i < 10000; i++) {
    const before = structuredClone(game.state.grid);
    const result = game.tick(100);
    for (const bead of result.removed) {
      const rowFirst = walkable(before).find(candidate => candidate.color === bead.color);
      assert.deepEqual({x:bead.x,y:bead.y,color:bead.color}, rowFirst, 'each color leaves from its lowest reachable row, left-to-right within that row');
      assert.deepEqual(bead.path[0], { x: bead.x, y: bead.y });
      assert.ok(bead.path.length >= 2, 'every ordinary removal has a bottom-exit path');
      for (let step = 1; step < bead.path.length; step++) {
        const point = bead.path[step], previous = bead.path[step - 1];
        assert.equal(Math.abs(point.x - previous.x) + Math.abs(point.y - previous.y), 1, 'walking uses four-neighbor steps');
        assert.ok(point.x >= 0 && point.x < before[0].length);
        if (step === bead.path.length - 1) assert.equal(point.y, before.length, 'only the bottom edge is an exit');
        else { assert.ok(point.y >= 0 && point.y < before.length); assert.equal(before[point.y][point.x], null, 'routes cannot cross surviving beads'); }
      }
      before[bead.y][bead.x] = null;
      pathLengths?.push(bead.path.length - 1);
    }
    shots += result.removed.length;
    if (!result.removed.length || game.state.status !== 'playing') { invariant(game); return shots; }
  }
  throw new Error('settle exceeded limit');
}

function immediateReach(game, color) {
  return game.preview(color, game.state.remaining).reachable;
}

function forceBadPlay(game) {
  // At each decision deliberately select a blocked/partial car before a
  // fully collectable car. The extra queued choices should make a real
  // player-created five-slot deadlock possible on every shipped level.
  const trace = [];
  for (let step = 0; step < 300 && game.state.status === 'playing'; step++) {
    settle(game);
    const candidates = game.state.queues.map((lane, index) => {
      if (!lane.length) return null;
      const car = lane[0];
      const reachable = immediateReach(game, car.color);
      return { lane: index, order: car.order, reachable, capacity: car.remaining, full: reachable >= car.remaining };
    }).filter(Boolean).sort((a,b) => Number(a.full)-Number(b.full) || a.reachable-b.reachable || b.order-a.order);
    if (!candidates.length) break;
    const before = game.snapshot();
    const selected = candidates[0];
    assert.equal(game.dispatch(selected.lane).ok, true);
    trace.push(selected.lane);
    settle(game);
    if (game.state.status === 'lost') return { trace, before, failure: game.snapshot() };
  }
  throw new Error('No bad-play deadlock found; level needs a more strategic queue');
}

const report = [];
for (const [index, level] of LEVELS.entries()) {
  assert.equal(level.rows.length, level.height);
  for (const row of level.rows) {
    assert.equal(row.length, level.width);
    for (const c of row) assert.ok(c === '.' || PALETTE[c], `unknown palette color ${c}`);
  }
  const solutionGame = makeGame(level, index);
  invariant(solutionGame);
  const total = solutionGame.state.total;
  const cars = solutionGame.state.queues.flat().length;
  const pathLengths = [];
  for (const lane of solutionGame.solution) {
    assert.equal(solutionGame.dispatch(lane).ok, true);
    settle(solutionGame, pathLengths);
    assert.notEqual(solutionGame.state.status, 'lost');
  }
  assert.equal(solutionGame.state.status, 'won');
  assert.equal(solutionGame.state.remaining, 0);
  assert.equal(pathLengths.length, total, 'all reference-solution beads have validated walking paths');

  const hintGame = makeGame(level, index);
  let hintMoves = 0;
  while (hintGame.state.status === 'playing' && hintMoves < 500) {
    settle(hintGame);
    if (hintGame.state.status === 'won') break;
    const hint = hintGame.hint();
    assert.ok(hint && Number.isInteger(hint.lane), 'hint must supply a playable queue');
    assert.equal(hintGame.dispatch(hint.lane).ok, true);
    hintMoves++;
  }
  settle(hintGame);
  assert.equal(hintGame.state.status, 'won');

  // Match the browser animation loop exactly: tick six beads, ask for a
  // hint immediately afterwards, then dispatch at most one car per frame.
  const uiGame = makeGame(level, index);
  const uiTrace = [];
  let uiTicks = 0, maxActive = 0;
  while (uiGame.state.status === 'playing' && uiTicks++ < 10000) {
    uiGame.tick(6);
    invariant(uiGame);
    assert.notEqual(uiGame.state.status, 'lost', 'UI six-bead ticks must not deadlock');
    if (uiGame.state.status !== 'playing') break;
    const hint = uiGame.hint();
    if (hint?.lane !== null && hint?.lane !== undefined) {
      assert.equal(uiGame.dispatch(hint.lane).ok, true);
      uiTrace.push(hint.lane);
    }
    maxActive = Math.max(maxActive, uiGame.state.slots.filter(Boolean).length);
  }
  assert.equal(uiGame.state.status, 'won', 'browser loop must finish the level');
  assert.deepEqual(uiTrace, uiGame.solution, 'fresh UI demo follows the guaranteed reference solution');
  assert.equal(maxActive, 1, 'fresh demo never needs to stack blocked cars');

  const wrongGame = makeGame(level, index);
  const bad = forceBadPlay(wrongGame);
  assert.ok(wrongGame.state.slots.every(Boolean));
  wrongGame.restore(bad.before);
  invariant(wrongGame);
  assert.equal(wrongGame.state.status, 'playing', 'undo must recover the pre-failure playable state');
  wrongGame.restore(bad.failure);
  const remainingBefore = wrongGame.state.remaining;
  const activeBefore = wrongGame.state.slots.filter(Boolean).length;
  const rescue = wrongGame.rescue(3);
  invariant(wrongGame);
  assert.equal(wrongGame.state.status, 'playing', 'rescue must recover a deadlock');
  assert.equal(rescue.departed.length, 3);
  assert.equal(wrongGame.state.slots.filter(Boolean).length, activeBefore - 3);
  assert.equal(remainingBefore - wrongGame.state.remaining, rescue.removed.length);

  report.push({ level: level.id, title: level.name, beads: total, cars, validatedPaths: pathLengths.length, maxPathSteps: Math.max(...pathLengths), rowPriority: 'PASS_LOWEST_REACHABLE_ROW_FIRST', solution: 'PASS', hint: 'PASS', hintMoves, uiSixBeadTicks: uiTicks, uiMaxActive: maxActive, uiLoop: 'PASS', badMoves: bad.trace.length, badTrace: bad.trace.map(lane => lane + 1), undo: 'PASS', rescue: 'PASS', conservation: 'PASS' });
}
console.log(JSON.stringify({ status: 'PASS', levels: report.length, scenarios: report.length * 6, report }, null, 2));
