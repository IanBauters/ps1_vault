// Addresses of scan images with a version that changes when the file changes,
// so browsers, the phone app and the console fetch a scan again after it was made again.
'use strict';
const fs = require('fs');
const path = require('path');
const config = require('./config');

/** ?v=… from the file's size and change time; empty when the file is missing. */
function version(editionId, file) {
  try {
    const st = fs.statSync(path.join(config.scansDir, String(editionId), file));
    return `?v=${Math.round(st.mtimeMs).toString(36)}${st.size.toString(36)}`;
  } catch {
    return '';
  }
}

const thumbName = (file) => file.replace(/(\.\w+)$/, '_t$1');

/** The address of a scan image (or its thumbnail) with its version. */
function scanUrl(editionId, file, { thumb = false } = {}) {
  const f = thumb ? thumbName(file) : file;
  return `/media/scans/${editionId}/${f}${version(editionId, f)}`;
}

module.exports = { version, scanUrl, thumbName };
