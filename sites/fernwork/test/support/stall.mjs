// Finds unit tests that depend on the clock, without loading the machine: the event loop stands still again and again, as
// on a full machine (the thread sleeps, it does not compute).
//   NODE_OPTIONS="--import $PWD/test/support/stall.mjs" node scripts/test-known.mjs 'test/unit/pdf-editor/*.test.mjs'
const cell = new Int32Array(new SharedArrayBuffer(4));
const stallMs = Number(process.env.STALL_MS || 150);
setInterval(() => Atomics.wait(cell, 0, 0, stallMs), Number(process.env.STALL_EVERY_MS || 20)).unref();
