// A stand-in for Databento's historical API, for testing the real-data flow without a key.
//   node tests/mock-databento.mjs [port]      (default 4010)
// Then start the app with DATABENTO_BASE_URL=http://localhost:4010.
// Keys must look like Databento keys; any key containing "bad" is rejected with 401.
import http from 'node:http';
import E from '../src/lib/engine.js';
import { syntheticSeconds } from '../src/lib/ticks.js';
import { black76 } from '../src/lib/gex.js';

const PORT = Number(process.argv[2] || process.env.PORT || 4010);
let requests = 0;
const bySchema = {};

function hash(s) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; }
function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const iso = sec => new Date(sec * 1000).toISOString().replace('.000Z', '.000000000Z');
const px = x => (Math.round(x * 4) / 4).toFixed(9);

function minuteBars(startSec, endSec) {
  const out = [];
  const start = Math.ceil(startSec / 60) * 60;
  let day = null, r, price;
  // each session's walk starts at its 18:00 open, so any window gives the same bars
  for (let t = start; t < endSec; t += 60) {
    const d = E.sessionDateOf(t), m = E.etMinuteOfDay(t);
    if (!E.isTradingDay(d) || (m >= 1020 && m < 1080)) continue;
    if (d !== day) {
      day = d; r = rng(hash(d)); price = 15000 + (hash(d) % 4000);
      const open = E.etToUtc(E.addDays(d, -1), 18, 0);
      for (let u = open; u < t; u += 60) { const mm = E.etMinuteOfDay(u); if (mm >= 1020 && mm < 1080) continue; const o = price; price = o + (r() - 0.5) * 12; r(); r(); r(); }
    }
    const o = price, c = o + (r() - 0.5) * 12;
    const h = Math.max(o, c) + r() * 4, l = Math.min(o, c) - r() * 4;
    price = c;
    const q = x => Math.round(x * 4) / 4;
    out.push({ t, o: q(o), h: q(h), l: q(l), c: q(c), v: 50 + Math.floor(r() * 900) });
  }
  return out;
}

function bars(startIso, endIso) {
  return minuteBars(Date.parse(startIso) / 1000, Date.parse(endIso) / 1000).map(b => JSON.stringify({
    hd: { ts_event: iso(b.t), rtype: 33, publisher_id: 1, instrument_id: 42140878 },
    open: px(b.o), high: px(b.h), low: px(b.l), close: px(b.c), volume: String(b.v)
  })).join('\n');
}

function seconds(startIso, endIso) {
  const out = [];
  for (const b of minuteBars(Date.parse(startIso) / 1000, Date.parse(endIso) / 1000)) {
    const s = syntheticSeconds({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }, 0.25, 60);
    for (let i = 0; i < s.t.length; i++) {
      if (s.v[i] <= 0 && i % 3) continue; // quiet seconds have no bar, as on the real feed
      out.push(JSON.stringify({ hd: { ts_event: iso(s.t[i]), rtype: 32, publisher_id: 1, instrument_id: 42140878 }, open: px(s.o[i]), high: px(s.h[i]), low: px(s.l[i]), close: px(s.c[i]), volume: String(s.v[i]) }));
    }
  }
  return out.join('\n') + (out.length ? '\n' : '');
}

