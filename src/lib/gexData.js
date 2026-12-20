// Turns Databento definitions and statistics for NQ futures and options into GEX levels.
// Rows arrive one at a time from the CSV readers, so nothing large is kept in memory.
//
// For a replay day D the levels use the session before it (P): open interest at P's close and
// P's settlement prices, the numbers a trader has before D opens. Only records whose reference
// date is P (or earlier, for open interest) are used, so nothing from D itself leaks in.
import { computeGex, fillVols } from './gex.js';

const isoSec = s => {
  if (!s) return NaN;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(s);
  if (m) return Date.parse(m[1] + 'Z') / 1000;
  return /^\d+$/.test(s) ? Number(s.slice(0, -9) || 0) : NaN;
};
const day = s => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '');
const num = s => (s === '' || s == null ? NaN : Number(s));

/**
 * opts: {date, prevDate, asOf (UTC s, 09:30 ET on D), settleTime (UTC s, P's settlement),
 *        maxDays (expiries to include), band (strikes within this fraction of the future)}
 */
export function createGexCollector(opts) {
  const { prevDate } = opts;
  const maxDays = opts.maxDays || 370, band = opts.band || 0.15;
  const defs = new Map();
  const stats = new Map();
  const stat = id => { let s = stats.get(id); if (!s) { s = { settle: NaN, sRecv: '', sFinal: -1, oi: NaN, oiRef: '', oiRecv: '', vol: NaN }; stats.set(id, s); } return s; };
  let defRows = 0, statRows = 0;

  return {
    definition(v, ix) {
      defRows++;
      const cls = v[ix.instrument_class];
      if (cls !== 'C' && cls !== 'P' && cls !== 'F') return;
      if (v[ix.user_defined_instrument] === 'Y') return;
      const id = v[ix.instrument_id];
      if (v[ix.security_update_action] === 'D') { defs.delete(id); return; }
      const exp = isoSec(v[ix.expiration]);
      const k = num(v[ix.strike_price]);
      defs.set(id, {
        cls, exp, k: cls === 'F' ? null : k,
        sym: v[ix.raw_symbol] || '', under: (v[ix.underlying] || '').trim(), uid: ix.underlying_id != null ? v[ix.underlying_id] : '', asset: v[ix.asset] || ''
      });
    },
    statistic(v, ix) {
      statRows++;
      const type = num(v[ix.stat_type]);
      if (type !== 3 && type !== 9 && type !== 6) return;
      if (num(v[ix.update_action]) === 2) return;
      const id = v[ix.instrument_id], ref = day(v[ix.ts_ref]), recv = v[ix.ts_recv] || '';
      if (type === 3) {
        if (ref && ref !== prevDate) return;
        // stat_flags: 1 = final (not preliminary), 8 = intraday settlement (skip)
        const flags = num(v[ix.stat_flags]) || 0;
        if (flags & 8) return;
        const p = num(v[ix.price]);
        if (!(p > 0) || p > 1e8) return;
        const s = stat(id), fin = flags & 1;
        if (fin > s.sFinal || (fin === s.sFinal && recv >= s.sRecv)) { s.settle = p; s.sRecv = recv; s.sFinal = fin; }
      } else {
        const q = num(v[ix.quantity]);
        if (!(q >= 0) || q > 1e9) return;
        if (ref && ref > prevDate) return;
        const s = stat(id);
        if (type === 6) { if (!ref || ref === prevDate) s.vol = q; return; }
        if (!s.oiRef || ref > s.oiRef || (ref === s.oiRef && recv >= s.oiRecv)) { s.oi = q; s.oiRef = ref || prevDate; s.oiRecv = recv; }
      }
    },
    /** How many options in range have open interest, to tell whether it has been published. */
    coverage() {
      let opts = 0, withOi = 0;
      for (const [id, d] of defs) if (d.cls !== 'F') { opts++; const s = stats.get(id); if (s && s.oi > 0) withOi++; }
      return { defs: defRows, stats: statRows, options: opts, withOi };
    },
    finish() {
      const futures = [];
      for (const [id, d] of defs) {
        if (d.cls !== 'F') continue;
        const s = stats.get(id) || {};
        futures.push({ id, sym: d.sym, exp: d.exp, settle: s.settle, vol: s.vol });
      }
      const live = futures.filter(f => f.settle > 0 && f.exp > opts.asOf);
      if (!live.length) return { error: `No settlement prices for NQ futures on ${prevDate}.` };
      const byVol = live.filter(f => f.vol > 0).sort((a, b) => b.vol - a.vol);
      const front = byVol[0] || live.sort((a, b) => a.exp - b.exp)[0];
      const F = front.settle;
      const futBySym = new Map(live.map(f => [f.sym, f]));
      const futById = new Map(live.map(f => [String(f.id), f]));
      const chain = [];
      for (const [id, d] of defs) {
        if (d.cls === 'F' || !(d.k > 0) || !(d.exp > opts.asOf) || d.exp - opts.asOf > maxDays * 86400) continue;
        const s = stats.get(id);
        if (!s || !(s.oi > 0)) continue;
        const u = futBySym.get(d.under) || (d.uid ? futById.get(String(d.uid)) : null);
        const Fu = u ? u.settle : F;
        if (Math.abs(d.k - Fu) > band * Fu) continue;
        chain.push({ k: d.k, cp: d.cls, exp: d.exp, oi: s.oi, px: s.settle > 0 ? s.settle : null, F: Fu, basis: Fu - F });
      }
      if (!chain.length) return { error: `No open interest found for NQ options on ${prevDate}.` };
      const used = fillVols(chain, F, opts.settleTime, opts.asOf, { r: 0.04 });
      if (!used.length) return { error: 'Could not work out implied volatility from the settlement prices.' };
      const g = computeGex(used, F, { mult: 20, range: 0.06 });
      return Object.assign(g, {
        date: opts.date, prevDate, source: 'databento', front: front.sym,
        futures: live.map(f => ({ sym: f.sym, settle: f.settle })).sort((a, b) => a.settle - b.settle)
      });
    }
  };
}
