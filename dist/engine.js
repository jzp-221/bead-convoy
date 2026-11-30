/** Deterministic, browser-independent puzzle rules for Bead Convoy. */
const clone = value => JSON.parse(JSON.stringify(value));

export function normalizeGrid(input) {
  if (!Array.isArray(input) || !input.length || !Array.isArray(input[0]) || !input[0].length) {
    throw new TypeError('grid must be a non-empty rectangular two-dimensional array');
  }
  const width = input[0].length;
  if (input.some(row => !Array.isArray(row) || row.length !== width)) throw new TypeError('grid rows must have equal width');
  return input.map(row => row.map(color => color == null ? null : color));
}

export function countBeads(grid) {
  return grid.reduce((sum, row) => sum + row.filter(color => color != null).length, 0);
}

/** Legacy geometric helper, kept for old tools; live collection uses walkable. */
export function bottomFrontier(grid) {
  const result = [];
  for (let x = 0; x < grid[0].length; x++) {
    for (let y = grid.length - 1; y >= 0; y--) {
      if (grid[y][x] != null) {
        result.push({ x, y, color: grid[y][x] });
        break;
      }
    }
  }
  return result;
}

/** A monotone flood: ordinary play only turns occupied cells into empty ones. */
class WalkableIndex {
  constructor(grid, order = 'rows') {
    this.grid = grid;
    this.order = order;
    this.width = grid[0].length;
    this.height = grid.length;
    const size = this.width * this.height;
    this.connected = new Uint8Array(size);
    this.next = new Int32Array(size).fill(-2);
    this.distance = new Int32Array(size);
    this.exposed = new Set();
    this.cached = null;
    const queue = [];
    for (let x = 0; x < this.width; x++) {
      const id = (this.height - 1) * this.width + x;
      if (grid[this.height - 1][x] == null) this.connect(id, -1, queue);
      else this.exposed.add(id);
    }
    this.flood(queue);
  }

  neighbors(id) {
    const x = id % this.width, y = Math.floor(id / this.width), result = [];
    // Down first keeps paths flowing toward the desk, then deterministic sides.
    if (y + 1 < this.height) result.push(id + this.width);
    if (x > 0) result.push(id - 1);
    if (x + 1 < this.width) result.push(id + 1);
    if (y > 0) result.push(id - this.width);
    return result;
  }

  connect(id, parent, queue) {
    this.connected[id] = 1;
    this.next[id] = parent;
    this.distance[id] = parent < 0 ? 1 : this.distance[parent] + 1;
    queue.push(id);
  }

  flood(queue) {
    for (let head = 0; head < queue.length; head++) {
      const id = queue[head];
      for (const adjacent of this.neighbors(id)) {
        const x = adjacent % this.width, y = Math.floor(adjacent / this.width);
        if (this.grid[y][x] != null) this.exposed.add(adjacent);
        else if (!this.connected[adjacent]) this.connect(adjacent, id, queue);
      }
    }
    if (queue.length) this.cached = null;
  }

  frontier() {
    if (!this.cached) {
      this.cached = [...this.exposed].sort(this.order === 'columns'
        ? (a, b) => a % this.width - b % this.width || b - a
        : (a, b) => Math.floor(b / this.width) - Math.floor(a / this.width) || a % this.width - b % this.width)
        .map(id => ({ x: id % this.width, y: Math.floor(id / this.width), color: this.grid[Math.floor(id / this.width)][id % this.width] }));
    }
    return this.cached;
  }

  path(x, y) {
    const id = y * this.width + x;
    if (!this.exposed.has(id)) return null;
    const path = [{ x, y }];
    if (y === this.height - 1) return [...path, { x, y: this.height }];
    let parent = -1;
    for (const adjacent of this.neighbors(id)) {
      if (this.connected[adjacent] && (parent < 0 || this.distance[adjacent] < this.distance[parent])) parent = adjacent;
    }
    if (parent < 0) return null;
    while (parent >= 0) {
      path.push({ x: parent % this.width, y: Math.floor(parent / this.width) });
      parent = this.next[parent];
    }
    path.push({ x: path[path.length - 1].x, y: this.height });
    return path;
  }

  remove(x, y) {
    const id = y * this.width + x;
    this.grid[y][x] = null;
    this.exposed.delete(id);
    this.cached = null;
    const queue = [];
    if (y === this.height - 1) this.connect(id, -1, queue);
    else {
      let parent = -1;
      for (const adjacent of this.neighbors(id)) {
        if (this.connected[adjacent] && (parent < 0 || this.distance[adjacent] < this.distance[parent])) parent = adjacent;
      }
      if (parent >= 0) this.connect(id, parent, queue);
    }
    // Opening a gate may join an entire formerly sealed interior cavity.
    this.flood(queue);
  }
}

