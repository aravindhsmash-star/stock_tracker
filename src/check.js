'use strict';
// Price check and alerts.
// - Call alerts (near buy price, target 1, final target, stop loss) go to the linked Telegram group,
//   or to every user's own chat when no group is linked.
// - Holders also get a private message with their own P&L when a target or stop loss is hit.
const { callStatus, isN, inr, priceKey, labelOf, zonePct, inBuyZone, entryText, entDiff, diffText } = require('./logic');
const { fetchPrices } = require('./market');
const { sendTelegram } = require('./telegram');

const ALERTING = new Set(['hit', 'hit2', 'stop']);
const lvl = (x) => (x == null || x === '' ? '–' : isN(x) ? inr(x) : String(x));
const pct = (p, e) => { const d = (p / e - 1) * 100; return (d >= 0 ? '+' : '') + d.toFixed(1) + '%'; };

function describe(c, st) {
  if (st === 'stop') return 'stop loss ' + inr(c.sl);
  if (st === 'hit2') return 'final target ' + inr(c.tp2);
  return (isN(c.tp2) ? 'target 1 ' : 'target ') + inr(c.tp);
}
function title(c) { return labelOf(c) + (c.name ? ' (' + c.name + ')' : ''); }
function levels(c) { return 'SL ' + lvl(c.sl) + ', target ' + lvl(c.tp) + (c.tp2 != null && c.tp2 !== '' ? ' – ' + lvl(c.tp2) : ''); }

async function groupChat(store) {
  if (process.env.TELEGRAM_GROUP_CHAT_ID) return { id: process.env.TELEGRAM_GROUP_CHAT_ID, title: 'Group (from server settings)' };
  return store.getMeta('group_chat');
}

// Send one shared message: to the group if linked, else to every user who linked Telegram
async function broadcast(store, text) {
  const g = await groupChat(store);
  if (g && g.id) { const r = await sendTelegram(g.id, text); return r.ok ? 1 : 0; }
  let n = 0;
  for (const u of await store.telegramUsers()) { if ((await sendTelegram(u.tg_chat_id, text)).ok) n++; }
  return n;
}

// Apply new prices (keyed by priceKey), then send alerts on changes.
// A call seen for the first time records its state silently, so imports don't flood.
async function applyPrices(store, priceMap) {
  const keys = Object.keys(priceMap);
  if (!keys.length) return { alerts: 0 };
  for (const k of keys) await store.setPrice(k, priceMap[k]);
  const [calls, statuses, tgUsers, buys] = await Promise.all([store.calls(), store.alertStatuses(), store.telegramUsers(), store.allBuys()]);
  const hasGroup = !!(await groupChat(store));
  let sent = 0;
  for (const c of calls) {
    const k = priceKey(c);
    if (c.closed || !(k in priceMap)) continue;
    const p = priceMap[k];

    // 1) Near buy price (entering the ±zone, either side of entry)
    const zNow = inBuyZone(c, p) ? 'in' : 'out';
    const zPrev = statuses['zone:' + c.id];
    if (zPrev !== zNow) {
      await store.setAlertStatus('zone:' + c.id, zNow);
      if (zPrev !== undefined && zNow === 'in') {
        sent += await broadcast(store, '🟡 ' + title(c) + ' is near the buy price\nNow ' + inr(p) + ', entry ' + entryText(c) + ' (' + diffText(c, p) + ')\n' + levels(c));
      }
    }

    // 2) Target / stop loss
    const st = callStatus(c, p);
    const prev = statuses[c.id];
    if (prev === st) continue;
    await store.setAlertStatus(c.id, st);
    if (prev === undefined || !ALERTING.has(st)) continue;
    const icon = st === 'stop' ? '🔴' : '🟢';
    const head = icon + ' ' + title(c) + ' ' + c.side + ' call hit ' + describe(c, st) + '\nNow ' + inr(p) + ', entry ' + entryText(c) + ' (' + diffText(c, p) + ')';
    if (hasGroup) sent += await broadcast(store, head);
    for (const u of tgUsers) {
      let q = 0; let pl = 0;
      buys.filter((b) => b.userId === u.id && b.callId === c.id && b.sold == null).forEach((b) => { q += b.qty; pl += (p - b.price) * b.qty; });
      if (hasGroup && !q) continue; // group already told everyone; only holders get a private P&L note
      const mine = q ? 'Your ' + q + ' shares: ' + (pl >= 0 ? '+' : '−') + inr(Math.abs(pl)) : 'You have no recorded buy for this call.';
      const text = hasGroup ? icon + ' ' + labelOf(c) + ': ' + mine : head + '\n' + mine;
      if ((await sendTelegram(u.tg_chat_id, text)).ok) sent++;
    }
  }
  return { alerts: sent };
}

function openKeys(calls, buys) {
  const s = new Set();
  calls.forEach((c) => { if (!c.closed) s.add(priceKey(c)); });
  buys.forEach((b) => { if (b.sold == null) s.add(priceKey(b)); });
  return [...s];
}

let running = null;
// Runs one full check; concurrent callers share the same run.
function runCheck(store, source = 'manual') {
  if (running) return running;
  running = (async () => {
    const started = Date.now();
    const [calls, buys] = await Promise.all([store.calls(), store.allBuys()]);
    const keys = openKeys(calls, buys);
    const { prices, missing } = await fetchPrices(keys);
    const { alerts } = await applyPrices(store, prices);
    const result = {
      at: new Date().toISOString(), source, total: keys.length,
      updated: Object.keys(prices).length, missing: missing.map((m) => m.sym), alerts, ms: Date.now() - started,
    };
    if (missing.length) result.errors = missing.slice(0, 5);
    await store.setMeta('last_check', result);
    await store.pruneLogs(30).catch(() => {});
    return result;
  })().finally(() => { running = null; });
  return running;
}

// Morning summary: open buy calls within ±zone% of entry, closest first
async function sendSummary(store) {
  const [calls, prices] = await Promise.all([store.calls(), store.prices()]);
  const rows = [];
  for (const c of calls) {
    const pr = prices[priceKey(c)];
    if (!pr || !inBuyZone(c, pr.p)) continue;
    rows.push({ c, p: pr.p, d: entDiff(c, pr.p) });
  }
  rows.sort((a, b) => Math.abs(a.d) - Math.abs(b.d));
  const day = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  const open = calls.filter((c) => !c.closed).length;
  let text = '📋 Buy zone for ' + day + ' (within ±' + zonePct() + '% of entry, last prices)\n';
  if (!rows.length) text += '\nNo open buy calls are near their entry price right now.';
  else rows.forEach((r, i) => { text += '\n' + (i + 1) + '. ' + labelOf(r.c) + ': ' + inr(r.p) + ' vs entry ' + entryText(r.c) + ' (' + diffText(r.c, r.p) + '), ' + levels(r.c); });
  text += '\n\n' + rows.length + ' of ' + open + ' open calls in the zone.';
  const n = await broadcast(store, text);
  await store.setMeta('last_summary', { at: new Date().toISOString(), calls: rows.length, sent: n });
  return { calls: rows.length, sent: n };
}

module.exports = { runCheck, applyPrices, openKeys, sendSummary, groupChat };
