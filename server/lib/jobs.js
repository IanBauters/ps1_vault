// The job queue, backed by the jobs table. Two lanes: one for the console (a game a console waits for),
// one for everything else, so a console never waits behind a long import or booklet.
// Queued jobs are kept over a restart; jobs that need an upload that is gone are marked failed.
'use strict';
const store = require('./db');
const config = require('./config');

const handlers = {};
const CONSOLE_KINDS = new Set(['chd']);
const lanes = { main: { queue: [], running: false }, console: { queue: [], running: false } };
const laneOf = (kind) => (CONSOLE_KINDS.has(kind) ? lanes.console : lanes.main);

function register(kind, fn) {
  handlers[kind] = fn;
}

function update(id, fields) {
  const keys = Object.keys(fields);
  store.run(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => fields[k]), id);
}

function enqueue(kind, title, payload = {}) {
  const existing = store.get("SELECT id FROM jobs WHERE kind = ? AND title = ? AND status IN ('queued','running')", kind, title);
  if (existing) return existing.id;
  const { lastInsertRowid } = store.run('INSERT INTO jobs(kind, title, payload) VALUES(?, ?, ?)', kind, title, JSON.stringify(payload));
  const job = { id: Number(lastInsertRowid), kind, payload };
  laneOf(kind).queue.push(job);
  setImmediate(() => next(laneOf(kind)));
  return job.id;
}

async function next(lane) {
  if (lane.running || !lane.queue.length) return;
  lane.running = true;
  const job = lane.queue.shift();
  update(job.id, { status: 'running' });
  let lastWrite = 0;
  const ctx = {
    progress(p, message) {
      const now = Date.now();
      if (now - lastWrite < 500 && p < 1) return;
      lastWrite = now;
      update(job.id, message ? { progress: p, message } : { progress: p });
    },
    log(message) {
      update(job.id, { message });
    },
  };
  try {
    if (!handlers[job.kind]) throw new Error(`No handler for ${job.kind}`);
    const result = await handlers[job.kind](job.payload, ctx);
    update(job.id, { status: 'done', progress: 1, result: JSON.stringify(result ?? null) });
  } catch (e) {
    console.error(`[job ${job.id}] ${job.kind} failed:`, e);
    update(job.id, { status: 'failed', message: e.message });
  } finally {
    lane.running = false;
    setImmediate(() => next(lane));
  }
}

// After a restart: jobs that waited (or ran) start again, unless they need an upload that was cleared.
function resume() {
  for (const j of store.all("SELECT id, kind, payload FROM jobs WHERE status IN ('queued','running') ORDER BY id")) {
    const payload = j.payload ? JSON.parse(j.payload) : null;
    if (!payload || (j.payload || '').includes(config.tmpDir)) {
      update(j.id, { status: 'failed', message: 'Interrupted by a restart. Start it again.' });
      continue;
    }
    update(j.id, { status: 'queued', progress: 0 });
    laneOf(j.kind).queue.push({ id: j.id, kind: j.kind, payload });
  }
  for (const lane of Object.values(lanes)) setImmediate(() => next(lane));
}

module.exports = { register, enqueue, update, resume, lanes };
