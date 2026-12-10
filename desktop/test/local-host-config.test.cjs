'use strict';
const {test}=require('node:test'); const assert=require('node:assert/strict');
const {endpoint,localDb,apiEnvironment}=require('../scripts/local-host-config.cjs');
const nic={wifi:[{address:'192.168.1.25',internal:false}]};
test('local host is explicit and LAN listener must be an assigned private address',()=>{
 assert.equal(endpoint('localhost').bind,'127.0.0.1');
 assert.equal(endpoint('192.168.1.25',8443,nic).origin,'https://192.168.1.25:8443');
 for(const host of ['0.0.0.0','8.8.8.8','192.168.1.26','localhost\n','127.0.0.1']) assert.throws(()=>endpoint(host,8443,nic));
 assert.throws(()=>endpoint('localhost',3000));
});
test('database and API configuration reject remote targets and default LAN secret',()=>{
 const env={DATABASE_URL:'postgresql://test:secret@127.0.0.1:5432/pilot',CSRF_SECRET:'x'.repeat(32)};
 const target=endpoint('192.168.1.25',8443,nic);
 const result=apiEnvironment(env,target,'issuer.pem','media');
 assert.equal(result.API_HOST,'127.0.0.1'); assert.equal(result.COOKIE_SECURE,'true'); assert.equal(result.TRUSTED_ORIGINS,target.origin);
 assert.throws(()=>localDb('postgresql://test:secret@remote.example/pilot'));
 assert.throws(()=>localDb('postgresql://test:secret@localhost/pilot?host=remote.example'));
 assert.throws(()=>localDb('postgresql://test:secret@localhost/postgres'));
 assert.equal(localDb('postgresql://test:secret@localhost/postgres',{admin:true}).pathname,'/postgres');
 assert.throws(()=>apiEnvironment({...env,NODE_ENV:'production'},target,'key','media'));
 assert.throws(()=>apiEnvironment({...env,CSRF_SECRET:'dev-only-'+ 'x'.repeat(32)},target,'key','media'));
 assert.throws(()=>apiEnvironment({...env,DATABASE_MIGRATION_URL:'postgresql://test:secret@localhost/other'},target,'key','media'));
});
