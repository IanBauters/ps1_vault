'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-manual-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const store = require('../lib/db');
const manuals = require('../lib/manuals');

const TEXT = `---
game: Test Game
serial: SLES-00001
---
Short introduction.

## Page 1: Front cover

Test Game. PlayStation. PAL.

## Page 2: Controls

Push the X button to jump.
`;

test('a manual text splits into pages and goes to the phone with the booklet scans', () => {
  const { lastInsertRowid: gid } = store.run("INSERT INTO games(title, franchise) VALUES('Test Game', 'Disney')");
  const { lastInsertRowid: eid } = store.run("INSERT INTO editions(game_id, label, serial) VALUES(?, 'Original', 'SLES-00001')", gid);
  const p = manuals.parse(TEXT);
  assert.strictEqual(p.meta.serial, 'SLES-00001');
  assert.strictEqual(p.intro, 'Short introduction.');
  assert.deepStrictEqual(p.pages.map((x) => [x.page, x.title]), [[1, 'Front cover'], [2, 'Controls']]);
  assert.throws(() => manuals.save(eid, 'no pages here'), /No pages found/);
  assert.strictEqual(manuals.save(eid, TEXT).pages, 2);
  for (const page of [1, 2, 3]) store.run("INSERT INTO scans(edition_id, kind, page, file, original) VALUES(?, 'booklet_page', ?, ?, 'sheet.png')", eid, page, `${page}.jpg`);
  const out = manuals.forPhone(Number(eid));
  assert.strictEqual(out.pages.length, 3);
  assert.strictEqual(out.pages[1].text, 'Push the X button to jump.');
  assert.strictEqual(out.pages[1].image, `/media/scans/${eid}/2.jpg`);
  assert.strictEqual(out.pages[2].text, '');
  manuals.remove(eid);
  assert.strictEqual(manuals.get(eid), null);
  assert.strictEqual(manuals.forPhone(Number(eid)).hasText, false);
});