// ---- options: definitions and statistics for parent symbols, as CSV
const DEF_COLS = 'ts_recv,ts_event,rtype,publisher_id,instrument_id,raw_symbol,security_update_action,instrument_class,min_price_increment,display_factor,expiration,activation,high_limit_price,low_limit_price,max_price_variation,unit_of_measure_qty,min_price_increment_amount,price_ratio,inst_attrib_value,underlying_id,raw_instrument_id,market_depth_implied,market_depth,market_segment_id,max_trade_vol,min_lot_size,min_lot_size_block,min_lot_size_round_lot,min_trade_vol,contract_multiplier,decay_quantity,original_contract_size,appl_id,maturity_year,decay_start_date,channel_id,currency,settl_currency,secsubtype,group,exchange,asset,cfi,security_type,unit_of_measure,underlying,strike_price_currency,strike_price,match_algorithm,main_fraction,price_display_format,sub_fraction,underlying_product,maturity_month,maturity_day,maturity_week,user_defined_instrument,contract_multiplier_unit,flow_schedule_type,tick_rule,leg_count,leg_index,leg_instrument_id,leg_raw_symbol,leg_side';
const STAT_COLS = 'ts_recv,ts_event,rtype,publisher_id,instrument_id,ts_ref,price,quantity,sequence,ts_in_delta,stat_type,channel_id,update_action,stat_flags';
const MONTH = 'FGHJKMNQUVXZ';
const thirdFriday = (y, m) => { const d = new Date(Date.UTC(y, m, 1)); const first = (5 - d.getUTCDay() + 7) % 7 + 1; return Date.UTC(y, m, first + 14) / 1000; };
function futuresOn(date) {
  const [y, m] = date.split('-').map(Number);
  const out = [];
  for (let k = 0; out.length < 3 && k < 15; k++) {
    const mm = (m - 1 + k) % 12, yy = y + Math.floor((m - 1 + k) / 12);
    if (mm % 3 !== 2) continue;
    const exp = thirdFriday(yy, mm) + 13.5 * 3600;
    if (exp < Date.parse(date) / 1000) continue;
    out.push({ sym: `NQ${MONTH[mm]}${yy % 10}`, exp, id: 1000 + (hash('NQ' + mm + yy) % 900000) });
  }
  return out;
}
function prevSettle(date) {
  const close = E.etToUtc(date, 16, 0);
  const b = minuteBars(close - 3600, close);
  return b.length ? b[b.length - 1].c : 18000;
}
function optionsFor(parent, date) {
  const fut = futuresOn(date), front = fut[0];
  const root = parent.replace('.OPT', '');
  const base = Date.parse(date) / 1000;
  const exps = [];
  if (root === 'NQ') exps.push(front.exp);
  else if (root === 'QNE') { const d = new Date(base * 1000); exps.push(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 20) / 1000); }
  else {
    const wk = root === 'QN1' || root === 'QN2' || root === 'QN3' || root === 'QN4' ? Number(root[2]) : Number(root[1]);
    const wd = root.startsWith('QN') ? 5 : ' ABCD'.indexOf(root[2]);
    if (!(wk >= 1 && wd >= 1)) return [];
    for (let k = 0; k < 2; k++) {
      const d = new Date(base * 1000); const y = d.getUTCFullYear(), m = d.getUTCMonth() + k;
      const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
      const dom = 1 + ((wd - first + 7) % 7) + (wk - 1) * 7;
      const t = Date.UTC(y, m, dom, 20) / 1000;
      if (new Date(t * 1000).getUTCMonth() === ((m % 12) + 12) % 12 && t > base) exps.push(t);
    }
  }
  const F = prevSettle(date);
  const out = [];
  for (const exp of exps) {
    for (let k = Math.round(F * 0.9 / 50) * 50; k <= F * 1.1; k += 50) {
      for (const cp of ['C', 'P']) {
        const sym = `${root}${MONTH[new Date(exp * 1000).getUTCMonth()]}${new Date(exp * 1000).getUTCFullYear() % 10} ${cp}${k}`;
        out.push({ id: 2000000 + (hash(sym) % 90000000), sym, cp, k, exp, under: front.sym, root });
      }
    }
  }
  return out;
}
function defRow(o) {
  const cols = DEF_COLS.split(',');
  const v = Object.fromEntries(cols.map(c => [c, '']));
  Object.assign(v, { ts_recv: iso(o.recv), ts_event: iso(o.recv), rtype: '19', publisher_id: '1', instrument_id: String(o.id), raw_symbol: o.sym,
    security_update_action: 'A', instrument_class: o.cp || 'F', min_price_increment: '0.250000000', display_factor: '1.000000000',
    expiration: iso(o.exp), asset: o.root || 'NQ', underlying: o.under || '', strike_price: o.k ? o.k.toFixed(9) : '',
    user_defined_instrument: 'N', group: '"' + (o.root || 'NQ') + '"', exchange: 'XCME', currency: 'USD', security_type: o.cp ? 'OOF' : 'FUT' });
  return cols.map(c => v[c]).join(',');
}
function definitions(symbols, startIso) {
  const date = startIso.slice(0, 10), recv = Date.parse(startIso) / 1000 + 5;
  const lines = [DEF_COLS];
  for (const p of symbols) {
    if (p === 'NQ.FUT') for (const f of futuresOn(date)) lines.push(defRow(Object.assign({ recv }, f)));
    else for (const o of optionsFor(p, date)) lines.push(defRow(Object.assign({ recv }, o)));
  }
  if (symbols.includes('NQ.OPT')) lines.push(defRow({ recv, id: 99, sym: 'UD:1V: VT 0521', cp: 'T', exp: futuresOn(date)[0].exp, root: 'NQ', under: '' }).replace(',N,', ',Y,'));
  return lines.join('\n') + '\n';
}
function statistics(symbols, startIso, endIso) {
  const startSec = Date.parse(startIso) / 1000, endSec = Date.parse(endIso) / 1000;
  const P = E.sessionDateOf(startSec + 60);
  const ref = iso(Date.parse(P) / 1000);
  const settleAt = E.etToUtc(P, 16, 30), oiAt = E.etToUtc(E.addDays(P, 1), 6, 0) + (E.dow(P) === 5 ? 86400 * 2 : 0);
  const F = prevSettle(P), fut = futuresOn(P);
  const rows = [STAT_COLS];
  const row = (recv, id, stat, price, qty, flags) => rows.push([iso(recv), iso(recv), '24', '1', id, ref, price == null ? '' : price.toFixed(9), qty == null ? '' : String(qty), '1', '0', String(stat), '1', '1', String(flags || 0)].join(','));
  const inWin = t => t >= startSec && t < endSec;
  for (const p of symbols) {
    if (p === 'NQ.FUT') {
      fut.forEach((f, i) => {
        const s = F + i * 120;
        if (inWin(settleAt)) { row(settleAt, f.id, 3, s - 1, null, 2); row(settleAt + 600, f.id, 3, s, null, 3); }
        if (inWin(oiAt)) { row(oiAt, f.id, 6, null, i === 0 ? 300000 : 20000, 0); row(oiAt, f.id, 9, null, 250000 - i * 100000, 0); }
      });
      continue;
    }
    for (const o of optionsFor(p, P)) {
      const T = (o.exp - settleAt) / (365 * 86400);
      const lm = Math.log(o.k / F), iv = 0.2 * (1 - 1.5 * lm + 4 * lm * lm);
      const prem = black76(F, o.k, T, 0.04, iv, o.cp === 'C');
      const r = rng(hash(o.sym + P));
      const oi = Math.round((o.k % 500 === 0 ? 4000 : 600) * (0.3 + r()) * Math.exp(-Math.abs(lm) * 18));
      if (prem >= 0.25 && inWin(settleAt)) row(settleAt + 300, o.id, 3, Math.round(prem * 4) / 4, null, 3);
      if (oi > 0 && inWin(oiAt)) row(oiAt, o.id, 9, null, oi, 0);
    }
  }
  return rows.join('\n') + '\n';
}

