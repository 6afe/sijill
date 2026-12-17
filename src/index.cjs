'use strict';

/**
 * sijill (سجلّ — "record/log") — a deterministic replay kit for games.
 *
 * Record a run as (seed + input log), replay it anywhere bit-for-bit,
 * prove a leaderboard score was really achieved, and when two peers
 * desync, find the exact tick they diverged. Engine-agnostic: you bring
 * the simulation, sijill brings seeded RNG streams, compressed input
 * logs, checksum chains, snapshot rollback and desync bisection.
 *
 * The contract: your simulation must be deterministic — same seed and
 * same inputs, same state. Use sijill's RNG (never Math.random) and
 * fixed timesteps inside the simulation.
 */

// ------------------------------------------------------------------ hashing
/** FNV-1a 32-bit hash of a string, as 8 hex chars. */
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** JSON with sorted object keys, so equal states stringify equally. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

/** Checksum of any JSON-serializable game state. */
function hashState(state) {
  return hashString(stableStringify(state));
}

// ------------------------------------------------------------------ seeded RNG
function seedToInt(seed) {
  if (typeof seed === 'number') return seed >>> 0;
  return parseInt(hashString(String(seed)), 16) >>> 0;
}

/**
 * Deterministic RNG (mulberry32). Same seed, same sequence, on every
 * platform. fork(label) derives an independent stream (e.g. 'loot',
 * 'ai', 'weather') so adding a roll in one system doesn't shift another.
 */
function createRng(seed = 0) {
  let state = seedToInt(seed);
  const rng = {
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    /** Integer in [min, max] inclusive. */
    int(min, max) {
      return min + Math.floor(rng.next() * (max - min + 1));
    },
    range(min, max) {
      return min + rng.next() * (max - min);
    },
    pick(array) {
      return array[Math.floor(rng.next() * array.length)];
    },
    shuffle(array) {
      const out = [...array];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
    chance(p) {
      return rng.next() < p;
    },
    fork(label) {
      return createRng((seedToInt(seed) ^ parseInt(hashString(String(label)), 16)) >>> 0);
    },
    get state() { return state; },
    set state(v) { state = v >>> 0; },
  };
  return rng;
}

// ------------------------------------------------------------------ input log
/**
 * Per-tick input log with run-length compression: games mostly repeat
 * the same input (holding a direction, doing nothing), so a 10-minute
 * run compresses to a handful of [tick, input] change points.
 */
class InputLog {
  constructor() {
    this.inputs = [];
  }

  get length() { return this.inputs.length; }

  record(input) {
    this.inputs.push(input === undefined ? null : input);
    return this.inputs.length - 1;
  }

  at(tick) {
    return this.inputs[tick];
  }

  /** Compressed form: { ticks, changes: [[tick, input], ...] } */
  encode() {
    const changes = [];
    let prevKey = Symbol('none');
    this.inputs.forEach((input, tick) => {
      const key = stableStringify(input);
      if (key !== prevKey) {
        changes.push([tick, input]);
        prevKey = key;
      }
    });
    return { ticks: this.inputs.length, changes };
  }

  static decode(encoded) {
    const log = new InputLog();
    const inputs = new Array(encoded.ticks).fill(null);
    encoded.changes.forEach(([tick, input], i) => {
      const end = i + 1 < encoded.changes.length ? encoded.changes[i + 1][0] : encoded.ticks;
      for (let t = tick; t < end; t++) inputs[t] = input;
    });
    log.inputs = inputs;
    return log;
  }

  stats() {
    const encoded = this.encode();
    const rawBytes = stableStringify(this.inputs).length;
    const encodedBytes = stableStringify(encoded).length;
    return {
      ticks: this.inputs.length,
      changes: encoded.changes.length,
      rawBytes,
      encodedBytes,
      ratio: rawBytes === 0 ? 0 : Math.round((encodedBytes / rawBytes) * 1000) / 1000,
    };
  }
}

// ------------------------------------------------------------------ recorder / replay
/**
 * Records a run: seed + inputs + a checksum chain over states.
 * The chain (each checksum hashes the previous one) means a tampered
 * or divergent replay can never "heal" — once it differs, it differs
 * forever, which is what makes desync bisection possible.
 *
 *   const rec = new Recorder({ seed: 42 });
 *   for (tick...) { step(input); rec.record(input, state); }
 *   const replay = rec.export(); // JSON-serializable, tiny
 */
class Recorder {
  constructor(options = {}) {
    this.seed = options.seed ?? 0;
    this.checksumEvery = options.checksumEvery ?? 1;
    this.log = new InputLog();
    this.checksums = []; // [{tick, hash}]
    this._chain = hashString('sijill:' + String(this.seed));
  }

  record(input, state) {
    const tick = this.log.record(input);
    if (state !== undefined) {
      this._chain = hashString(this._chain + ':' + hashState(state));
      if (tick % this.checksumEvery === 0) {
        this.checksums.push({ tick, hash: this._chain });
      }
    }
    return tick;
  }

  get ticks() { return this.log.length; }
  get finalChecksum() { return this._chain; }

  export() {
    return {
      format: 'sijill-replay',
      version: 1,
      seed: this.seed,
      ticks: this.log.length,
      checksumEvery: this.checksumEvery,
      inputs: this.log.encode(),
      checksums: this.checksums,
      finalChecksum: this._chain,
    };
  }
}

/**
 * Verify a replay by re-simulating it.
 * simulate(seed, inputs) must return either an array of per-tick states,
 * or { states }, or { checksums: [{tick, hash}] } built the same way
 * Recorder builds them. The common case — return the states — is
 * handled here including the checksum chain.
 * Returns { ok, firstDivergentTick, expected, actual, ticks }.
 */
function verifyReplay(replay, simulate) {
  if (!replay || replay.format !== 'sijill-replay') {
    throw new Error('not a sijill replay (missing format: "sijill-replay")');
  }
  const inputs = InputLog.decode(replay.inputs).inputs;
  const result = simulate(replay.seed, inputs);
  const states = Array.isArray(result) ? result : result.states;
  if (!states) throw new Error('simulate must return an array of states or { states }');

  let chain = hashString('sijill:' + String(replay.seed));
  const expected = new Map(replay.checksums.map((c) => [c.tick, c.hash]));
  for (let tick = 0; tick < states.length; tick++) {
    chain = hashString(chain + ':' + hashState(states[tick]));
    if (expected.has(tick) && expected.get(tick) !== chain) {
      return { ok: false, firstDivergentTick: tick, expected: expected.get(tick), actual: chain, ticks: replay.ticks };
    }
  }
  const ok = chain === replay.finalChecksum && states.length === replay.ticks;
  return {
    ok,
    firstDivergentTick: ok ? null : Math.min(states.length, replay.ticks),
    expected: replay.finalChecksum,
    actual: chain,
    ticks: replay.ticks,
  };
}

/**
 * Find where two runs diverged. Accepts two replays, or two checksum
 * arrays ([{tick, hash}]). Because checksums are chained, divergence is
 * monotone, so this bisects in O(log n) comparisons.
 * Returns { diverged, tick, inputTick } — tick is the first checksum
 * tick that differs; inputTick (replays only) is the first tick whose
 * recorded input differs, which is usually the actual cause.
 */
function findDesync(a, b) {
  const checksA = Array.isArray(a) ? a : a.checksums;
  const checksB = Array.isArray(b) ? b : b.checksums;
  const mapB = new Map(checksB.map((c) => [c.tick, c.hash]));
  const common = checksA.filter((c) => mapB.has(c.tick));
  let lo = 0;
  let hi = common.length - 1;
  let firstBad = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (common[mid].hash === mapB.get(common[mid].tick)) {
      lo = mid + 1;
    } else {
      firstBad = mid;
      hi = mid - 1;
    }
  }
  let inputTick = null;
  if (!Array.isArray(a) && !Array.isArray(b) && a.inputs && b.inputs) {
    const inputsA = InputLog.decode(a.inputs).inputs;
    const inputsB = InputLog.decode(b.inputs).inputs;
    const n = Math.max(inputsA.length, inputsB.length);
    for (let t = 0; t < n; t++) {
      if (stableStringify(inputsA[t]) !== stableStringify(inputsB[t])) { inputTick = t; break; }
    }
  }
  if (firstBad === -1) return { diverged: false, tick: null, inputTick };
  return { diverged: true, tick: common[firstBad].tick, inputTick };
}

