// PlayStation serials in one form everywhere: SCES03235, sces_032.35 or SCES 03235 → SCES-03235.
'use strict';

function normSerial(s) {
  const m = String(s || '').toUpperCase().trim().match(/^([A-Z]{4})[\s_.-]?(\d{3})\.?(\d{2})$/);
  return m ? `${m[1]}-${m[2]}${m[3]}` : null;
}

/** For a field that may stay empty: null for empty, the normal form, or undefined when it is not a serial. */
function serialField(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  return normSerial(v) || undefined;
}

module.exports = { normSerial, serialField };
