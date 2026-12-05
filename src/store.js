'use strict';
// Storage: Postgres when DATABASE_URL is set, otherwise an in-memory store
// (handy for trying the app locally; data is lost on restart).

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  pass_hash TEXT NOT NULL,
  tg_chat_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS buys (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS buys_user_idx ON buys(user_id);
CREATE TABLE IF NOT EXISTS prices (
  sym TEXT PRIMARY KEY,
  price DOUBLE PRECISION NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS price_log (
  id BIGSERIAL PRIMARY KEY,
  sym TEXT NOT NULL,
  price DOUBLE PRECISION NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS price_log_sym_idx ON price_log(sym, at DESC);
CREATE TABLE IF NOT EXISTS call_alerts (
  call_id TEXT PRIMARY KEY,
  status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value JSONB
);
`;

function pgStore(url) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
  const q = (text, params) => pool.query(text, params);
  return {
    kind: 'postgres',
    async init() { await q(SCHEMA); },
    async userByEmail(email) { return (await q('SELECT * FROM users WHERE email=$1', [email])).rows[0] || null; },
    async user(id) { return (await q('SELECT * FROM users WHERE id=$1', [id])).rows[0] || null; },
    async userCount() { return Number((await q('SELECT count(*)::int AS n FROM users')).rows[0].n); },
    async firstUserId() { const r = (await q('SELECT min(id) AS id FROM users')).rows[0]; return r && r.id != null ? Number(r.id) : null; },
    async createUser(u) {
      return (await q('INSERT INTO users(email,name,pass_hash) VALUES($1,$2,$3) RETURNING *', [u.email, u.name, u.pass_hash])).rows[0];
    },
    async setTelegram(id, chat) { await q('UPDATE users SET tg_chat_id=$2 WHERE id=$1', [id, chat]); },
    async telegramUsers() { return (await q('SELECT id,name,tg_chat_id FROM users WHERE tg_chat_id IS NOT NULL AND tg_chat_id<>\'\'')).rows; },
    async calls() { return (await q('SELECT data, created_by FROM calls ORDER BY (data->>\'date\') DESC, id')).rows.map((r) => ({ ...r.data, createdBy: r.created_by })); },
    async getCall(id) { const r = (await q('SELECT data, created_by FROM calls WHERE id=$1', [id])).rows[0]; return r ? { ...r.data, createdBy: r.created_by } : null; },
    async clearAlerts(id) { await q('DELETE FROM call_alerts WHERE call_id=$1 OR call_id=$2', [id, 'zone:' + id]); },
    async callOwner(id) { const r = (await q('SELECT created_by FROM calls WHERE id=$1', [id])).rows[0]; return r ? { exists: true, createdBy: r.created_by } : { exists: false, createdBy: null }; },
    async upsertCall(id, data, userId) {
      await q(`INSERT INTO calls(id,data,created_by) VALUES($1,$2,$3)
               ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`, [id, data, userId || null]);
    },
    async deleteCall(id) { await q('DELETE FROM calls WHERE id=$1', [id]); await q('DELETE FROM call_alerts WHERE call_id=$1', [id]); },
    async buys(userId) { return (await q('SELECT data FROM buys WHERE user_id=$1 ORDER BY (data->>\'date\') DESC, id', [userId])).rows.map((r) => r.data); },
    async allBuys() { return (await q('SELECT user_id, data FROM buys')).rows.map((r) => ({ userId: r.user_id, ...r.data })); },
    async upsertBuy(id, userId, data) {
      const r = await q(`INSERT INTO buys(id,user_id,data) VALUES($1,$2,$3)
               ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now() WHERE buys.user_id=EXCLUDED.user_id`, [id, userId, data]);
      return r.rowCount > 0;
    },
    async deleteBuy(id, userId) { await q('DELETE FROM buys WHERE id=$1 AND user_id=$2', [id, userId]); },
    async prices() {
      const o = {};
      (await q('SELECT sym, price, at FROM prices')).rows.forEach((r) => { o[r.sym] = { p: r.price, at: r.at.toISOString() }; });
      return o;
    },
    async setPrice(sym, price) {
      await q(`INSERT INTO prices(sym,price,at) VALUES($1,$2,now())
               ON CONFLICT (sym) DO UPDATE SET price=EXCLUDED.price, at=now()`, [sym, price]);
      await q('INSERT INTO price_log(sym,price) VALUES($1,$2)', [sym, price]);
    },
    async logs(perSym = 6) {
      const rows = (await q(`SELECT sym, price, at FROM (
          SELECT sym, price, at, row_number() OVER (PARTITION BY sym ORDER BY at DESC) rn FROM price_log
        ) t WHERE rn <= $1 ORDER BY at`, [perSym])).rows;
      const o = {};
      rows.forEach((r) => { (o[r.sym] = o[r.sym] || []).push({ t: r.at.getTime(), p: r.price }); });
      return o;
    },
    async pruneLogs(days = 30) { await q('DELETE FROM price_log WHERE at < now() - ($1 || \' days\')::interval', [String(days)]); },
    async alertStatuses() {
      const o = {}; (await q('SELECT call_id, status FROM call_alerts')).rows.forEach((r) => { o[r.call_id] = r.status; }); return o;
    },
    async setAlertStatus(id, st) {
      await q('INSERT INTO call_alerts(call_id,status) VALUES($1,$2) ON CONFLICT (call_id) DO UPDATE SET status=EXCLUDED.status', [id, st]);
    },
    async getMeta(k) { const r = (await q('SELECT value FROM meta WHERE key=$1', [k])).rows[0]; return r ? r.value : null; },
    async setMeta(k, v) { await q('INSERT INTO meta(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [k, JSON.stringify(v)]); },
    async close() { await pool.end(); },
  };
}

function memoryStore() {
  const users = []; const calls = new Map(); const buys = new Map();
  const prices = {}; const log = []; const alerts = {}; const meta = {};
  const clone = (x) => JSON.parse(JSON.stringify(x));
  return {
    kind: 'memory',
    async init() {},
    async userByEmail(email) { return users.find((u) => u.email === email) || null; },
    async user(id) { return users.find((u) => u.id === id) || null; },
    async userCount() { return users.length; },
    async firstUserId() { return users.length ? users[0].id : null; },
    async createUser(u) { const r = { id: users.length + 1, tg_chat_id: null, ...u }; users.push(r); return r; },
    async setTelegram(id, chat) { const u = users.find((x) => x.id === id); if (u) u.tg_chat_id = chat; },
    async telegramUsers() { return users.filter((u) => u.tg_chat_id).map((u) => ({ id: u.id, name: u.name, tg_chat_id: u.tg_chat_id })); },
    async calls() { return [...calls.values()].map((c) => ({ ...clone(c.data), createdBy: c.createdBy })).sort((a, b) => (b.date || '').localeCompare(a.date || '')); },
    async getCall(id) { const c = calls.get(id); return c ? { ...clone(c.data), createdBy: c.createdBy } : null; },
    async clearAlerts(id) { delete alerts[id]; delete alerts['zone:' + id]; },
    async callOwner(id) { const c = calls.get(id); return c ? { exists: true, createdBy: c.createdBy } : { exists: false, createdBy: null }; },
    async upsertCall(id, data, userId) { const ex = calls.get(id); calls.set(id, { data: clone(data), createdBy: ex ? ex.createdBy : (userId || null) }); },
    async deleteCall(id) { calls.delete(id); delete alerts[id]; },
    async buys(userId) { return [...buys.values()].filter((b) => b.userId === userId).map(({ userId: _u, ...d }) => clone(d)); },
    async allBuys() { return [...buys.values()].map(clone); },
    async upsertBuy(id, userId, data) {
      const ex = buys.get(id); if (ex && ex.userId !== userId) return false;
      buys.set(id, { userId, ...clone(data) }); return true;
    },
    async deleteBuy(id, userId) { const ex = buys.get(id); if (ex && ex.userId === userId) buys.delete(id); },
    async prices() { return clone(prices); },
    async setPrice(sym, price) { const at = new Date().toISOString(); prices[sym] = { p: price, at }; log.push({ sym, p: price, t: Date.now() }); },
    async logs(perSym = 6) {
      const o = {}; log.forEach((r) => { (o[r.sym] = o[r.sym] || []).push({ t: r.t, p: r.p }); });
      Object.keys(o).forEach((k) => { o[k] = o[k].slice(-perSym); }); return o;
    },
    async pruneLogs() {},
    async alertStatuses() { return { ...alerts }; },
    async setAlertStatus(id, st) { alerts[id] = st; },
    async getMeta(k) { return k in meta ? clone(meta[k]) : null; },
    async setMeta(k, v) { meta[k] = clone(v); },
    async close() {},
  };
}

function createStore() {
  return process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : memoryStore();
}

module.exports = { createStore, SCHEMA };
