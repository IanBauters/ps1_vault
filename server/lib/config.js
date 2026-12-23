'use strict';
const path = require('path');

const dataDir = process.env.DATA_DIR || path.resolve(__dirname, '../../data');
const inboxDir = process.env.INBOX_DIR || path.resolve(__dirname, '../../inbox');

module.exports = {
  appName: process.env.APP_NAME || 'PS1 Vault',
  port: Number(process.env.PORT || 8080),
  dataDir,
  inboxDir,
  mastersDir: path.join(dataDir, 'masters'),
  scansDir: path.join(dataDir, 'scans'),
  cacheDir: path.join(dataDir, 'cache'),
  systemDir: path.join(dataDir, 'system'),
  tmpDir: path.join(dataDir, 'tmp'),
  trashDir: path.join(dataDir, 'trash'),
  redumpUrl: process.env.REDUMP_URL || 'http://redump.org/datfile/psx/',
  // Reference SHA-1s for the PSP loader files, used only to tell the user whether an upload looks right.
  knownLoader: {
    'DATA.PSP': 'fb28fcccbf88e2363713121113a403964c3a79dd',
    'PGD.BIN': '8fcabcf70a882a83961b32228f5f75d92e9a4743',
  },
};
