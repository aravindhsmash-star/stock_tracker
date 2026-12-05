'use strict';
// Pure helpers shared by the server: call status, market hours, validation.

function isN(x) { return typeof x === 'number' && Number.isFinite(x); }

// Same rules as the page: open | hit | hit2 | stop | closed
function callStatus(c, p) {
  if (c.closed) return 'closed';
  if (p == null) return 'open';
  const d = c.side === 'sell' ? -1 : 1;
  if (isN(c.tp2) && d * (p - c.tp2) >= 0) return 'hit2';
  if (isN(c.tp) && d * (p - c.tp) >= 0) return 'hit';
  if (isN(c.sl) && d * (p - c.sl) <= 0) return 'stop';
  return 'open';
}

// IST wall clock for a Date
function istParts(date = new Date()) {
  const o = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(date).forEach((x) => { o[x.type] = x.value; });
  return { wd: o.weekday, m: parseInt(o.hour, 10) * 60 + parseInt(o.minute, 10) };
}

// NSE cash market 9:15–15:30 IST, Mon–Fri, plus 15 min after close for closing prices.
// Exchange holidays are not known, so a holiday check just re-reads the last close.
function marketOpen(date = new Date()) {
  const n = istParts(date);
  return n.wd !== 'Sat' && n.wd !== 'Sun' && n.m >= 555 && n.m <= 945;
}

const SYM_RE = /^[A-Z0-9&_-]{1,20}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

// Exchange: NSE (default) or BSE
function cleanEx(x) { return String(x || '').toUpperCase() === 'BSE' ? 'BSE' : 'NSE'; }
// Key used for prices/logs: NSE stays the plain symbol (backwards compatible), BSE gets a prefix
function priceKey(x) { return cleanEx(x && x.exchange) === 'BSE' ? 'BSE:' + x.sym : x.sym; }
// Yahoo ticker for a price key
function yahooTicker(key) { return key.startsWith('BSE:') ? key.slice(4) + '.BO' : key + '.NS'; }
function labelOf(x) { return x.sym + (cleanEx(x.exchange) === 'BSE' ? ' (BSE)' : ''); }
// Buy-zone width in %, from BUY_ZONE_PCT (default 5)
function zonePct() { const v = parseFloat(process.env.BUY_ZONE_PCT); return Number.isFinite(v) && v > 0 && v <= 50 ? v : 5; }
// Entry is one price, or a range (entryLo–entryHi) with entry = its middle
function isRange(c) { return isN(c.entryLo) && isN(c.entryHi); }
function entryText(c) { return isRange(c) ? inr(c.entryLo) + ' – ' + inr(c.entryHi) : inr(c.entry); }
// % from entry, or from the nearest edge of the range (0 inside the range)
function entDiff(c, p) {
  const lo = isRange(c) ? c.entryLo : c.entry; const hi = isRange(c) ? c.entryHi : c.entry;
  return p < lo ? (p / lo - 1) * 100 : p > hi ? (p / hi - 1) * 100 : 0;
}
function diffText(c, p) {
  const d = entDiff(c, p);
  if (isRange(c) && d === 0) return 'within the entry range';
  return (d >= 0 ? '+' : '') + d.toFixed(1) + '%' + (isRange(c) ? (d > 0 ? ' above the range' : ' below the range') : '');
}
// Open buy call within ±zone% of entry (and not past target/stop loss)
function inBuyZone(c, p) {
  if (c.side !== 'buy' || c.closed || p == null || !isN(c.entry) || callStatus(c, p) !== 'open') return false;
  return Math.abs(entDiff(c, p)) <= zonePct();
}

function cleanLevel(v) {
  if (v == null || v === '') return null;
  if (isN(v)) return v;
  return String(v).slice(0, 24);
}

// Validate and normalise a call object coming from the page
function cleanCall(id, d) {
  if (!d || typeof d !== 'object') throw new Error('Call data missing');
  const sym = String(d.sym || '').toUpperCase().trim();
  if (!SYM_RE.test(sym)) throw new Error('Invalid symbol');
  let lo = isN(d.entryLo) && d.entryLo > 0 ? d.entryLo : null; let hi = isN(d.entryHi) && d.entryHi > 0 ? d.entryHi : null;
  if (lo != null && hi != null) { if (hi < lo) [lo, hi] = [hi, lo]; if (lo === hi) { d.entry = lo; lo = hi = null; } else d.entry = Math.round((lo + hi) * 50) / 100; } else { lo = hi = null; }
  if (!isN(d.entry) || d.entry <= 0) throw new Error('Invalid entry price');
  const side = d.side === 'sell' ? 'sell' : 'buy';
  const rev = Array.isArray(d.rev) ? d.rev.slice(-20).map((r) => ({
    t: Number(r && r.t) || Date.now(),
    o: { sl: cleanLevel(r && r.o && r.o.sl), tp: cleanLevel(r && r.o && r.o.tp), tp2: cleanLevel(r && r.o && r.o.tp2) },
    n: { sl: cleanLevel(r && r.n && r.n.sl), tp: cleanLevel(r && r.n && r.n.tp), tp2: cleanLevel(r && r.n && r.n.tp2) },
  })) : undefined;
  return {
    id, sym, side, exchange: cleanEx(d.exchange),
    name: d.name ? String(d.name).slice(0, 120) : null,
    entry: d.entry, entryLo: lo, entryHi: hi,
    sl: cleanLevel(d.sl), tp: cleanLevel(d.tp), tp2: cleanLevel(d.tp2),
    alloc: isN(d.alloc) ? d.alloc : null,
    cmp: isN(d.cmp) && d.cmp > 0 ? d.cmp : null,
    months: isN(d.months) ? d.months : null,
    date: isNaN(Date.parse(d.date)) ? new Date().toISOString() : new Date(d.date).toISOString(),
    closed: !!d.closed,
    note: d.note ? String(d.note).slice(0, 500) : null,
    raw: d.raw ? (String(d.raw).split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).join('\n').trim().slice(0, 4000) || null) : null,
    ...(rev ? { rev } : {}),
  };
}

function cleanBuy(id, d) {
  if (!d || typeof d !== 'object') throw new Error('Buy data missing');
  const sym = String(d.sym || '').toUpperCase().trim();
  if (!SYM_RE.test(sym)) throw new Error('Invalid symbol');
  if (!isN(d.qty) || d.qty <= 0) throw new Error('Invalid quantity');
  if (!isN(d.price) || d.price <= 0) throw new Error('Invalid price');
  return {
    id, sym, exchange: cleanEx(d.exchange),
    callId: d.callId && ID_RE.test(String(d.callId)) ? String(d.callId) : null,
    qty: d.qty, price: d.price,
    date: isNaN(Date.parse(d.date)) ? new Date().toISOString() : new Date(d.date).toISOString(),
    sold: isN(d.sold) ? d.sold : null,
  };
}

function inr(n) { return '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }

module.exports = { isRange, entryText, entDiff, diffText, isN, callStatus, marketOpen, istParts, cleanCall, cleanBuy, inr, SYM_RE, ID_RE, cleanEx, priceKey, yahooTicker, labelOf, zonePct, inBuyZone };