const server = http.createServer((req, res) => {
  const send = (status, body, type) => { res.writeHead(status, { 'content-type': type || 'application/json' }); res.end(body); };
  if (req.method === 'GET' && req.url === '/stats') return send(200, JSON.stringify({ requests, bySchema }));
  if (req.method !== 'POST' || req.url !== '/v0/timeseries.get_range') return send(404, JSON.stringify({ detail: 'Not found' }));
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    requests++;
    const auth = req.headers.authorization || '';
    const key = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString().replace(/:$/, '') : '';
    if (!/^db-[A-Za-z0-9]{16,64}$/.test(key) || key.includes('bad')) return send(401, JSON.stringify({ detail: 'Not authenticated' }));
    const f = new URLSearchParams(raw);
    const schema = f.get('schema');
    bySchema[schema] = (bySchema[schema] || 0) + 1;
    const start = f.get('start'), end = f.get('end');
    if (!start || !end || isNaN(Date.parse(start)) || isNaN(Date.parse(end))) return send(400, JSON.stringify({ detail: 'bad range' }));
    if (f.get('dataset') !== 'GLBX.MDP3' || f.get('pretty_px') !== 'true' || f.get('pretty_ts') !== 'true') return send(400, JSON.stringify({ detail: 'bad dataset or formatting' }));
    if (schema === 'ohlcv-1m' || schema === 'ohlcv-1s') {
      if (f.get('stype_in') !== 'continuous' || f.get('encoding') !== 'json') return send(400, JSON.stringify({ detail: 'bad stype_in or encoding' }));
      if (!['NQ.v.0', 'MNQ.v.0'].includes(f.get('symbols'))) return send(400, JSON.stringify({ detail: 'bad symbols' }));
      if (schema === 'ohlcv-1s' && Date.parse(end) - Date.parse(start) > 6 * 3600e3) return send(422, JSON.stringify({ detail: 'range too long for the test server' }));
      return send(200, schema === 'ohlcv-1m' ? bars(start, end) : seconds(start, end), 'application/json');
    }
    if (schema === 'definition' || schema === 'statistics') {
      if (f.get('stype_in') !== 'parent' || f.get('encoding') !== 'csv') return send(400, JSON.stringify({ detail: 'bad stype_in or encoding' }));
      const symbols = (f.get('symbols') || '').split(',');
      if (!symbols.every(x => /^[A-Z0-9]{1,4}\.(OPT|FUT)$/.test(x))) return send(400, JSON.stringify({ detail: 'bad symbols' }));
      if (symbols.some(x => x === 'Q5B.OPT' || x === 'Q5D.OPT') && symbols.length > 1) return send(422, JSON.stringify({ detail: 'Could not resolve smart symbols: Q5B.OPT' }));
      if (symbols.length === 1 && (symbols[0] === 'Q5B.OPT' || symbols[0] === 'Q5D.OPT')) return send(422, JSON.stringify({ detail: 'Could not resolve smart symbols: ' + symbols[0] }));
      return send(200, schema === 'definition' ? definitions(symbols, start) : statistics(symbols, start, end), 'text/csv');
    }
    return send(400, JSON.stringify({ detail: 'unsupported schema ' + schema }));
  });
});
server.listen(PORT, () => console.log(`mock Databento on http://localhost:${PORT}`));
