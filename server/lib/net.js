// Web requests with a time limit, over HTTPS where the site offers it.
'use strict';

/**
 * fetch() that tries https:// first for an http:// address, and falls back to http:// only
 * when the secure connection cannot be made at all. Every request has a time limit.
 */
async function fetchSecure(url, opts = {}, timeoutMs = 30000) {
  const signal = () => AbortSignal.timeout(timeoutMs);
  if (/^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.|\[::1\])/i.test(url)) {
    try {
      return await fetch(url.replace(/^http:/i, 'https:'), { ...opts, signal: signal() });
    } catch (e) {
      if (e.name === 'TimeoutError') throw new Error(`No answer from ${new URL(url).host} within ${Math.round(timeoutMs / 1000)} s`);
      console.log(`[net] no secure connection to ${new URL(url).host} (${e.cause?.code || e.message}), using http`);
    }
  }
  try {
    return await fetch(url, { ...opts, signal: signal() });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error(`No answer from ${new URL(url).host} within ${Math.round(timeoutMs / 1000)} s`);
    throw e;
  }
}

module.exports = { fetchSecure };