// ------------------------------------------------------------------ snapshots
/**
 * Ring buffer of state snapshots for rollback: keep the last N ticks,
 * restore the newest snapshot at or before a tick, re-simulate forward.
 * States are deep-cloned on push and on restore.
 */
class SnapshotRing {
  constructor(capacity = 120) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer');
    this.capacity = capacity;
    this.snapshots = []; // [{tick, state}] ascending
  }

  push(tick, state) {
    const clone = JSON.parse(stableStringify(state));
    const existing = this.snapshots.findIndex((s) => s.tick === tick);
    if (existing >= 0) this.snapshots[existing] = { tick, state: clone };
    else {
      this.snapshots.push({ tick, state: clone });
      this.snapshots.sort((a, b) => a.tick - b.tick);
    }
    while (this.snapshots.length > this.capacity) this.snapshots.shift();
  }

  /** Newest snapshot at or before `tick`, or null. */
  at(tick) {
    let best = null;
    for (const snap of this.snapshots) {
      if (snap.tick <= tick) best = snap;
      else break;
    }
    return best ? { tick: best.tick, state: JSON.parse(stableStringify(best.state)) } : null;
  }

  get size() { return this.snapshots.length; }
  get oldest() { return this.snapshots.length ? this.snapshots[0].tick : null; }
  get newest() { return this.snapshots.length ? this.snapshots[this.snapshots.length - 1].tick : null; }
  clear() { this.snapshots = []; }
}

module.exports = {
  createRng, hashString, hashState, InputLog, Recorder, verifyReplay, findDesync, SnapshotRing,
};
module.exports.default = Recorder;
