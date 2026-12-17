#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const s = require('../src/index.cjs');

const [cmd, ...args] = process.argv.slice(2);

function usage() {
  console.log(`sijill (سجلّ) — deterministic replay kit

Usage:
  sijill inspect <replay.json>          seed, ticks, compression, final checksum
  sijill diff <a.json> <b.json>         first tick where two replays desync`);
}

function load(file) {
  const replay = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (replay.format !== 'sijill-replay') throw new Error(`${file} is not a sijill replay`);
  return replay;
}

try {
  if (cmd === 'inspect') {
    const replay = load(args[0]);
    const log = s.InputLog.decode(replay.inputs);
    const stats = log.stats();
    console.log(`seed: ${replay.seed}`);
    console.log(`ticks: ${replay.ticks} (input changes: ${stats.changes}, compression ratio: ${stats.ratio})`);
    console.log(`checksums: ${replay.checksums.length} (every ${replay.checksumEvery} tick)`);
    console.log(`final checksum: ${replay.finalChecksum}`);
  } else if (cmd === 'diff') {
    const result = s.findDesync(load(args[0]), load(args[1]));
    if (!result.diverged) console.log('no desync: checksum chains agree');
    else console.log(`desync at tick ${result.tick}` +
      (result.inputTick !== null ? ` (first differing input at tick ${result.inputTick})` : ''));
    process.exit(result.diverged ? 1 : 0);
  } else {
    usage();
    process.exit(cmd === '--help' || cmd === '-h' ? 0 : 1);
  }
} catch (err) {
  console.error('sijill:', err.message);
  process.exit(1);
}
