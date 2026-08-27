import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || '.secrets');
const publicKeyPath = path.resolve(process.argv[3] || 'docker/openclaw/sepay-license/public-key.pem');
const privateKeyPath = path.join(root, 'license-private-key.pem');
const adminTokenPath = path.join(root, 'license-admin-token');

fs.mkdirSync(root, { recursive: true });
if (!fs.existsSync(privateKeyPath)) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  fs.writeFileSync(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }));
} else if (!fs.existsSync(publicKeyPath)) {
  const publicKey = crypto.createPublicKey(fs.readFileSync(privateKeyPath));
  fs.writeFileSync(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }));
}
if (!fs.existsSync(adminTokenPath)) fs.writeFileSync(adminTokenPath, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
console.log(`Private key ready: ${privateKeyPath}`);
console.log(`Public key ready: ${publicKeyPath}`);
console.log(`Admin token ready: ${adminTokenPath}`);
