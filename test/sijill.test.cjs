'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const s = require('../src/index.cjs');

// A tiny deterministic game: player moves, coins spawn from seeded RNG.
function simulate(seed, inputs) {
  const rng = s.createRng(seed).fork('coins');
  const state = { x: 0, y: 0, coins: 0, tick: 0 };
  const states = [];
  for (const input of inputs) {
    if (input === 'left') state.x--;
    if (input === 'right') state.x++;
    if (input === 'jump') state.y += 2;
    if (rng.chance(0.1)) state.coins++;
    state.tick++;
    states.push({ ...state });
  }
  return states;
}

function recordRun(seed, inputs) {
  const rec = new s.Recorder({ seed });
  const states = simulate(seed, inputs);
  inputs.forEach((input, i) => rec.record(input, states[i]));
  return rec.export();
}

test('RNG is deterministic per seed, differs across seeds', () => {
  const a = s.createRng(42);
  const b = s.createRng(42);
  const c = s.createRng(43);
  const seqA = Array.from({ length: 100 }, () => a.next());
  assert.deepEqual(seqA, Array.from({ length: 100 }, () => b.next()));
  assert.notDeepEqual(seqA, Array.from({ length: 100 }, () => c.next()));
  for (const v of seqA) assert.ok(v >= 0 && v < 1);
});

test('RNG helpers and forked streams are independent', () => {
  const rng = s.createRng('match-1');
  for (let i = 0; i < 1000; i++) {
    const v = rng.int(1, 6);
    assert.ok(v >= 1 && v <= 6);
  }
  const loot1 = s.createRng(7).fork('loot');
  const loot2 = s.createRng(7).fork('loot');
  const ai = s.createRng(7).fork('ai');
  assert.equal(loot1.next(), loot2.next());
  assert.notEqual(s.createRng(7).fork('loot').next(), ai.next());
  const shuffled = s.createRng(1).shuffle([1, 2, 3, 4, 5]);
  assert.deepEqual([...shuffled].sort(), [1, 2, 3, 4, 5]);
  // state save/restore resumes the sequence
  const r = s.createRng(9);
  r.next(); r.next();
  const saved = r.state;
  const expected = r.next();
  r.state = saved;
  assert.equal(r.next(), expected);
});

test('hashState ignores key order, detects changes', () => {
  assert.equal(s.hashState({ a: 1, b: [2, 3] }), s.hashState({ b: [2, 3], a: 1 }));
  assert.notEqual(s.hashState({ a: 1 }), s.hashState({ a: 2 }));
});

test('InputLog run-length compression round-trips', () => {
  const log = new s.InputLog();
  const inputs = [...Array(500).fill(null), ...Array(300).fill('right'), 'jump', ...Array(199).fill(null)];
  inputs.forEach((i) => log.record(i));
  const encoded = log.encode();
  assert.equal(encoded.ticks, 1000);
  assert.equal(encoded.changes.length, 4);
  assert.deepEqual(s.InputLog.decode(encoded).inputs, inputs);
  const stats = log.stats();
  assert.ok(stats.ratio < 0.05, `ratio ${stats.ratio}`);
});

test('record + verify a genuine replay', () => {
  const inputs = Array.from({ length: 600 }, (_, i) => (i % 50 < 25 ? 'right' : i % 50 === 25 ? 'jump' : null));
  const replay = recordRun(1234, inputs);
  assert.equal(replay.ticks, 600);
  const result = s.verifyReplay(replay, simulate);
  assert.equal(result.ok, true);
  assert.equal(result.firstDivergentTick, null);
});

test('tampered input is caught at the exact tick', () => {
  const inputs = Array(200).fill(null);
  const replay = recordRun(5, inputs);
  // Attacker edits the input log to claim they moved at tick 100
  const tampered = JSON.parse(JSON.stringify(replay));
  const log = s.InputLog.decode(tampered.inputs);
  log.inputs[100] = 'right';
  tampered.inputs = log.encode();
  const result = s.verifyReplay(tampered, simulate);
  assert.equal(result.ok, false);
  assert.equal(result.firstDivergentTick, 100);
});

test('wrong seed fails verification immediately-ish', () => {
  const replay = recordRun(5, Array(100).fill(null));
  const result = s.verifyReplay({ ...replay, seed: 6 }, simulate);
  assert.equal(result.ok, false);
});

test('findDesync bisects to the divergence tick and input cause', () => {
  const inputsA = Array(1000).fill(null);
  const inputsB = [...inputsA];
  inputsB[777] = 'jump';
  const a = recordRun(3, inputsA);
  const b = recordRun(3, inputsB);
  const result = s.findDesync(a, b);
  assert.equal(result.diverged, true);
  assert.equal(result.tick, 777);
  assert.equal(result.inputTick, 777);
  assert.equal(s.findDesync(a, a).diverged, false);
});

test('checksumEvery thins stored checksums but chain still verifies', () => {
  const rec = new s.Recorder({ seed: 1, checksumEvery: 60 });
  const inputs = Array(600).fill('right');
  const states = simulate(1, inputs);
  inputs.forEach((input, i) => rec.record(input, states[i]));
  const replay = rec.export();
  assert.equal(replay.checksums.length, 10);
  assert.equal(s.verifyReplay(replay, simulate).ok, true);
});

test('SnapshotRing rollback semantics', () => {
  const ring = new s.SnapshotRing(3);
  for (let tick = 0; tick < 10; tick++) ring.push(tick, { tick, hp: 100 - tick });
  assert.equal(ring.size, 3);
  assert.equal(ring.oldest, 7);
  assert.equal(ring.at(9).state.hp, 91);
  assert.equal(ring.at(100).tick, 9);
  assert.equal(ring.at(5), null); // evicted
  // restored state is a clone
  const snap = ring.at(9);
  snap.state.hp = 0;
  assert.equal(ring.at(9).state.hp, 91);
});

test('rollback + re-simulate reproduces the original future', () => {
  const inputs = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? 'right' : null));
  const states = simulate(77, inputs);
  const ring = new s.SnapshotRing(10);
  states.forEach((state, tick) => { if (tick % 50 === 0) ring.push(tick, state); });
  const snap = ring.at(200);
  assert.equal(snap.tick, 200);
  // Re-simulating from scratch to tick 200 must match the snapshot:
  // determinism is what makes rollback sound.
  assert.deepEqual(simulate(77, inputs.slice(0, 201))[200], snap.state);
});

test('CLI inspect and diff', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sijill-'));
  const a = recordRun(3, Array(100).fill(null));
  const bInputs = Array(100).fill(null); bInputs[50] = 'jump';
  const b = recordRun(3, bInputs);
  const fa = path.join(dir, 'a.json'); fs.writeFileSync(fa, JSON.stringify(a));
  const fb = path.join(dir, 'b.json'); fs.writeFileSync(fb, JSON.stringify(b));
  const bin = path.join(__dirname, '..', 'bin', 'sijill.js');
  const inspect = execFileSync(process.execPath, [bin, 'inspect', fa], { encoding: 'utf8' });
  assert.match(inspect, /ticks: 100/);
  const diff = spawnSync(process.execPath, [bin, 'diff', fa, fb], { encoding: 'utf8' });
  assert.equal(diff.status, 1);
  assert.match(diff.stdout, /desync at tick 50/);
});

test('ESM entry', async () => {
  const esm = await import('../src/index.mjs');
  assert.equal(typeof esm.Recorder, 'function');
  assert.equal(esm.default, esm.Recorder);
});
