'use strict';
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
async function waitReady({fetcher=fetch,attempts=60,interval=500,signal}={}) {
 for(let i=0;i<attempts;i++) {
  if(signal?.aborted) throw Error('Pilot startup cancelled');
  try { const response=await fetcher('http://127.0.0.1:3000/health/ready',{redirect:'error',signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(1000)]) : AbortSignal.timeout(1000)}); if(response.ok && (await response.json()).status==='ok') return; } catch {}
  if(i+1<attempts) await delay(interval,undefined,{signal});
 }
 throw Error('API readiness did not succeed; inspect backend startup and PostgreSQL configuration');
}
function supervise({spawnProcess=spawn,onFailure=()=>{}}={}) {
 const children=new Set(); const controller=new AbortController(); let stopped=false;
 function stop(){ if(stopped)return; stopped=true; controller.abort(); for(const child of children) { try{child.kill();}catch{} } }
 function start(command,args,options){
  if(stopped)throw Error('Pilot supervisor stopped');
  const child=spawnProcess(command,args,{...options,stdio:'inherit',shell:false}); children.add(child);
  let reported=false;
  const fail=()=>{if(reported)return;reported=true;children.delete(child);if(!stopped){stop();onFailure();}};
  child.once('error',fail); child.once('exit',fail); return child;
 }
 return {start,stop,signal:controller.signal};
}
module.exports={waitReady,supervise};
