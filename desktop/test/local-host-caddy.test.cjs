'use strict';
const {test}=require('node:test'); const assert=require('node:assert/strict');
const {caddyConfig}=require('../scripts/local-host-caddy.cjs');
test('Caddy config uses private listener, local TLS, same-origin API and SPA fallback',()=>{
 const config=caddyConfig('localhost',8443,'apps/web/dist');
 for(const text of ['admin off','bind 127.0.0.1','tls internal','reverse_proxy 127.0.0.1:3000','try_files {path} /index.html','file_server']) assert.ok(config.includes(text));
 assert.throws(()=>caddyConfig('localhost',8443,'bad"\npath'));
 assert.throws(()=>caddyConfig('0.0.0.0',8443,'dist'));
});
