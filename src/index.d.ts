export interface Rng {
  next(): number;
  int(min: number, max: number): number;
  range(min: number, max: number): number;
  pick<T>(array: T[]): T;
  shuffle<T>(array: T[]): T[];
  chance(p: number): boolean;
  fork(label: string): Rng;
  state: number;
}
export declare function createRng(seed?: number | string): Rng;
export declare function hashString(str: string): string;
export declare function hashState(state: unknown): string;

export interface EncodedInputLog {
  ticks: number;
  changes: [number, unknown][];
}

export declare class InputLog {
  inputs: unknown[];
  readonly length: number;
  record(input: unknown): number;
  at(tick: number): unknown;
  encode(): EncodedInputLog;
  static decode(encoded: EncodedInputLog): InputLog;
  stats(): { ticks: number; changes: number; rawBytes: number; encodedBytes: number; ratio: number };
}

export interface Replay {
  format: 'sijill-replay';
  version: 1;
  seed: number | string;
  ticks: number;
  checksumEvery: number;
  inputs: EncodedInputLog;
  checksums: { tick: number; hash: string }[];
  finalChecksum: string;
}

export declare class Recorder {
  constructor(options?: { seed?: number | string; checksumEvery?: number });
  record(input: unknown, state?: unknown): number;
  readonly ticks: number;
  readonly finalChecksum: string;
  export(): Replay;
}

export declare function verifyReplay(
  replay: Replay,
  simulate: (seed: number | string, inputs: unknown[]) => unknown[] | { states: unknown[] }
): { ok: boolean; firstDivergentTick: number | null; expected: string; actual: string; ticks: number };

export declare function findDesync(
  a: Replay | { tick: number; hash: string }[],
  b: Replay | { tick: number; hash: string }[]
): { diverged: boolean; tick: number | null; inputTick: number | null };

export declare class SnapshotRing {
  constructor(capacity?: number);
  push(tick: number, state: unknown): void;
  at(tick: number): { tick: number; state: unknown } | null;
  readonly size: number;
  readonly oldest: number | null;
  readonly newest: number | null;
  clear(): void;
}

export default Recorder;
