import pkg from './index.cjs';

export const createRng = pkg.createRng;
export const hashString = pkg.hashString;
export const hashState = pkg.hashState;
export const InputLog = pkg.InputLog;
export const Recorder = pkg.Recorder;
export const verifyReplay = pkg.verifyReplay;
export const findDesync = pkg.findDesync;
export const SnapshotRing = pkg.SnapshotRing;
export default pkg.Recorder;
