import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PLANS = Object.freeze({
  'personal-monthly': { plan: 'personal', name: 'Personal - Monthly', amount: 99_000, months: 1 },
  'personal-yearly': { plan: 'personal', name: 'Personal - Yearly', amount: 990_000, months: 12 },
  'team-monthly': { plan: 'team', name: 'Team - Monthly', amount: 299_000, months: 1 },
  'team-yearly': { plan: 'team', name: 'Team - Yearly', amount: 2_990_000, months: 12 },
  lifetime: { plan: 'lifetime', name: 'Lifetime Plan', amount: 5_000_000, months: -1 },
});

const DEVICE_ID = /^[0-9A-F]{16}$/;

function readSecret(value, filePath) {
  if (value) return String(value).trim();
  try { return fs.readFileSync(filePath, 'utf8').trim(); } catch { return ''; }
}

export function configFromEnv(env = process.env) {
  return {
    port: Number(env.PORT || 8787),
    dataDir: env.DATA_DIR || '/data',
    privateKeyPath: env.LICENSE_PRIVATE_KEY_PATH || '/run/secrets/license-private-key.pem',
    adminToken: readSecret(env.LICENSE_ADMIN_TOKEN, env.LICENSE_ADMIN_TOKEN_PATH || '/run/secrets/license-admin-token'),
    sepaySecret: String(env.SEPAY_IPN_SECRET || '').trim(),
    bankName: String(env.BANK_NAME || 'ACB').trim(),
    bankAccount: String(env.BANK_ACCOUNT_NUMBER || '903788').trim(),
    accountName: String(env.BANK_ACCOUNT_NAME || 'PHAN ANH TUAN').trim(),
    publicBaseUrl: String(env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  };
}

function paymentQrUrl(config, amount, memo) {
  const params = new URLSearchParams({
    acc: config.bankAccount,
    bank: config.bankName,
    amount: String(amount),
    des: memo,
    template: 'compact',
    showinfo: 'true',
    holder: config.accountName,
  });
  return `https://vietqr.app/img?${params}`;
}

function json(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

function apiError(res, status, code, message) {
  json(res, status, { error: { code, message } });
}

async function rawBody(req, limit = 1_048_576) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(buffer) {
  try { return buffer.length ? JSON.parse(buffer.toString('utf8')) : {}; }
  catch { throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 }); }
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

class Store {
  constructor(file) {
    this.file = file;
    this.state = { orders: {}, transactions: {} };
    this.queue = Promise.resolve();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { this.state = { ...this.state, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  }

  save() {
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  mutate(fn) {
    const work = this.queue.then(() => {
      const result = fn(this.state);
      this.save();
      return result;
    });
    this.queue = work.catch(() => {});
    return work;
  }
}

function expiryFor(plan, now = new Date()) {
  if (plan.months === -1) return '2099-12-31';
  const expiry = new Date(now);
  expiry.setUTCMonth(expiry.getUTCMonth() + plan.months);
  return expiry.toISOString().slice(0, 10);
}

function entitlementFor(order, privateKey, nowSeconds = Math.floor(Date.now() / 1000)) {
  const payload = {
    iss: 'zalo-mod-server',
    aud: 'openclaw-zalo-mod',
    sub: order.id,
    orderId: order.id,
    deviceId: order.deviceId,
    plan: order.plan,
    licenseExpiry: order.licenseExpiry,
    iat: nowSeconds,
    exp: nowSeconds + 7 * 24 * 60 * 60,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.sign('sha256', Buffer.from(encoded), privateKey).toString('base64url');
  return { entitlement: `${encoded}.${signature}`, payload };
}

function offlineKey(deviceId, planName, expiry, privateKey) {
  const plan = String(planName).toLowerCase();
  const data = `${deviceId}:${plan}:${expiry}`;
  const signature = crypto.sign('sha256', Buffer.from(data), privateKey).toString('base64');
  return `ZALOMKT-${plan.toUpperCase()}-${expiry.replaceAll('-', '')}-${signature}`;
}

function verifyOfflineKey(key, deviceId, publicKey) {
  const parts = String(key || '').split('-');
  if (parts.length < 4 || parts[0] !== 'ZALOMKT') return null;
  const plan = String(parts[1] || '').toLowerCase();
  const compact = String(parts[2] || '');
  if (!/^(personal|team|lifetime)$/.test(plan) || !/^\d{8}$/.test(compact)) return null;
  const expiry = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  const signature = parts.slice(3).join('-');
  const valid = crypto.verify('sha256', Buffer.from(`${deviceId}:${plan}:${expiry}`), publicKey, Buffer.from(signature, 'base64'));
  if (!valid || new Date(`${expiry}T23:59:59Z`) < new Date()) return null;
  return { plan, expiry };
}

function orderResponse(order) {
  return {
    orderId: order.id,
    planId: order.planId,
    planName: order.planName,
    amount: order.amount,
    memo: order.memo,
    qrUrl: order.qrUrl,
    bankName: order.bankName,
    accountNo: order.accountNo,
    accountName: order.accountName,
    status: order.status,
    paid: order.status === 'paid',
    createdAt: order.createdAt,
    paidAt: order.paidAt || null,
  };
}

function authenticateSepay(req, raw, secret) {
  if (!secret) return false;
  const timestamp = String(req.headers['x-sepay-timestamp'] || '');
  const signature = String(req.headers['x-sepay-signature'] || '');
  if (timestamp && signature) {
    const seconds = Number(timestamp);
    if (!Number.isFinite(seconds) || Math.abs(Math.floor(Date.now() / 1000) - seconds) > 300) return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`;
    return safeEqual(signature, expected);
  }
  const authorization = String(req.headers.authorization || '');
  const apiKey = authorization.startsWith('Apikey ') ? authorization.slice(7) : '';
  return safeEqual(apiKey, secret) || safeEqual(req.headers['x-secret-key'], secret);
}

function transactionDetails(payload) {
  if (payload.notification_type === 'ORDER_PAID' && payload.order) {
    return {
      id: String(payload.transaction?.transaction_id || payload.order.id || ''),
      orderId: String(payload.order.order_invoice_number || ''),
      amount: Number(payload.order.order_amount || payload.transaction?.transaction_amount || 0),
      account: '',
      incoming: payload.order.order_status === 'CAPTURED',
      content: String(payload.order.order_description || ''),
    };
  }
  return {
    id: String(payload.id || payload.referenceCode || ''),
    orderId: String(payload.code || ''),
    amount: Number(payload.transferAmount || 0),
    account: String(payload.accountNumber || ''),
    incoming: payload.transferType === 'in',
    content: String(payload.content || ''),
  };
}

function matchOrder(orders, tx, config) {
  if (!tx.incoming) return null;
  if (tx.account && tx.account !== config.bankAccount) return null;
  const direct = orders[tx.orderId];
  if (direct && direct.status === 'pending' && direct.amount === tx.amount) return direct;
  return Object.values(orders).find((order) => order.status === 'pending' && order.amount === tx.amount && (
    tx.content.toUpperCase().includes(order.id.toUpperCase()) || tx.content.toUpperCase().includes(order.memo.toUpperCase())
  )) || null;
}

export function createPaymentServer(overrides = {}) {
  const config = { ...configFromEnv(), ...overrides };
  const privateKey = fs.readFileSync(config.privateKeyPath, 'utf8');
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  const store = new Store(path.join(config.dataDir, 'store.json'));

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') {
        return json(res, 200, { ok: true, service: 'sepay-license', sepayConfigured: Boolean(config.sepaySecret), publicBaseUrlConfigured: /^https:\/\//.test(config.publicBaseUrl) });
      }

      if (req.method === 'POST' && url.pathname === '/v1/orders') {
        const body = parseJson(await rawBody(req));
        const deviceId = String(body.deviceId || '').trim().toUpperCase();
        const planId = String(body.planId || '').trim().toLowerCase();
        const plan = PLANS[planId];
        if (!DEVICE_ID.test(deviceId)) return apiError(res, 422, 'invalid_device_id', 'Device ID must be 16 hexadecimal characters');
        if (!plan) return apiError(res, 422, 'invalid_plan', 'Unknown plan');
        const id = `ZLM-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const now = new Date().toISOString();
        const order = {
          id, deviceId, planId, plan: plan.plan, planName: plan.name, amount: plan.amount,
          memo: `ZALOMOD ${deviceId} ${plan.plan.toUpperCase()}`,
          bankName: config.bankName, accountNo: config.bankAccount, accountName: config.accountName,
          qrUrl: paymentQrUrl(config, plan.amount, `ZALOMOD ${deviceId} ${plan.plan.toUpperCase()}`),
          status: 'pending', createdAt: now, licenseExpiry: expiryFor(plan),
        };
        await store.mutate((state) => { state.orders[id] = order; });
        return json(res, 201, { order: orderResponse(order) }, { location: `/v1/orders/${id}` });
      }

      const orderMatch = url.pathname.match(/^\/v1\/orders\/([^/]+)$/);
      if (req.method === 'GET' && orderMatch) {
        const order = store.state.orders[decodeURIComponent(orderMatch[1])];
        if (!order) return apiError(res, 404, 'order_not_found', 'Order not found');
        return json(res, 200, orderResponse(order));
      }

      const cancelMatch = url.pathname.match(/^\/v1\/orders\/([^/]+)\/cancel$/);
      if (req.method === 'POST' && cancelMatch) {
        const id = decodeURIComponent(cancelMatch[1]);
        const order = store.state.orders[id];
        if (!order) return apiError(res, 404, 'order_not_found', 'Order not found');
        if (order.status === 'pending') await store.mutate((state) => { state.orders[id].status = 'cancelled'; });
        return json(res, 200, { ok: true, orderId: id });
      }

      if (req.method === 'POST' && url.pathname === '/webhooks/sepay') {
        const raw = await rawBody(req);
        if (!authenticateSepay(req, raw, config.sepaySecret)) return apiError(res, 401, 'unauthorized', 'Invalid SePay signature');
        const payload = parseJson(raw);
        const tx = transactionDetails(payload);
        if (!tx.id) return apiError(res, 422, 'invalid_transaction', 'Missing transaction identifier');
        if (store.state.transactions[tx.id]) return json(res, 200, { success: true });
        const order = matchOrder(store.state.orders, tx, config);
        await store.mutate((state) => {
          state.transactions[tx.id] = { receivedAt: new Date().toISOString(), matchedOrderId: order?.id || null };
          if (order) {
            state.orders[order.id].status = 'paid';
            state.orders[order.id].paidAt = new Date().toISOString();
            state.orders[order.id].transactionId = tx.id;
          }
        });
        return json(res, 200, { success: true });
      }

      if (req.method === 'POST' && url.pathname === '/v1/activations') {
        const body = parseJson(await rawBody(req));
        const deviceId = String(body.deviceId || '').trim().toUpperCase();
        if (!DEVICE_ID.test(deviceId)) return apiError(res, 422, 'invalid_device_id', 'Invalid Device ID');
        let order = body.orderId ? store.state.orders[String(body.orderId)] : null;
        if (!order && body.licenseKey) {
          const verified = verifyOfflineKey(body.licenseKey, deviceId, publicKey);
          if (verified) order = { id: `MANUAL-${deviceId}`, deviceId, plan: verified.plan, licenseExpiry: verified.expiry, status: 'paid' };
        }
        if (!order || order.status !== 'paid' || order.deviceId !== deviceId) return apiError(res, 403, 'activation_denied', 'Paid order or valid license key required');
        const signed = entitlementFor(order, privateKey);
        return json(res, 200, { ...signed, license: { plan: order.plan, expiry: order.licenseExpiry, key: body.licenseKey || '' } });
      }

      if (req.method === 'POST' && url.pathname === '/v1/entitlements/refresh') {
        const body = parseJson(await rawBody(req));
        const order = store.state.orders[String(body.orderId || '')];
        const deviceId = String(body.deviceId || '').trim().toUpperCase();
        if (!order || order.status !== 'paid' || order.deviceId !== deviceId) return apiError(res, 403, 'refresh_denied', 'Active paid order required');
        const signed = entitlementFor(order, privateKey);
        return json(res, 200, { ...signed, license: { plan: order.plan, expiry: order.licenseExpiry } });
      }

      if (req.method === 'POST' && url.pathname === '/v1/trials') {
        return apiError(res, 403, 'trials_disabled', 'Automatic trials are disabled');
      }

      if (req.method === 'POST' && url.pathname === '/v1/admin/keys') {
        const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (!safeEqual(token, config.adminToken)) return apiError(res, 401, 'unauthorized', 'Invalid admin token');
        const body = parseJson(await rawBody(req));
        const deviceId = String(body.deviceId || '').trim().toUpperCase();
        const plan = String(body.plan || 'lifetime').toLowerCase();
        const expiry = String(body.expiry || (plan === 'lifetime' ? '2099-12-31' : '')).trim();
        if (!DEVICE_ID.test(deviceId) || !/^(personal|team|lifetime)$/.test(plan) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) {
          return apiError(res, 422, 'invalid_key_request', 'Valid deviceId, plan and expiry are required');
        }
        return json(res, 201, { key: offlineKey(deviceId, plan, expiry, privateKey), deviceId, plan, expiry });
      }

      return apiError(res, 404, 'not_found', 'Route not found');
    } catch (error) {
      const status = Number(error.statusCode || 500);
      if (status >= 500) console.error('[sepay-license]', error.message);
      return apiError(res, status, status >= 500 ? 'internal_error' : 'bad_request', status >= 500 ? 'Internal server error' : error.message);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = configFromEnv();
  const server = createPaymentServer(config);
  server.listen(config.port, '0.0.0.0', () => console.log(`[sepay-license] listening on 0.0.0.0:${config.port}`));
}
