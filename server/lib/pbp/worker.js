// Runs the PSP file writer on its own thread, so the vault keeps answering while it compresses.
'use strict';
const { parentPort, workerData } = require('worker_threads');
const { writePbp } = require('./writer');

const { file, opts } = workerData;
// buffers arrive as plain byte arrays
const asBuffer = (v) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v);
opts.res = Object.fromEntries(Object.entries(opts.res || {}).map(([k, v]) => [k, asBuffer(v)]));
opts.discs = opts.discs.map((d, i) => {
  let last = -1;
  return {
    ...d,
    onProgress: (p) => {
      const step = Math.floor(p * 100);
      if (step !== last) { last = step; parentPort.postMessage({ progress: p, disc: i }); }
    },
  };
});
writePbp(file, opts);
parentPort.postMessage({ done: true });
