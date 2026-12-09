'use strict';
const {existsSync,mkdirSync,writeFileSync,readFileSync,statSync}=require('node:fs');
const {join,resolve}=require('node:path');
const {createPrivateKey}=require('node:crypto');
const {createServer}=require('node:net');
const {endpoint,apiEnvironment}=require('./local-host-config.cjs');
const {caddyConfig}=require('./local-host-caddy.cjs');
const {waitReady,supervise}=require('./local-host-supervisor.cjs');
const root=resolve(__dirname,'../..');
async function available(host,port){await new Promise((ok,fail)=>{const s=createServer();s.once('error',()=>fail(Error(`Port ${port} unavailable on ${host}; stop the previous pilot services first`)));s.listen(port,host,()=>s.close(ok));});}
async function main(){
 const [host,caddyPath,issuerPath,confirmation]=process.argv.slice(2);
 if(!host||!caddyPath||!issuerPath||confirmation!=='--isolated-test-db')throw Error('Usage: node desktop/scripts/local-host.cjs localhost-or-private-IP path-to-caddy.exe path-to-issuer.pem --isolated-test-db');
 const target=endpoint(host); const caddy=resolve(caddyPath),issuer=resolve(issuerPath);
 const apiRoot=join(root,'apps/api'), webRoot=join(root,'apps/web/dist');
 for(const f of [caddy,issuer,join(apiRoot,'dist/main.js'),join(webRoot,'index.html')]) if(!existsSync(f)||!statSync(f).isFile()) throw Error('Missing Caddy, issuer key, or compiled ERP. Build and configure the pilot first.');
 if(createPrivateKey(readFileSync(issuer)).asymmetricKeyType!=='ed25519')throw Error('Issuer must be Ed25519');
 if(existsSync(join(root,'.env')))process.loadEnvFile(join(root,'.env'));
 const data=join(root,'.local','desktop-host');mkdirSync(data,{recursive:true});
 const env=apiEnvironment(process.env,target,issuer,process.env.MEDIA_STORAGE_DIR||join(data,'media'));
 await available('127.0.0.1',3000); await available(target.bind,8443);
 const config=join(data,'Caddyfile');writeFileSync(config,caddyConfig(host,8443,webRoot),{mode:0o600});
 const s=supervise({onFailure:()=>{console.error('A pilot service stopped. All pilot services are stopping.');process.exitCode=1;}});
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>s.stop());
 try {
  s.start(process.execPath,[join(apiRoot,'dist/main.js')],{cwd:apiRoot,env});
  await waitReady({signal:s.signal});
  s.start(caddy,['run','--config',config,'--adapter','caddyfile'],{cwd:data});
  console.log(`Pilot HTTPS address: ${target.origin}. Verify TLS trust and /health/ready before connecting. No cloud replication or automatic authority transfer.`);
 } catch(e){s.stop();throw e;}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
