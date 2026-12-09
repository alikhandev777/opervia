'use strict';
const { isIP } = require('node:net');
const { networkInterfaces } = require('node:os');
const { resolve } = require('node:path');
function privateIPv4(host) {
  if (isIP(host) !== 4) return false;
  const [a,b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
function endpoint(host, port = 8443, interfaces = networkInterfaces()) {
  if (typeof host !== 'string' || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 3000 || port === 2019) throw Error('Invalid pilot listener');
  if (host === 'localhost') return { origin: `https://localhost:${port}`, bind: '127.0.0.1', lan: false };
  if (!privateIPv4(host) || !Object.values(interfaces).flat().some(i => i && !i.internal && i.address === host)) throw Error('LAN host must be an assigned private IPv4 address');
  return { origin: `https://${host}:${port}`, bind: host, lan: true };
}
function localDb(value, { admin = false } = {}) {
  let url; try { url = new URL(value); } catch { throw Error('Set a valid local PostgreSQL connection URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.search || url.hash || !url.username || !/^\/[a-zA-Z0-9_]+$/.test(url.pathname)) throw Error('Pilot accepts only a loopback PostgreSQL URL without query options');
  if (admin ? url.pathname !== '/postgres' : ['/postgres','/template0','/template1'].includes(url.pathname)) throw Error('Use the designated local pilot database (or postgres for test administration)');
  return url;
}
function apiEnvironment(env, target, issuer, media) {
  const db = localDb(env.DATABASE_URL);
  if (env.DATABASE_MIGRATION_URL) {
    const migration = localDb(env.DATABASE_MIGRATION_URL);
    if (migration.hostname !== db.hostname || (migration.port || '5432') !== (db.port || '5432') || migration.pathname !== db.pathname) throw Error('Migration URL must refer to the same pilot database');
  }
  if (env.NODE_ENV === 'production') throw Error('This launcher is for a disconnected test/staging database only');
  if (typeof env.CSRF_SECRET !== 'string' || env.CSRF_SECRET.length < 32 || (target.lan && env.CSRF_SECRET.startsWith('dev-only-'))) throw Error('Configure a unique CSRF_SECRET before LAN hosting');
  return { ...env, NODE_ENV:'development', API_HOST:'127.0.0.1', API_PORT:'3000', COOKIE_SECURE:'true', TRUSTED_ORIGINS:target.origin, TRUST_PROXY:'false', TRUST_PROXY_HOPS:'1', API_DOCS_ENABLED:'false', CONTRACT_PROBE_ENABLED:'false', DESKTOP_SIGNING_KEY_FILE:resolve(issuer), MEDIA_STORAGE_DIR:resolve(media) };
}
module.exports = { privateIPv4, endpoint, localDb, apiEnvironment };
