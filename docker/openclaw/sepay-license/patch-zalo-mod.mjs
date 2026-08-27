import fs from 'node:fs';

const [pluginFile, publicKeyFile] = process.argv.slice(2);
if (!pluginFile || !publicKeyFile || !fs.existsSync(pluginFile) || !fs.existsSync(publicKeyFile)) {
  console.error('[zalo-license-patch] plugin index or public key is missing');
  process.exit(1);
}

let source = fs.readFileSync(pluginFile, 'utf8');
const publicKey = fs.readFileSync(publicKeyFile, 'utf8').trim();
source = source.replace(
  /const LICENSE_SERVER_URL = [^;]+;/,
  "const LICENSE_SERVER_URL = process.env.ZALO_MOD_LICENSE_SERVER_URL || 'http://sepay-license:8787';",
);
source = source.replace(
  /const MKT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----`;/,
  `const MKT_PUBLIC_KEY = \`${publicKey}\`;`,
);
fs.writeFileSync(pluginFile, source);
console.log('[zalo-license-patch] Zalo Mod now uses the local SePay license service');
