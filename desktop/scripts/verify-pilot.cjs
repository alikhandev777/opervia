'use strict';
const {existsSync}=require('node:fs');const {resolve,join}=require('node:path');const {spawnSync}=require('node:child_process');const {localDb}=require('./local-host-config.cjs');
const root=resolve(__dirname,'../..');
function run(command,args,cwd=root){
 const result=spawnSync(command,args,{cwd,stdio:'inherit',env:process.env,shell:false});
 if(result.error||result.status!==0)throw Error('Verification command failed; resolve the first error before continuing');
}
function pnpm(args){
 if(process.platform==='win32')run(process.env.ComSpec||'cmd.exe',['/d','/s','/c','pnpm '+args.join(' ')]);
 else run('pnpm',args);
}
function main(){
 if(process.argv[2]!=='--isolated-test-db')throw Error('Confirm use of a disposable local PostgreSQL test server with --isolated-test-db');
 if(existsSync(join(root,'.env')))process.loadEnvFile(join(root,'.env'));
 if(process.env.NODE_ENV==='production')throw Error('Do not run pilot verification against production');
 localDb(process.env.TEST_DATABASE_ADMIN_URL,{admin:true});
 // Explicit env takes precedence over Vitest defaults. No seed/migration on the configured application database.
 if(Number(process.versions.node.split('.')[0])!==26)throw Error('Use the repository-pinned Node 26 runtime');
 pnpm(['contracts:generate']);pnpm(['contracts:check']);pnpm(['build']);pnpm(['typecheck']);pnpm(['lint']);pnpm(['test']);pnpm(['test:architecture']);
 run(process.execPath,['--test','--test-concurrency=1','test/*.test.cjs'],join(root,'desktop'));
 pnpm(['test:integration']);
 console.log('Automated pilot gate passed. Still requires real Electron/LAN tests and release approval. NOT a full ERP deployment gate.');
}
try{main();}catch(e){console.error(e.message);process.exitCode=1;}