/** Beads adjacent to bottom-connected empty cells; the bottom row exits directly. */
export function walkable(input) {
  return new WalkableIndex(normalizeGrid(input)).frontier();
}

function consumeColor(grid, color, limit, index = new WalkableIndex(grid)) {
  const removed = [];
  while (removed.length < limit) {
    // Match tick exactly: lowest reachable row first, then left-to-right within that row.
    // Taking an entire frontier layer here changes the board at partial car
    // quotas and can invalidate the generated reference solution.
    const target = index.frontier().find(bead => bead.color === color);
    if (!target) break;
    index.remove(target.x, target.y);
    removed.push(target);
  }
  return removed;
}

/**
 * Generate cars from a successful full-board simulation. Every car can finish
 * at its point in the reference solution; no random board has an impossible
 * color total. Round-robin lanes expose alternative choices without hiding
 * the next car in the reference solution behind a later car.
 */
function generateWalkableQueues(input, { lanes = 4, maxCapacity = 28, seed = 1 } = {}, order = 'rows') {
  if (!Number.isInteger(lanes) || lanes < 1) throw new RangeError('lanes must be positive');
  if (!Number.isInteger(maxCapacity) || maxCapacity < 1) throw new RangeError('maxCapacity must be positive');
  const grid = normalizeGrid(input);
  const index = new WalkableIndex(grid, order);
  const cars = [];
  let remaining = countBeads(grid);
  while (remaining > 0) {
    const counts = new Map();
    for (const bead of index.frontier()) counts.set(bead.color, (counts.get(bead.color) || 0) + 1);
    const candidates = [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    // Stable seed variation only breaks ties, retaining a broad exposed color.
    const best = candidates.filter(item => item[1] === candidates[0][1]);
    const color = best[Math.abs((seed + cars.length) % best.length)][0];
    const removed = consumeColor(grid, color, maxCapacity, index);
    if (!removed.length) throw new Error('queue generation made no progress');
    const order = cars.length;
    cars.push({ id: `car-${order + 1}`, color, capacity: removed.length, remaining: removed.length, order });
    remaining -= removed.length;
  }
  const queues = Array.from({ length: lanes }, () => []);
  for (const car of cars) queues[car.order % lanes].push(car);
  return { queues, solution: cars.map(car => car.order % lanes), cars };
}

/** Current games release a color from the bottom row upward across the crowd. */
export function generateQueues(input, options = {}) {
  return generateWalkableQueues(input, options, 'rows');
}

/** Exact D/D.1 metadata compatibility only; never used for current-game collection. */
export function generatePreviousDQueues(input, options = {}) {
  return generateWalkableQueues(input, options, 'columns');
}

/** C.4 metadata compatibility only. Never use this for D collection or new games. */
export function generateLegacyQueues(input, { lanes = 4, maxCapacity = 28, seed = 1 } = {}) {
  if (!Number.isInteger(lanes) || lanes < 1) throw new RangeError('lanes must be positive');
  if (!Number.isInteger(maxCapacity) || maxCapacity < 1) throw new RangeError('maxCapacity must be positive');
  const grid = normalizeGrid(input), cars = [];
  let remaining = countBeads(grid);
  while (remaining > 0) {
    const counts = new Map();
    for (const bead of bottomFrontier(grid)) counts.set(bead.color, (counts.get(bead.color) || 0) + 1);
    const candidates = [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    const best = candidates.filter(item => item[1] === candidates[0][1]);
    const color = best[Math.abs((seed + cars.length) % best.length)][0];
    let capacity = 0;
    while (capacity < maxCapacity) {
      const target = bottomFrontier(grid).find(bead => bead.color === color);
      if (!target) break;
      grid[target.y][target.x] = null;
      capacity++;
    }
    if (!capacity) throw new Error('queue generation made no progress');
    const order = cars.length;
    cars.push({ id: `car-${order + 1}`, color, capacity, remaining: capacity, order });
    remaining -= capacity;
  }
  const queues = Array.from({ length: lanes }, () => []);
  for (const car of cars) queues[car.order % lanes].push(car);
  return { queues, solution: cars.map(car => car.order % lanes), cars };
}

export class GameEngine {
  constructor({ grid, lanes = 4, slots = 5, maxCapacity = 28, seed = 1, queues } = {}) {
    if (!Number.isInteger(slots) || slots < 1) throw new RangeError('slots must be positive');
    const board = normalizeGrid(grid);
    this.config = { lanes, slots, maxCapacity, seed };
    const generated = queues ? null : generateQueues(board, this.config);
    const initialQueues = clone(queues || generated.queues);
    if (!Array.isArray(initialQueues) || !initialQueues.length || initialQueues.some(lane => !Array.isArray(lane))) {
      throw new TypeError('queues must contain arrays of cars');
    }
    let nextOrder = 0;
    for (const lane of initialQueues) for (const car of lane) {
      if (car.color == null || !Number.isInteger(car.capacity) || car.capacity <= 0) throw new TypeError('cars require a color and positive integer capacity');
      car.id ??= `custom-${nextOrder + 1}`;
      car.remaining = car.capacity;
      car.order ??= nextOrder;
      nextOrder++;
    }
    this.config.lanes = initialQueues.length;
    this.solution = generated?.solution || [];
    const total = countBeads(board);
    this._state = {
      grid: board,
      queues: initialQueues,
      slots: Array.from({ length: slots }, () => null),
      status: total ? 'playing' : 'won',
      remaining: total,
      total,
      moves: 0,
      collected: 0,
      rescued: 0,
    };
    this._cursor = 0;
    this._walkable = new WalkableIndex(board);
    this._initial = this.snapshot();
  }

  get state() { return this._state; }
  get frontier() { return this._walkable.frontier().map(bead => ({ ...bead })); }
  get progress() { return this._state.total ? 1 - this._state.remaining / this._state.total : 1; }

  dispatch(lane, targetSlot = null) {
    const state = this._state;
    if (state.status !== 'playing') return { ok: false, reason: state.status };
    if (!Number.isInteger(lane) || lane < 0 || lane >= state.queues.length || !state.queues[lane].length) {
      return { ok: false, reason: 'empty-lane' };
    }
    const slot = targetSlot == null ? state.slots.findIndex(car => !car) : targetSlot;
    if (!Number.isInteger(slot) || slot < 0 || slot >= state.slots.length || state.slots[slot]) return { ok: false, reason: 'no-slot' };
    const car = state.queues[lane].shift();
    state.slots[slot] = car;
    state.moves++;
    this._evaluate();
    return { ok: true, car: clone(car), lane, slot, status: state.status };
  }

  /** Compatibility gesture: pull a reachable same-color segment in one column. */
  pull(column, slot) {
    const state = this._state;
    const result = { ok: false, removed: [], departed: [], slot, column, status: state.status };
    if (state.status !== 'playing') return { ...result, reason: state.status };
    const car = Number.isInteger(slot) && slot >= 0 && slot < state.slots.length ? state.slots[slot] : null;
    if (!car) return { ...result, reason: 'no-car' };
    const candidates = Number.isInteger(column) && column >= 0 && column < state.grid[0].length ? this.frontier.filter(bead => bead.x === column) : [];
    const target = candidates.find(bead => bead.color === car.color) || candidates[0];
    if (!target) return { ...result, reason: 'empty-column' };
    if (target.color !== car.color) return { ...result, reason: 'color-mismatch' };
    for (let y = target.y; y >= 0 && car.remaining > 0; y--) {
      if (state.grid[y][column] !== car.color) break;
      const next = this._walkable.frontier().find(bead => bead.color === car.color);
      if (result.removed.length && (!next || next.x !== column || next.y !== y)) break;
      const path = this._walkable.path(column, y);
      this._walkable.remove(column, y);
      state.remaining--;
      state.collected++;
      car.remaining--;
      result.removed.push({ x: column, y, color: car.color, slot, carId: car.id, path });
    }
    if (!car.remaining) {
      result.departed.push({ ...clone(car), slot });
      state.slots[slot] = null;
    }
    this._evaluate();
    return { ...result, ok: true, car: clone(car), status: state.status };
  }

  /** budget counts individual beads, making animation speed independent of FPS. */
  tick(budget = 8) {
    const state = this._state;
    const result = { removed: [], departed: [], status: state.status };
    if (state.status !== 'playing') return result;
    budget = Math.max(0, Math.floor(budget));
    for (let n = 0; n < budget; n++) {
      const frontier = this.frontier;
      let shot = false;
      for (let offset = 0; offset < state.slots.length; offset++) {
        const slot = (this._cursor + offset) % state.slots.length;
        const car = state.slots[slot];
        if (!car) continue;
        const target = frontier.find(bead => bead.color === car.color);
        if (!target) continue;
        const path = this._walkable.path(target.x, target.y);
        this._walkable.remove(target.x, target.y);
        state.remaining--;
        state.collected++;
        car.remaining--;
        result.removed.push({ ...target, slot, carId: car.id, path });
        this._cursor = (slot + 1) % state.slots.length;
        if (car.remaining === 0) {
          result.departed.push({ ...clone(car), slot });
          state.slots[slot] = null;
        }
        shot = true;
        break;
      }
      if (!shot) break;
    }
    this._evaluate();
    result.status = state.status;
    return result;
  }

  _evaluate() {
    const state = this._state;
    if (!state.remaining) { state.status = 'won'; return; }
    const frontierColors = new Set(this.frontier.map(bead => bead.color));
    const canShoot = state.slots.some(car => car && frontierColors.has(car.color));
    if (state.slots.every(Boolean) && !canShoot) state.status = 'lost';
    else if (!state.slots.some(Boolean) && state.queues.every(lane => !lane.length)) state.status = 'lost';
    else state.status = 'playing';
  }

  /** Read-only estimate for UI; never mutates state. */
  preview(color, remaining) {
    const reachable = consumeColor(clone(this._state.grid), color, remaining).length;
    return {
      reachable,
      completes: reachable >= remaining,
      exposed: this.frontier.some(bead => bead.color === color),
    };
  }

  /** Prefer a car able to finish now, then maximum immediate collection. */
  hint() {
    const state = this._state;
    if (state.status !== 'playing') return null;
    const open = state.slots.filter(car => !car).length;
    if (!open) return { lane: null, wait: true, reason: '小车正在收珠，等车位腾出来', options: [] };
    const frontierColors = new Set(this.frontier.map(bead => bead.color));
    if (state.slots.some(car => car && frontierColors.has(car.color))) {
      return { lane: null, wait: true, reason: '让场上的小车先收完珠子', options: [] };
    }
    const candidates = [];
    for (let lane = 0; lane < state.queues.length; lane++) {
      const car = state.queues[lane][0];
      if (!car) continue;
      const { reachable, completes } = this.preview(car.color, car.remaining);
      candidates.push({ lane, color: car.color, car: clone(car), reachable, completes });
    }
    candidates.sort((a, b) => Number(b.completes) - Number(a.completes) || (a.completes ? a.car.order - b.car.order : b.reachable - a.reachable) || a.car.order - b.car.order);
    const best = candidates[0];
    if (!best) return { lane: null, wait: false, reason: '队列已空，可以撤回或救援', options: [] };
    const options = candidates.slice(0, 3).map(candidate => ({
      lane: candidate.lane,
      color: candidate.color,
      completes: candidate.completes,
      reachable: candidate.reachable,
    }));
    return { ...best, wait: false, reason: best.completes ? '这辆车能收满离场，释放车位' : best.reachable ? '先收走露出的同色珠子' : '当前颜色被遮挡，建议撤回上一步', options };
  }

  snapshot() {
    return clone({ version: 1, config: this.config, state: this._state, cursor: this._cursor, solution: this.solution });
  }

  restore(snapshot) {
    const saved = typeof snapshot === 'string' ? JSON.parse(snapshot) : clone(snapshot);
    if (saved?.version !== 1 || !saved.state || !saved.config) throw new TypeError('unsupported game snapshot');
    saved.state.grid = normalizeGrid(saved.state.grid);
    if (countBeads(saved.state.grid) !== saved.state.remaining) throw new TypeError('snapshot bead count does not match remaining');
    this.config = saved.config;
    this._state = saved.state;
    this._walkable = new WalkableIndex(saved.state.grid);
    this._cursor = saved.cursor || 0;
    this.solution = saved.solution || [];
    this._evaluate();
    return this._state;
  }

  restart() { this.restore(this._initial); return this._state; }

  /** Free local rescue: remove selected waiting cars and their exact color load. */
  rescue(count = 1) {
    const state = this._state;
    const result = { removed: [], departed: [], status: state.status };
    if (state.status === 'won') return result;
    let rescued = 0;
    for (let slot = 0; slot < state.slots.length && rescued < count; slot++) {
      const car = state.slots[slot];
      if (!car) continue;
      const quota = car.remaining;
      const removed = consumeColor(state.grid, car.color, quota, this._walkable);
      // Rescue can reach beads behind other colors, unlike ordinary collection.
      for (let y = state.grid.length - 1; y >= 0 && removed.length < quota; y--) {
        for (let x = 0; x < state.grid[0].length && removed.length < quota; x++) {
          if (state.grid[y][x] === car.color) {
            this._walkable.remove(x, y);
            removed.push({ x, y, color: car.color });
          }
        }
      }
      for (const bead of removed) result.removed.push({ ...bead, slot, carId: car.id, rescued: true });
      state.remaining -= removed.length;
      state.collected += removed.length;
      state.rescued++;
      state.slots[slot] = null;
      result.departed.push({ ...clone(car), remaining: 0, slot, rescued: true });
      rescued++;
    }
    this._evaluate();
    result.status = state.status;
    return result;
  }
}

export default GameEngine;
