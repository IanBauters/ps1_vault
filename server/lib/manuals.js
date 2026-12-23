// Manual texts in ASD-STE100 (Simplified Technical English), one section per booklet page.
// The texts live in the vault's database only. They are not part of the source code.
'use strict';
const media = require('./media');
const store = require('./db');

const MAX = 512 * 1024;

/**
 * Splits a manual text into pages. A page starts with a heading line such as
 * "## Page 3: Controls". Text before the first page heading (and YAML front matter) is the introduction.
 */
function parse(text) {
  let body = String(text || '').replace(/\r\n?/g, '\n');
  const meta = {};
  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (m) meta[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, '').trim();
    }
    body = body.slice(fm[0].length);
  }
  const pages = [];
  let intro = '';
  let cur = null;
  for (const line of body.split('\n')) {
    const h = line.match(/^#{1,3}\s*(?:Page|Pagina|Bladzijde|p\.)\s*(\d+)\s*(?:[:.–—-]\s*(.*))?$/i);
    if (h) {
      cur = { page: Number(h[1]), title: (h[2] || '').trim(), text: '' };
      pages.push(cur);
    } else if (cur) cur.text += line + '\n';
    else intro += line + '\n';
  }
  for (const p of pages) p.text = p.text.trim();
  return { meta, intro: intro.trim(), pages };
}

function get(editionId) {
  const row = store.get('SELECT text, updated_at FROM manuals WHERE edition_id = ?', editionId);
  if (!row) return null;
  return { text: row.text, updated: row.updated_at, ...parse(row.text) };
}

function info(editionId) {
  const row = store.get('SELECT text, updated_at FROM manuals WHERE edition_id = ?', editionId);
  if (!row) return null;
  return { pages: parse(row.text).pages.length, updated: row.updated_at };
}

function save(editionId, text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('The manual text is empty');
  if (Buffer.byteLength(text) > MAX) throw new Error('The manual text is too large (512 KB at most)');
  const parsed = parse(text);
  if (!parsed.pages.length) throw new Error('No pages found. Start each page with a line such as "## Page 1: Front cover"');
  store.run(
    "INSERT INTO manuals(edition_id, text, updated_at) VALUES(?, ?, datetime('now')) ON CONFLICT(edition_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at",
    editionId, text
  );
  return info(editionId);
}

function remove(editionId) {
  store.run('DELETE FROM manuals WHERE edition_id = ?', editionId);
}

/** Everything the phone needs to show the booklet as a book, with the STE text per page. */
function forPhone(editionId) {
  const ed = store.get('SELECT e.id, e.serial, e.label, g.title FROM editions e JOIN games g ON g.id = e.game_id WHERE e.id = ?', editionId);
  if (!ed) return null;
  const rows = store.all("SELECT id, page, file, width, height FROM scans WHERE edition_id = ? AND kind = 'booklet_page' ORDER BY page, id", editionId);
  const m = get(editionId);
  if (!rows.length && !m) return null;
  const textFor = new Map((m?.pages || []).map((p) => [p.page, p]));
  const pages = rows.map((r, i) => {
    const no = r.page || i + 1;
    const t = textFor.get(no);
    return {
      page: no,
      image: media.scanUrl(editionId, r.file),
      thumb: media.scanUrl(editionId, r.file, { thumb: true }),
      width: r.width,
      height: r.height,
      title: t?.title || '',
      text: t?.text || '',
    };
  });
  // text pages without a scan still show in reader mode
  for (const p of m?.pages || []) if (!rows.some((r, i) => (r.page || i + 1) === p.page)) pages.push({ page: p.page, image: null, thumb: null, width: 0, height: 0, title: p.title, text: p.text });
  pages.sort((a, b) => a.page - b.page);
  return { editionId, title: ed.title, serial: ed.serial, intro: m?.intro || '', hasText: !!m, updated: m?.updated || null, pages };
}

module.exports = { parse, get, info, save, remove, forPhone };
