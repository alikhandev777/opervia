'use strict';
function normalizeOrigin(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Enter an HTTPS origin');
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS origin only, without credentials, paths, query strings or fragments');
  }
  return url.origin;
}
function sameOrigin(value, origin) {
  try { return new URL(value).protocol === 'https:' && new URL(value).origin === origin; }
  catch { return false; }
}
module.exports = { normalizeOrigin, sameOrigin };
