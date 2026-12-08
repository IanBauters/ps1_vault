// A small sequential job queue backed by the jobs table.
'use strict';
const store = require('./db');

const handlers = {};
const queue = [];
let running = false;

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
  const { lastInsertRowid } = store.run('INSERT INTO jobs(kind, title) VALUES(?, ?)', kind, title);
  queue.push({ id: Number(lastInsertRowid), kind, payload });
  setImmediate(next);
  return Number(lastInsertRowid);
}

async function next() {
  if (running || !queue.length) return;
  running = true;
  const job = queue.shift();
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
    const result = await handlers[job.kind](job.payload, ctx);
    update(job.id, { status: 'done', progress: 1, result: JSON.stringify(result ?? null) });
  } catch (e) {
    console.error(`[job ${job.id}] ${job.kind} failed:`, e);
    update(job.id, { status: 'failed', message: e.message });
  } finally {
    running = false;
    setImmediate(next);
  }
}

// Jobs that were interrupted by a restart are marked as failed.
store.run("UPDATE jobs SET status = 'failed', message = 'Interrupted by a restart' WHERE status IN ('queued','running')");

module.exports = { register, enqueue, update };
