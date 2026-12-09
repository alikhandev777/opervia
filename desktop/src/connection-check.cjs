'use strict';
const { normalizeOrigin }=require('./origin.cjs');
class ConnectionError extends Error { constructor(code){super(code);this.code=code;} }
async function checkReady(origin,fetcher){
 const target=normalizeOrigin(origin); let response;
 try { response=await fetcher(`${target}/health/ready`,{redirect:'error',signal:AbortSignal.timeout(8000),credentials:'omit'}); }
 catch(error){
  const detail=[error?.code,error?.message,error?.cause?.code,error?.cause?.message].join(' ');
  if(/CERT|SSL|TLS|SELF_SIGNED/i.test(detail))throw new ConnectionError('TLS');
  if(/TIMEOUT|TIMED_OUT|ABORT/i.test(detail))throw new ConnectionError('TIMEOUT');
  throw new ConnectionError('NETWORK');
 }
 if(response.redirected||(response.url&&new URL(response.url).origin!==target))throw new ConnectionError('REDIRECT');
 if(!response.ok)throw new ConnectionError(response.status===502?'PROXY':response.status===503?'NOT_READY':'HTTP');
 if(!response.headers.get('content-type')?.includes('application/json'))throw new ConnectionError('NOT_ERP');
 try{if((await response.json()).status!=='ok')throw Error();}catch{throw new ConnectionError('NOT_ERP');}
}
function connectionMessage(error){
 const messages={TLS:'Certificate verification failed. Trust only the verified server certificate authority; do not bypass TLS.',TIMEOUT:'Server readiness timed out. Check Wi-Fi, firewall and API availability.',NETWORK:'Server unreachable. Check server address, network and HTTPS listener.',REDIRECT:'Unexpected redirect or server identity. Enter the exact approved HTTPS address.',PROXY:'HTTPS proxy is reachable but cannot reach its backend (502).',NOT_READY:'ERP backend is not ready (503). Check PostgreSQL and storage.',HTTP:'Server returned an unexpected HTTP status.',NOT_ERP:'Server did not return the Opervia readiness response.'};
 return error instanceof ConnectionError ? messages[error.code] : 'Connection failed. Use an approved HTTPS origin and check server readiness.';
}
module.exports={checkReady,connectionMessage};
