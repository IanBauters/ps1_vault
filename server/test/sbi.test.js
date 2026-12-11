'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sbi-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
fs.mkdirSync(path.join(tmp, 'data', 'tmp'), { recursive: true });

const sbiBuf = (n) => Buffer.concat([Buffer.from('SBI\0', 'latin1'), Buffer.alloc(14 * n, 1)]);

test('loads a nested SBI set and attaches it to matching rips', async () => {
  const store = require('../lib/db');
  const config = require('../lib/config');
  const sbi = require('../lib/sbi');
  // Redump's set: a zip of zips
  const src = path.join(tmp, 'src');
  fs.mkdirSync(path.join(src, 'inner'), { recursive: true });
  const name = 'Walt Disney World Quest - Magical Racing Tour (Europe) (En,Fr,De,Es,It,Nl,Sv,No,Da)';
  fs.writeFileSync(path.join(src, 'inner', `${name}.sbi`), sbiBuf(16));
  execFileSync('7z', ['a', path.join(src, 'one.zip'), path.join(src, 'inner', `${name}.sbi`)], { stdio: 'ignore' });
  fs.writeFileSync(path.join(src, 'Other Game (Europe).sbi'), sbiBuf(32));
  fs.writeFileSync(path.join(src, 'broken.sbi'), Buffer.from('nope'));
  const pack = path.join(tmp, 'pack.zip');
  execFileSync('7z', ['a', pack, path.join(src, 'one.zip'), path.join(src, 'Other Game (Europe).sbi'), path.join(src, 'broken.sbi')], { stdio: 'ignore' });
  assert.equal(await sbi.loadPack(pack), 2);

  const mk = (rname) => {
    const id = Number(store.run("INSERT INTO dumps(redump_name, folder, cue_file) VALUES(?, 'x', 'Game.cue')", rname).lastInsertRowid);
    store.run('UPDATE dumps SET folder = ? WHERE id = ?', String(id), id);
    fs.mkdirSync(path.join(config.mastersDir, String(id)), { recursive: true });
    return id;
  };
  const mrt = mk(name);
  const plain = mk('Disney\'s Tarzan (Europe)');
  assert.equal(sbi.needsSbi(name), true);
  assert.equal(sbi.needsSbi('Disney\'s Tarzan (Europe)'), false);
  assert.equal(sbi.attachAll(), 1);
  const d = store.get('SELECT * FROM dumps WHERE id = ?', mrt);
  assert.equal(d.sbi_file, 'Game.sbi');
  assert.ok(sbi.isSbi(fs.readFileSync(path.join(config.mastersDir, String(mrt), 'Game.sbi'))));
  assert.equal(store.get('SELECT sbi_file FROM dumps WHERE id = ?', plain).sbi_file, null);

  // adding one by hand checks it's really an SBI
  const bad = path.join(tmp, 'bad.sbi');
  fs.writeFileSync(bad, 'hello');
  assert.throws(() => sbi.attach(plain, bad), /not an SBI/);
});
