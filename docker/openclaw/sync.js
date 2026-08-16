const fs = require('fs');
const INTERVAL = 30000;
const MAX_ATTEMPTS = 20; // ~10 phút; tạo combo lần đầu rồi dừng, không lặp vĩnh viễn
const DEFAULT_PASSWORD = '123456'; // mật khẩu mặc định 9router
const DB_PATH = process.env.NINEROUTER_DB_PATH || '/root/.9router/db/data.sqlite';
const PORT = process.env.PORT || 20128;
const COMBO_NAME = 'smart-route';
const API_BASE = `http://localhost:${PORT}`;

// Đăng nhập bằng mật khẩu mặc định → lấy cookie auth_token để gọi API quản trị.
async function login() {
  try {
    const r = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: DEFAULT_PASSWORD })
    });
    if (!r.ok) return '';
    const sc = r.headers.get('set-cookie') || '';
    const m = sc.match(/auth_token=[^;]+/);
    return m ? m[0] : '';
  } catch (e) { return ''; }
}

async function trySync() {
  if (!fs.existsSync(DB_PATH)) return false;
  const cookie = await login(); // mk mặc định 123456; nếu user đã đổi thì login fail
  const authHeaders = cookie ? { Cookie: cookie } : {};

  // Combo đã tồn tại? → coi như xong (chỉ tạo lần đầu).
  try {
    const r = await fetch(`${API_BASE}/api/combos`, { headers: authHeaders });
    if (r.status === 401) return false;
    const d = await r.json();
    if ((d.combos || []).some(c => c.name === COMBO_NAME)) return true;
  } catch (e) { return false; }

  // Provider đang active.
  let activeProviders = [];
  try {
    const r = await fetch(`${API_BASE}/api/providers`, { headers: authHeaders });
    const d = await r.json();
    const conns = d.connections || d.providerConnections || [];
    activeProviders = [...new Set(
      conns.filter(c => c && c.provider && c.isActive !== false && !c.disabled).map(c => c.provider)
    )];
  } catch (e) { return false; }
  if (!activeProviders.length) return false;

  // Model của provider active (bỏ embedding/image/tts/…).
  let models = [];
  try {
    const r = await fetch(`${API_BASE}/api/models`, { headers: authHeaders });
    const d = await r.json();
    if (Array.isArray(d.models)) {
      models = [...new Set(d.models
        .filter(m => activeProviders.includes(m.provider))
        .filter(m => !/(embedding|image|tts|stt|audio|vision)/i.test(m.model))
        .map(m => m.fullModel))];
    }
  } catch (e) { return false; }
  if (!models.length) return false;

  // Tạo combo smart-route (lần đầu).
  try {
    await fetch(`${API_BASE}/api/combos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ name: COMBO_NAME, models })
    });
    console.log('[sync-combo] Created smart-route with ' + models.length + ' models');
    return true;
  } catch (e) { return false; }
}

let attempts = 0;
let timer = null;
async function tick() {
  attempts++;
  let done = false;
  try { done = await trySync(); } catch (e) {}
  if (done || attempts >= MAX_ATTEMPTS) {
    if (timer) clearInterval(timer);
    console.log('[sync-combo] finished (attempts=' + attempts + ', done=' + done + ')');
  }
}
timer = setInterval(tick, INTERVAL);
setTimeout(tick, 10000);