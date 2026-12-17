// Packs the console software and signs it, so consoles only install updates made by this project's build.
// Usage: node sign-player.js <player dir> <out .tgz> [private key file]
// Without a private key the bundle is packed but not signed (consoles then refuse to update from it).
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const [dir, out, keyFile = '/run/secrets/update_key'] = process.argv.slice(2);
if (!dir || !out) {
  console.error('Usage: node sign-player.js <player dir> <out .tgz> [private key file]');
  process.exit(2);
}
execFileSync('tar', ['-czf', out, '--exclude=node_modules', '--exclude=test', '-C', dir, '.']);
let key = '';
try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch { /* no key given */ }
if (!key) {
  console.warn('[sign] no signing key: the console software is NOT signed');
  process.exit(0);
}
// the key may arrive with its line breaks lost (pasted into a web form): put the PEM back together
const body = key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
const pem = `-----BEGIN PRIVATE KEY-----\n${(body.match(/.{1,64}/g) || []).join('\n')}\n-----END PRIVATE KEY-----\n`;
let priv;
try {
  priv = crypto.createPrivateKey(pem);
} catch (e) {
  console.error('[sign] the signing key in UPDATE_SIGNING_KEY is not a valid private key:', e.message);
  process.exit(1);
}
const sig = crypto.sign(null, fs.readFileSync(out), priv).toString('base64');
// check against the public key the consoles carry, so a wrong secret is caught here and not on the Pi
const pub = crypto.createPublicKey(fs.readFileSync(require('path').join(dir, 'lib', 'update-key.pem')));
if (!crypto.verify(null, fs.readFileSync(out), pub, Buffer.from(sig, 'base64'))) {
  console.error('[sign] the signing key does not match player/lib/update-key.pem');
  process.exit(1);
}
fs.writeFileSync(out + '.sig', sig + '\n');
console.log('[sign] console software signed');
