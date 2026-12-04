'use strict';
// One-time import of the report calls into the database.
// Usage: DATABASE_URL=... npm run import-calls            (uses data/report-calls.json)
//        DATABASE_URL=... node scripts/import-calls.js my-export.json
const fs = require('fs');
const path = require('path');
const { createStore } = require('../src/store');
const { cleanCall } = require('../src/logic');

(async () => {
  if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL first.'); process.exit(1); }
  const file = process.argv[2] || path.join(__dirname, '..', 'data', 'report-calls.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : (raw.calls || []);
  const store = createStore(); await store.init();
  let ok = 0; const bad = [];
  for (const c of list) {
    try { await store.upsertCall(c.id, cleanCall(c.id, c), null); ok++; } catch (e) { bad.push(c.id + ': ' + e.message); }
  }
  console.log('Imported ' + ok + ' calls.' + (bad.length ? ' Skipped: ' + bad.join('; ') : ''));
  await store.close();
})().catch((e) => { console.error(e); process.exit(1); });
