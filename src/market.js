'use strict';
// Prices and stock search from Yahoo Finance (free, unofficial, ~15 min delayed for NSE).

const { yahooTicker } = require('./logic');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TIMEOUT_MS = 10000;

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// key: 'RELIANCE' (NSE) or 'BSE:RELIANCE' (BSE)
async function fetchPrice(key) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahooTicker(key)) + '?interval=1d&range=5d';
  const j = await getJson(url);
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  const p = res && res.meta && res.meta.regularMarketPrice;
  if (typeof p !== 'number' || !Number.isFinite(p)) {
    const err = j && j.chart && j.chart.error;
    throw new Error(err && err.description ? err.description : 'No price');
  }
  return p;
}

// Fetch many symbols with limited concurrency. Returns { prices, missing }
async function fetchPrices(syms, concurrency = 5) {
  const prices = {}; const missing = []; let i = 0;
  async function worker() {
    while (i < syms.length) {
      const s = syms[i++];
      try { prices[s] = await fetchPrice(s); } catch (e) {
        // one retry after a short pause
        try { await new Promise((r) => setTimeout(r, 800)); prices[s] = await fetchPrice(s); } catch (e2) { missing.push({ sym: s, error: String(e2.message || e2) }); }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, syms.length) }, worker));
  return { prices, missing };
}

// Search NSE and BSE equities/ETFs by symbol or company name
async function searchStocks(q) {
  const url = 'https://query2.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(q) + '&quotesCount=15&newsCount=0&listsCount=0';
  const j = await getJson(url);
  const seen = new Set();
  return ((j && j.quotes) || [])
    .filter((x) => x && typeof x.symbol === 'string' && /\.(NS|BO)$/.test(x.symbol))
    .map((x) => ({ sym: x.symbol.slice(0, -3).toUpperCase(), exchange: x.symbol.endsWith('.BO') ? 'BSE' : 'NSE', name: x.longname || x.shortname || '' }))
    .filter((x) => x.name && /^[A-Z0-9&_-]{1,20}$/.test(x.sym) && !seen.has(x.exchange + x.sym) && seen.add(x.exchange + x.sym))
    .slice(0, 10);
}

module.exports = { fetchPrice, fetchPrices, searchStocks };
