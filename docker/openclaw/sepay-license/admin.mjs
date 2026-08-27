import fs from 'node:fs';

const [, , command, deviceId, plan = 'lifetime', expiry = plan === 'lifetime' ? '2099-12-31' : ''] = process.argv;
if (command !== 'key' || !deviceId) {
  console.error('Usage: node /app/admin.mjs key <DEVICE_ID> [personal|team|lifetime] [YYYY-MM-DD]');
  process.exit(2);
}

const tokenPath = process.env.LICENSE_ADMIN_TOKEN_PATH || '/run/secrets/license-admin-token';
const token = fs.readFileSync(tokenPath, 'utf8').trim();
const response = await fetch(`http://127.0.0.1:${process.env.PORT || 8787}/v1/admin/keys`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ deviceId, plan, expiry }),
});
const result = await response.json();
if (!response.ok) {
  console.error(result.error?.message || `HTTP ${response.status}`);
  process.exit(1);
}
console.log(result.key);
