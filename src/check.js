'use strict';
// Price check: fetch prices for open calls/buys, store them, send alerts on status changes.
const { callStatus, isN, inr } = require('./logic');
const { fetchPrices } = require('./market');
const { sendTelegram } = require('./telegram');

const ALERTING = new Set(['hit', 'hit2', 'stop']);

function describe(c, st) {
  if (st === 'stop') return 'stop loss ' + inr(c.sl);
  if (st === 'hit2') return 'final target ' + inr(c.tp2);
  return (isN(c.tp2) ? 'target 1 ' : 'target ') + inr(c.tp);
}

// Apply new prices: save, then alert on calls whose status changed.
// A call seen for the first time records its status silently (no flood after import).
async function applyPrices(store, priceMap) {
  const syms = Object.keys(priceMap);
  if (!syms.length) return { alerts: 0 };
  for (const s of syms) await store.setPrice(s, priceMap[s]);
  const [calls, statuses, tgUsers, buys] = await Promise.all([store.calls(), store.alertStatuses(), store.telegramUsers(), store.allBuys()]);
  let sent = 0;
  for (const c of calls) {
    if (c.closed || !(c.sym in priceMap)) continue;
    const p = priceMap[c.sym];
    const st = callStatus(c, p);
    const prev = statuses[c.id];
    if (prev === st) continue;
    await store.setAlertStatus(c.id, st);
    if (prev === undefined || !ALERTING.has(st)) continue;
    for (const u of tgUsers) {
      let q = 0; let pl = 0;
      buys.filter((b) => b.userId === u.id && b.callId === c.id && b.sold == null).forEach((b) => { q += b.qty; pl += (p - b.price) * b.qty; });
      const icon = st === 'stop' ? '🔴' : '🟢';
      const text = icon + ' ' + c.sym + (c.name ? ' (' + c.name + ')' : '') + ' ' + c.side + ' call hit ' + describe(c, st) +
        '\nNow ' + inr(p) + ', entry ' + inr(c.entry) + ' (' + ((p / c.entry - 1) * 100).toFixed(1) + '%)' +
        (q ? '\nYour ' + q + ' shares: ' + (pl >= 0 ? '+' : '−') + inr(Math.abs(pl)) : '\nYou have no recorded buy for this call.');
      const r = await sendTelegram(u.tg_chat_id, text);
      if (r.ok) sent++;
    }
  }
  return { alerts: sent };
}

function openSymbols(calls, buys) {
  const s = new Set();
  calls.forEach((c) => { if (!c.closed) s.add(c.sym); });
  buys.forEach((b) => { if (b.sold == null) s.add(b.sym); });
  return [...s];
}

let running = null;
// Runs one full check; concurrent callers share the same run.
function runCheck(store, source = 'manual') {
  if (running) return running;
  running = (async () => {
    const started = Date.now();
    const [calls, buys] = await Promise.all([store.calls(), store.allBuys()]);
    const syms = openSymbols(calls, buys);
    const { prices, missing } = await fetchPrices(syms);
    const { alerts } = await applyPrices(store, prices);
    const result = {
      at: new Date().toISOString(), source, total: syms.length,
      updated: Object.keys(prices).length, missing: missing.map((m) => m.sym), alerts, ms: Date.now() - started,
    };
    if (missing.length) result.errors = missing.slice(0, 5);
    await store.setMeta('last_check', result);
    await store.pruneLogs(30).catch(() => {});
    return result;
  })().finally(() => { running = null; });
  return running;
}

module.exports = { runCheck, applyPrices, openSymbols };
