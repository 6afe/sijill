# sijill · سجلّ

A **deterministic replay kit** for games. Record a run as *seed + input
log*, replay it anywhere bit-for-bit, prove a leaderboard score was really
achieved, and when two peers desync, find the exact tick they diverged.

Engine-agnostic: you bring the simulation, sijill brings seeded RNG
streams, run-length-compressed input logs, checksum chains, snapshot
rollback and desync bisection. Zero dependencies, ESM + CJS, TypeScript
types, CLI.

## Install

```sh
npm install sijill
```

## Usage

```js
import { createRng, Recorder, verifyReplay } from 'sijill';

function simulate(seed, inputs) {
  const rng = createRng(seed).fork('coins');
  const state = { x: 0, coins: 0 };
  return inputs.map((input) => {
    if (input === 'right') state.x++;
    if (rng.chance(0.1)) state.coins++;
    return { ...state };
  });
}

const inputs = Array.from({ length: 3600 }, (_, i) => (i % 60 < 30 ? 'right' : null));
const rec = new Recorder({ seed: 42, checksumEvery: 60 });
simulate(42, inputs).forEach((state, i) => rec.record(inputs[i], state));
const replay = rec.export();
console.log('ticks:', replay.ticks, '| input changes stored:', replay.inputs.changes.length,
  '| replay JSON bytes:', JSON.stringify(replay).length);
console.log('verify genuine replay:', verifyReplay(replay, simulate).ok);

// A cheater edits the input log to move during an idle stretch:
const tampered = JSON.parse(JSON.stringify(replay));
tampered.inputs.changes.push([1845, 'right']);
tampered.inputs.changes.sort((a, b) => a[0] - b[0]);
const verdict = verifyReplay(tampered, simulate);
console.log('verify tampered replay:', verdict.ok, '| divergence detected at checksum tick:', verdict.firstDivergentTick);
```

Output (actually run):

```
ticks: 3600 | input changes stored: 120 | replay JSON bytes: 3638
verify genuine replay: true
verify tampered replay: false | divergence detected at checksum tick: 1860
```

A minute of gameplay at 60 ticks/sec is a **3.6 KB** replay — small enough
to attach to a leaderboard entry, a bug report, or a ghost race.

## The contract

Your simulation must be deterministic: same seed + same inputs ⇒ same
state. Inside the simulation use sijill's RNG (never `Math.random`),
fixed timesteps (never wall-clock deltas), and avoid iterating
hash-ordered structures. sijill cannot make a non-deterministic game
deterministic — but `verifyReplay` will tell you the first tick where it
isn't, which is exactly the debugging tool you need.

## API

- `createRng(seed)` — mulberry32; `.next() .int(min,max) .range() .pick()
  .shuffle() .chance(p)`, `.fork('loot')` for independent streams per
  system, `.state` save/restore.
- `new Recorder({ seed, checksumEvery })` — `.record(input, state)` per
  tick, `.export()` → JSON replay. Checksums are *chained* (each hashes
  the previous), so a divergent replay can never heal.
- `verifyReplay(replay, simulate)` — re-simulate and compare;
  `{ ok, firstDivergentTick, expected, actual }`.
- `findDesync(replayA, replayB)` — bisect two checksum chains to the
  first divergent tick, plus the first tick whose input differs.
- `InputLog` — per-tick inputs with run-length compression
  (`.encode() / InputLog.decode() / .stats()`).
- `SnapshotRing(capacity)` — rollback snapshots: `.push(tick, state)`,
  `.at(tick)` newest snapshot at or before a tick.
- `hashState(state)` / `hashString(str)` — stable FNV-1a checksums.

## CLI

```sh
npx sijill inspect replay.json
npx sijill diff peer-a.json peer-b.json   # exit 1 + desync tick
```

## License

MIT © Mohammed Alshehri (6afe)
