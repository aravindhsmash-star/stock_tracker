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
  if (!isN(d.entry) || d.entry <= 0) throw new Error('Invalid entry price');
  const side = d.side === 'sell' ? 'sell' : 'buy';
  const rev = Array.isArray(d.rev) ? d.rev.slice(-20).map((r) => ({
    t: Number(r && r.t) || Date.now(),
    o: { sl: cleanLevel(r && r.o && r.o.sl), tp: cleanLevel(r && r.o && r.o.tp), tp2: cleanLevel(r && r.o && r.o.tp2) },
    n: { sl: cleanLevel(r && r.n && r.n.sl), tp: cleanLevel(r && r.n && r.n.tp), tp2: cleanLevel(r && r.n && r.n.tp2) },
  })) : undefined;
  return {
    id, sym, side,
    name: d.name ? String(d.name).slice(0, 120) : null,
    entry: d.entry,
    sl: cleanLevel(d.sl), tp: cleanLevel(d.tp), tp2: cleanLevel(d.tp2),
    alloc: isN(d.alloc) ? d.alloc : null,
    months: isN(d.months) ? d.months : null,
    date: isNaN(Date.parse(d.date)) ? new Date().toISOString() : new Date(d.date).toISOString(),
    closed: !!d.closed,
    note: d.note ? String(d.note).slice(0, 500) : null,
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
    id, sym,
    callId: d.callId && ID_RE.test(String(d.callId)) ? String(d.callId) : null,
    qty: d.qty, price: d.price,
    date: isNaN(Date.parse(d.date)) ? new Date().toISOString() : new Date(d.date).toISOString(),
    sold: isN(d.sold) ? d.sold : null,
  };
}

function inr(n) { return '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }

module.exports = { isN, callStatus, marketOpen, istParts, cleanCall, cleanBuy, inr, SYM_RE, ID_RE };
