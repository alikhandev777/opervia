'use strict';
const { generateKeyPairSync } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
if (process.argv.length !== 3) { console.error('Usage: node desktop/scripts/generate-server-key.cjs <absolute-private-pem-path>'); process.exit(1); }
const file = resolve(process.argv[2]);
const { privateKey } = generateKeyPairSync('ed25519');
writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
console.log('Created new Ed25519 issuer key. Restrict its OS ACL to the API service account, back it up securely, and never commit it.');
