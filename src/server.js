'use strict';
// Trade tracker server: serves the page and a small JSON API. Node 18+, no framework.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createStore } = require('./store');
const { cleanCall, cleanBuy, marketOpen, ID_RE, SYM_RE, isN, cleanEx, priceKey, zonePct } = require('./logic');
const { hashPassword, checkPassword, sessionToken, verify, safeEqual } = require('./auth');
const { runCheck, applyPrices, openKeys, sendSummary, groupChat } = require('./check');
const { searchStocks } = require('./market');
const { sendTelegram, recentGroups } = require('./telegram');

const PORT = Number(process.env.PORT) || 3000;
const store = createStore();
const PAGE = path.join(__dirname, '..', 'public', 'index.html');

// ---------- helpers ----------
function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('Body too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(Object.assign(new Error('Invalid JSON'), { code: 400 })); }
    });
    req.on('error', reject);
  });
}
function cookies(req) {
  const o = {}; (req.headers.cookie || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return o;
}
function isHttps(req) { return req.headers['x-forwarded-proto'] === 'https'; }
function sessionCookie(req, token, maxAgeSec) {
  return 'tt_sess=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec + (isHttps(req) ? '; Secure' : '');
}
async function currentUser(req) {
  const p = verify(cookies(req).tt_sess);
  return p ? store.user(p.uid) : null;
}
// The app owner: OWNER_EMAIL if set, otherwise the first account created (you)
async function isOwner(u) {
  if (!u) return false;
  const want = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
  if (want) return u.email === want;
  return u.id === await store.firstUserId();
}
function publicUser(u, owner) { return { id: u.id, email: u.email, name: u.name, telegram: !!u.tg_chat_id, owner: !!owner }; }

// Simple in-memory rate limit for login/signup: 10 tries / 15 min per IP
const tries = new Map();
function limited(req) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(); const t = (tries.get(ip) || []).filter((x) => now - x < 9e5);
  t.push(now); tries.set(ip, t); return t.length > 10;
}

