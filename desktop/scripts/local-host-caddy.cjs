'use strict';
const { resolve } = require('node:path');
const { endpoint } = require('./local-host-config.cjs');
function caddyConfig(host, port, webRoot, interfaces) {
 const target=endpoint(host,port,interfaces);
 const path=resolve(webRoot).replaceAll('\\','/');
 if (/[\r\n"{}$]/.test(path)) throw Error('Unsupported static frontend directory');
 return `{
    admin off
    auto_https disable_redirects
}
${target.origin} {
    bind ${target.bind}
    tls internal
    @backend path /api /api/* /health /health/*
    handle @backend {
        reverse_proxy 127.0.0.1:3000
    }
    handle {
        root * "${path}"
        try_files {path} /index.html
        file_server
    }
}
`;
}
module.exports={caddyConfig};
