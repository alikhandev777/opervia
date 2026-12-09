'use strict';
const https=require('node:https');
const {readFileSync}=require('node:fs');
const {normalizeOrigin}=require('../src/origin.cjs');
const {privateIPv4}=require('./local-host-config.cjs');
function localOrigin(value){const origin=normalizeOrigin(value);const hostname=new URL(origin).hostname;if(hostname!=='localhost'&&!privateIPv4(hostname))throw Error('Use localhost or a private IPv4 pilot origin');return origin;}
function requestText(url,ca,request=https.get){
 return new Promise((resolve,reject)=>{
  const req=request(url,{ca,rejectUnauthorized:true,headers:{accept:'*/*'}},res=>{
   const chunks=[];let size=0;
   res.on('data',chunk=>{size+=chunk.length;if(size>1024*1024){req.destroy(Error('Response too large'));return;}chunks.push(chunk);});
   res.on('error',reject);
   res.on('end',()=>resolve({status:res.statusCode,contentType:res.headers['content-type']||'',text:Buffer.concat(chunks).toString('utf8')}));
  });
  req.setTimeout(8000,()=>req.destroy(Error('Connection timeout')));req.on('error',reject);
 });
}
async function checkLocal(value,ca,read=requestText){
 const origin=localOrigin(value);
 const health=await read(origin+'/health/ready',ca);
 if(health.status!==200||!health.contentType.includes('application/json')||JSON.parse(health.text).status!=='ok')throw Error('HTTPS backend readiness failed');
 const frontend=await read(origin+'/',ca);
 if(frontend.status!==200||!frontend.contentType.includes('text/html')||!/<(?:html|!doctype html)\b/i.test(frontend.text))throw Error('HTTPS frontend response failed');
 return origin;
}
if(require.main===module){
 const [origin,cert]=process.argv.slice(2);
 if(!origin||!cert){console.error('Usage: node desktop/scripts/check-local-https.cjs https://localhost:8443 verified-root.crt');process.exitCode=1;}
 else Promise.resolve().then(()=>checkLocal(origin,readFileSync(cert))).then(result=>console.log(`PASS: HTTPS readiness and frontend at ${result}; certificate verified against provided CA. ERP identity and login still need manual validation.`)).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={checkLocal,localOrigin};