// ---------- routes ----------
async function api(req, res, url) {
  const p = url.pathname; const m = req.method;

  if (p === '/api/health') return send(res, 200, { ok: true, store: store.kind });

  // Scheduler hook (cron-job.org). Answers at once, then runs in the background.
  if (p === '/api/cron/check') {
    if (!process.env.CRON_SECRET || !safeEqual(url.searchParams.get('key'), process.env.CRON_SECRET)) return send(res, 403, { error: 'Bad key' });
    const force = url.searchParams.get('force') === '1';
    let needMissing = false;
    if (!force && !marketOpen()) {
      const [calls, buys, prices] = await Promise.all([store.calls(), store.allBuys(), store.prices()]);
      needMissing = openKeys(calls, buys).some((s) => !prices[s]);
      if (!needMissing) return send(res, 200, { skipped: 'Market closed' });
    }
    runCheck(store, force ? 'cron-forced' : 'cron').catch((e) => console.error('cron check failed', e));
    return send(res, 202, { started: true });
  }
  // Morning summary (cron-job.org, ~9:05 IST Mon–Fri): refresh prices, then post the buy-zone list
  if (p === '/api/cron/summary') {
    if (!process.env.CRON_SECRET || !safeEqual(url.searchParams.get('key'), process.env.CRON_SECRET)) return send(res, 403, { error: 'Bad key' });
    runCheck(store, 'summary').catch((e) => console.error('summary check failed', e))
      .then(() => sendSummary(store)).catch((e) => console.error('summary failed', e));
    return send(res, 202, { started: true });
  }

  if (p === '/api/signup' && m === 'POST') {
    if (limited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase(); const pw = String(b.password || ''); const name = String(b.name || '').trim().slice(0, 60);
    if (!process.env.INVITE_CODE) return send(res, 403, { error: 'Sign-up is closed. Set INVITE_CODE on the server.' });
    if (!safeEqual(b.invite, process.env.INVITE_CODE)) return send(res, 403, { error: 'Wrong invite code.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'Enter a valid email.' });
    if (pw.length < 8) return send(res, 400, { error: 'Use a password of at least 8 characters.' });
    if (await store.userByEmail(email)) return send(res, 409, { error: 'That email already has an account. Log in instead.' });
    const u = await store.createUser({ email, name: name || email.split('@')[0], pass_hash: hashPassword(pw) });
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(req, sessionToken(u.id), 30 * 86400) });
  }
  if (p === '/api/login' && m === 'POST') {
    if (limited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    const b = await readBody(req);
    const u = await store.userByEmail(String(b.email || '').trim().toLowerCase());
    if (!u || !checkPassword(String(b.password || ''), u.pass_hash)) return send(res, 401, { error: 'Wrong email or password.' });
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(req, sessionToken(u.id), 30 * 86400) });
  }
  if (p === '/api/logout' && m === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });

  // Everything below needs a logged-in user
  const user = await currentUser(req);
  if (!user) return send(res, 401, { error: 'Log in first.' });
  // Basic CSRF guard: writes must come from this site (browser fetch sets this header)
  if (m !== 'GET' && req.headers['x-requested-with'] !== 'tracker') return send(res, 403, { error: 'Bad request origin.' });

  const owner = await isOwner(user);
  if (p === '/api/me' && m === 'GET') return send(res, 200, { user: publicUser(user, owner) });
  if (p === '/api/me/telegram' && m === 'PUT') {
    const b = await readBody(req); const chat = String(b.chatId || '').trim();
    if (chat && !/^-?\d{3,20}$/.test(chat)) return send(res, 400, { error: 'Telegram chat id should be a number, e.g. 123456789.' });
    await store.setTelegram(user.id, chat || null);
    return send(res, 200, { user: publicUser({ ...user, tg_chat_id: chat || null }, owner) });
  }
  if (p === '/api/me/telegram/test' && m === 'POST') {
    if (!process.env.TELEGRAM_BOT_TOKEN) return send(res, 400, { error: 'The server has no TELEGRAM_BOT_TOKEN set.' });
    if (!user.tg_chat_id) return send(res, 400, { error: 'Save your Telegram chat id first.' });
    const r = await sendTelegram(user.tg_chat_id, '✅ Trade tracker: test alert for ' + (user.name || user.email));
    return r.ok ? send(res, 200, { ok: true }) : send(res, 502, { error: 'Telegram said: ' + r.error + '. Did you press Start in the bot chat?' });
  }

  if (p === '/api/state' && m === 'GET') {
    const [calls, buys, prices, logs, last] = await Promise.all([store.calls(), store.buys(user.id), store.prices(), store.logs(6), store.getMeta('last_check')]);
    const shaped = calls.map(({ createdBy, ...c }) => ({ ...c, canEdit: owner, canDelete: owner || createdBy === user.id }));
    const g = await groupChat(store);
    return send(res, 200, { user: publicUser(user, owner), calls: shaped, buys, prices, logs, last, marketOpen: marketOpen(), zonePct: zonePct(), group: g ? { title: g.title, fromEnv: !!process.env.TELEGRAM_GROUP_CHAT_ID } : null });
  }

  let mm = p.match(/^\/api\/calls\/([^/]+)$/);
  if (mm) {
    const id = decodeURIComponent(mm[1]); if (!ID_RE.test(id)) return send(res, 400, { error: 'Bad id' });
    if (m === 'PUT') {
      let data; try { data = cleanCall(id, await readBody(req)); } catch (e) { return send(res, e.code || 400, { error: e.message }); }
      const cur = await store.getCall(id);
      if (cur) {
        const { createdBy, ...old } = cur;
        // Only the owner can change an existing call (entry, stop loss, targets, notes, close/reopen…)
        if (!owner) return send(res, 403, { error: 'Only the owner can change existing calls.' });
        // A changed stock or entry starts its alert memory fresh (no stale alerts)
        if (old.sym !== data.sym || (old.exchange || 'NSE') !== data.exchange || old.entry !== data.entry || old.side !== data.side) await store.clearAlerts(id);
      }
      await store.upsertCall(id, data, user.id); return send(res, 200, { ok: true, call: data });
    }
    if (m === 'DELETE') {
      const o = await store.callOwner(id);
      if (!o.exists) return send(res, 200, { ok: true });
      if (!owner && o.createdBy !== user.id) return send(res, 403, { error: 'Only the owner, or the person who added this call, can delete it.' });
      await store.deleteCall(id); return send(res, 200, { ok: true });
    }
  }
  mm = p.match(/^\/api\/buys\/([^/]+)$/);
  if (mm) {
    const id = decodeURIComponent(mm[1]); if (!ID_RE.test(id)) return send(res, 400, { error: 'Bad id' });
    if (m === 'PUT') {
      let data; try { data = cleanBuy(id, await readBody(req)); } catch (e) { return send(res, e.code || 400, { error: e.message }); }
      const ok = await store.upsertBuy(id, user.id, data);
      return ok ? send(res, 200, { ok: true, buy: data }) : send(res, 409, { error: 'That id belongs to someone else.' });
    }
    if (m === 'DELETE') { await store.deleteBuy(id, user.id); return send(res, 200, { ok: true }); }
  }

  // Manual price typed into a card
  if (p === '/api/prices' && m === 'POST') {
    const b = await readBody(req); const sym = String(b.sym || '').toUpperCase();
    if (!SYM_RE.test(sym) || !isN(b.price) || b.price <= 0) return send(res, 400, { error: 'Bad symbol or price' });
    const r = await applyPrices(store, { [priceKey({ sym, exchange: cleanEx(b.exchange) })]: b.price });
    return send(res, 200, { ok: true, ...r });
  }
  // Shared Telegram group for call alerts
  if (p === '/api/telegram/group/detect' && m === 'POST') {
    if (process.env.TELEGRAM_GROUP_CHAT_ID) return send(res, 400, { error: 'The group is fixed by TELEGRAM_GROUP_CHAT_ID on the server.' });
    const r = await recentGroups();
    if (!r.ok) return send(res, 502, { error: 'Telegram said: ' + r.error });
    if (!r.groups.length) return send(res, 404, { error: 'No group found. Add the bot to your group, send any message in the group, then try again.' });
    const g = r.groups[0];
    await store.setMeta('group_chat', g);
    const t = await sendTelegram(g.id, '✅ Trade tracker is linked to this group. Call alerts and the morning buy-zone summary will be posted here.');
    return send(res, 200, { group: { title: g.title }, others: r.groups.slice(1).map((x) => x.title), test: t.ok ? 'sent' : t.error });
  }
  if (p === '/api/telegram/group/test' && m === 'POST') {
    const g = await groupChat(store);
    if (!g) return send(res, 400, { error: 'No group linked yet.' });
    const t = await sendTelegram(g.id, '✅ Test from Trade tracker (sent by ' + (user.name || user.email) + ')');
    return t.ok ? send(res, 200, { ok: true }) : send(res, 502, { error: 'Telegram said: ' + t.error });
  }
  if (p === '/api/telegram/group' && m === 'DELETE') {
    await store.setMeta('group_chat', null);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/summary' && m === 'POST') {
    try { return send(res, 200, await sendSummary(store)); } catch (e) { return send(res, 502, { error: 'Summary failed: ' + e.message }); }
  }
  if (p === '/api/check' && m === 'POST') {
    try { return send(res, 200, await runCheck(store, 'manual:' + user.id)); } catch (e) { return send(res, 502, { error: 'Price check failed: ' + e.message }); }
  }
  if (p === '/api/search' && m === 'GET') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 40);
    if (q.length < 2) return send(res, 200, { results: [] });
    try { return send(res, 200, { results: await searchStocks(q) }); } catch (e) { return send(res, 502, { error: 'Stock search unavailable: ' + e.message }); }
  }
  if (p === '/api/export' && m === 'GET') {
    const [allCalls, buys, prices] = await Promise.all([store.calls(), store.buys(user.id), store.prices()]);
    const calls = allCalls.map(({ createdBy, ...c }) => c);
    const day = new Date().toISOString().slice(0, 10);
    return send(res, 200, { exportedAt: new Date().toISOString(), calls, myBuys: buys, prices }, { 'Content-Disposition': 'attachment; filename="trade-tracker-' + day + '.json"' });
  }
  if (p === '/api/import' && m === 'POST') {
    const b = await readBody(req, 4 * 1024 * 1024); let n = 0; let nb = 0; const bad = [];
    const callList = Array.isArray(b) ? b : (Array.isArray(b.calls) ? b.calls : []);
    for (const c of callList) {
      try { if (!ID_RE.test(String(c.id))) throw new Error('Bad id'); if (!owner && (await store.callOwner(c.id)).exists) throw new Error('already exists (only the owner can change it)'); await store.upsertCall(c.id, cleanCall(c.id, c), user.id); n++; } catch (e) { bad.push(String(c && c.id) + ': ' + e.message); }
    }
    for (const x of Array.isArray(b.myBuys) ? b.myBuys : []) {
      try { if (!ID_RE.test(String(x.id))) throw new Error('Bad id'); if (await store.upsertBuy(x.id, user.id, cleanBuy(x.id, x))) nb++; } catch (e) { bad.push(String(x && x.id) + ': ' + e.message); }
    }
    return send(res, 200, { calls: n, buys: nb, skipped: bad.slice(0, 20) });
  }
  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
      });
      return fs.createReadStream(PAGE).pipe(res);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.code ? e.message : 'Server error' });
  }
});

store.init().then(() => {
  server.listen(PORT, () => console.log('Trade tracker on :' + PORT + ' (' + store.kind + ' store)'));
}).catch((e) => { console.error('Database setup failed:', e.message); process.exit(1); });

module.exports = { server, store };
