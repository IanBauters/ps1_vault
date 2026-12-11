'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'removal-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

test('deleting an edition or a game takes what is only theirs, and nothing else', () => {
  const store = require('../lib/db');
  const config = require('../lib/config');
  const removal = require('../lib/removal');
  const game = (t) => Number(store.run('INSERT INTO games(title) VALUES(?)', t).lastInsertRowid);
  const ed = (g) => Number(store.run('INSERT INTO editions(game_id) VALUES(?)', g).lastInsertRowid);
  const rip = (name, size) => {
    const id = Number(store.run("INSERT INTO dumps(redump_name, folder, cue_file, total_size) VALUES(?, 'pending', 'x.cue', ?)", name, size).lastInsertRowid);
    store.run('UPDATE dumps SET folder = ? WHERE id = ?', String(id), id);
    fs.mkdirSync(path.join(config.mastersDir, String(id)), { recursive: true });
    fs.writeFileSync(path.join(config.mastersDir, String(id), 'x.bin'), 'x');
    return id;
  };
  const link = (e, d, n = 1) => store.run('INSERT INTO edition_discs(edition_id, disc_no, dump_id) VALUES(?,?,?)', e, n, d);

  const g = game('Tarzan');
  const regular = ed(g);
  const platinum = ed(g);
  const shared = rip('Tarzan (Europe)', 600);
  const own = rip('Tarzan (Europe) (Rev 1)', 400);
  link(regular, shared);
  link(platinum, shared);
  link(platinum, own, 2);
  store.run("INSERT INTO scans(edition_id, kind, file) VALUES(?, 'front', 'x.jpg')", platinum);

  // the Platinum edition: its own rip goes, the shared one stays
  const imp = removal.editionImpact(platinum);
  assert.deepEqual([imp.rips, imp.bytes, imp.shared, imp.scans, imp.last], [1, 400, 1, 1, false]);
  removal.deleteEdition(platinum);
  assert.ok(!fs.existsSync(path.join(config.mastersDir, String(own))));
  assert.ok(fs.existsSync(path.join(config.mastersDir, String(shared))));
  assert.equal(store.get('SELECT COUNT(*) n FROM dumps').n, 1);

  // the last edition: the whole game goes, with its rip
  assert.equal(removal.editionImpact(regular).last, true);
  const r = removal.deleteEdition(regular);
  assert.equal(r.gameDeleted, true);
  assert.equal(store.get('SELECT COUNT(*) n FROM games WHERE id = ?', g).n, 0);
  assert.equal(store.get('SELECT COUNT(*) n FROM dumps').n, 0);
  assert.ok(!fs.existsSync(path.join(config.mastersDir, String(shared))));

  // a game without rips is fine too
  const g2 = game('Hercules');
  ed(g2);
  assert.equal(removal.gameImpact(g2).rips, 0);
  removal.deleteGame(g2);
  assert.equal(store.get('SELECT COUNT(*) n FROM games').n, 0);
});
