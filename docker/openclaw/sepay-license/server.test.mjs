import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaymentServer } from './server.mjs';

test('order -> authenticated SePay webhook -> signed activation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepay-license-'));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = path.join(dir, 'private.pem');
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const server = createPaymentServer({ dataDir: dir, privateKeyPath: keyPath, sepaySecret: 'test-secret', adminToken: 'admin-secret', bankAccount: '903788' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const created = await fetch(`${base}/v1/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planId: 'lifetime', deviceId: 'AECC92B461420272' }) });
  assert.equal(created.status, 201);
  const { order } = await created.json();
  assert.equal(order.accountNo, '903788');
  assert.equal(order.amount, 5_000_000);
  const qrUrl = new URL(order.qrUrl);
  assert.equal(qrUrl.hostname, 'vietqr.app');
  assert.equal(qrUrl.searchParams.get('acc'), '903788');
  assert.equal(qrUrl.searchParams.get('amount'), '5000000');
  assert.equal(qrUrl.searchParams.get('des'), order.memo);

  const payload = Buffer.from(JSON.stringify({ id: 12345, gateway: 'ACB', accountNumber: '903788', code: order.orderId, content: order.memo, transferType: 'in', transferAmount: 5_000_000 }));
  const unauthorized = await fetch(`${base}/webhooks/sepay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
  assert.equal(unauthorized.status, 401);

  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${crypto.createHmac('sha256', 'test-secret').update(`${timestamp}.`).update(payload).digest('hex')}`;
  const paid = await fetch(`${base}/webhooks/sepay`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sepay-timestamp': timestamp, 'x-sepay-signature': signature }, body: payload });
  assert.equal(paid.status, 200);
  assert.deepEqual(await paid.json(), { success: true });

  const status = await fetch(`${base}/v1/orders/${order.orderId}`).then((response) => response.json());
  assert.equal(status.paid, true);

  const activation = await fetch(`${base}/v1/activations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: order.orderId, deviceId: 'AECC92B461420272' }) });
  assert.equal(activation.status, 200);
  const proof = await activation.json();
  const [encoded, encodedSignature] = proof.entitlement.split('.');
  assert.equal(crypto.verify('sha256', Buffer.from(encoded), publicKey, Buffer.from(encodedSignature, 'base64url')), true);
  assert.equal(JSON.parse(Buffer.from(encoded, 'base64url')).plan, 'lifetime');
});

test('admin can issue a device-bound offline key', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepay-license-admin-'));
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = path.join(dir, 'private.pem');
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const server = createPaymentServer({ dataDir: dir, privateKeyPath: keyPath, sepaySecret: 'test-secret', adminToken: 'admin-secret' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${base}/v1/admin/keys`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret' }, body: JSON.stringify({ deviceId: 'AECC92B461420272', plan: 'lifetime', expiry: '2099-12-31' }) });
  assert.equal(response.status, 201);
  assert.match((await response.json()).key, /^ZALOMKT-LIFETIME-20991231-/);
});
