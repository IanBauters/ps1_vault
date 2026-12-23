#!/usr/bin/env node
// Checks on the repository that run with every build. Each one comes from a rule of the project:
// no Python, no references to Claude in release notes, a change record entry for each version,
// and the documentation in ASD-STE100 (sentence length and words that STE does not use).
// Use: node tools/repo-checks.js   (from the folder server; exit code 1 when a check fails)
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const problems = [];
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// 1. no Python files
const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
for (const f of files) if (/\.py$/i.test(f)) problems.push(`${f}: Python file (the project uses no Python)`);

// 2. no references to Claude in release notes, the change record and the last commit message
const changes = read('docs/CHANGES.md');
if (/claude/i.test(changes)) problems.push('docs/CHANGES.md: mentions Claude');
for (const f of files.filter((x) => x.startsWith('.github/workflows/'))) {
  read(f).split('\n').forEach((l, i) => {
    if (/(--notes|--title|body:|name:)/.test(l) && /claude/i.test(l)) problems.push(`${f}:${i + 1}: release text mentions Claude`);
  });
}
try {
  const msg = execFileSync('git', ['log', '-1', '--format=%B'], { cwd: ROOT, encoding: 'utf8' });
  if (/claude/i.test(msg)) problems.push('The last commit message mentions Claude');
} catch {
  /* not a git checkout */
}

// 3. each current version has an entry in the change record
const versions = [
  ['Vault', JSON.parse(read('server/package.json')).version],
  ['console', JSON.parse(read('player/package.json')).version],
  ['Android app', read('android/VERSION').trim()],
  ['Disc Tool', read('mac/VERSION').trim()],
];
const heads = changes.split('\n').filter((l) => l.startsWith('## ')).join('\n');
for (const [name, v] of versions) {
  if (!new RegExp(`${name}\\s+${v.replace(/\./g, '\\.')}\\b`, 'i').test(heads)) problems.push(`docs/CHANGES.md: no entry for ${name} ${v}`);
}

// 4. ASD-STE100: sentences of 25 words at most, and no words that STE does not use
const BANNED = /\b(should|ensure|please|could|would|utilize|via)\b/i;
for (const f of files.filter((x) => /^docs\/.*\.md$/.test(x))) {
  let text = read(f);
  if (f.endsWith('CHANGES.md')) text = text.split('## 2026-12-21')[0]; // older entries came before the rule
  text.split('\n').forEach((line, i) => {
    if (line.startsWith('|') || line.startsWith('#') || (line.includes('`') && line.length < 60)) return;
    const body = line.replace(/^\s*(\d+\.|-)\s*/, '');
    for (const s of body.split(/(?<=[.!?])\s+/)) {
      const n = s.split(/\s+/).filter(Boolean).length;
      if (n > 25) problems.push(`${f}:${i + 1}: sentence of ${n} words: "${s.slice(0, 60)}…"`);
    }
    const m = line.replace(/`[^`]*`/g, '').match(BANNED);
    if (m) problems.push(`${f}:${i + 1}: "${m[0]}" is not an STE word`);
  });
}

if (problems.length) {
  console.log(problems.join('\n'));
  console.log(`\n${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  process.exit(1);
}
console.log('Repository checks: all pass');
