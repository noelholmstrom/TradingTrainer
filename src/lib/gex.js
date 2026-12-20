// Gamma exposure (GEX) levels from options open interest. Pure math, no DOM.
//
// Every option gets a Black-76 gamma from the futures price, its strike, the time left to
// expiry and the implied volatility backed out of its settlement price. Exposure in dollars per
// 1% move is gamma × open interest × multiplier × F² × 0.01, counted positive for calls and
// negative for puts (the usual assumption that dealers are long the calls customers sell and
// short the puts customers buy). From the per-strike totals come the levels traders watch:
// the call wall, the put wall, the zero-gamma flip and the largest positive and negative strikes.

const SQRT2PI = Math.sqrt(2 * Math.PI);
export const YEAR = 365 * 86400;

export function normPdf(x) { return Math.exp(-0.5 * x * x) / SQRT2PI; }
/** Standard normal CDF (erfc approximation from Numerical Recipes, accurate to about 1e-7). */
export function normCdf(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 +
    t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? 1 - 0.5 * r : 0.5 * r;
}

/** Black-76 price of a European option on a future. */
export function black76(F, K, T, r, s, call) {
  const df = Math.exp(-r * T);
  if (!(T > 0) || !(s > 0)) return df * Math.max(0, call ? F - K : K - F);
  const v = s * Math.sqrt(T), d1 = (Math.log(F / K) + 0.5 * v * v) / v, d2 = d1 - v;
  return call ? df * (F * normCdf(d1) - K * normCdf(d2)) : df * (K * normCdf(-d2) - F * normCdf(-d1));
}

/** Black-76 gamma (per point of the future). */
export function gamma76(F, K, T, r, s) {
  if (!(T > 0) || !(s > 0) || !(F > 0) || !(K > 0)) return 0;
  const v = s * Math.sqrt(T), d1 = (Math.log(F / K) + 0.5 * v * v) / v;
  return Math.exp(-r * T) * normPdf(d1) / (F * v);
}

/** Implied volatility from a price by bisection; null when the price is below intrinsic value. */
export function impliedVol(price, F, K, T, r, call) {
  if (!(price > 0) || !(T > 0)) return null;
  const intrinsic = Math.exp(-r * T) * Math.max(0, call ? F - K : K - F);
  if (price <= intrinsic + 1e-9) return null;
  let lo = 0.005, hi = 5;
  if (black76(F, K, T, r, hi, call) < price) return null;
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi);
    if (black76(F, K, T, r, mid, call) < price) lo = mid; else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return 0.5 * (lo + hi);
}

/**
 * Fill each option's iv: from the option's own iv if given, else backed out of its settlement
 * price (as of ivTime, with its own underlying price o.F when given), else borrowed from the
 * nearest strike of the same expiry that has one. Sets o.T, the years left at gammaTime.
 * opts: {r}. Each option: {k, cp: 'C'|'P', exp (UTC seconds), oi, iv?, px?, F?, basis?}
 */
export function fillVols(options, F, ivTime, gammaTime, opts) {
  const r = (opts && opts.r) || 0.04;
  const fOf = o => (o.F != null ? o.F : F + (o.basis || 0));
  const byExp = new Map();
  for (const o of options) {
    o.T = Math.max(1800, o.exp - gammaTime) / YEAR;
    const Tiv = Math.max(1800, o.exp - ivTime) / YEAR;
    if (!(o.iv > 0) && o.px > 0) o.iv = impliedVol(o.px, fOf(o), o.k, Tiv, r, o.cp === 'C');
    if (!(o.iv > 0)) o.iv = null;
    if (!byExp.has(o.exp)) byExp.set(o.exp, []);
    byExp.get(o.exp).push(o);
  }
  for (const list of byExp.values()) {
    // out-of-the-money options carry the cleaner vol at each strike
    const known = list.filter(o => o.iv && ((o.cp === 'C') === (o.k >= fOf(o)))).sort((a, b) => a.k - b.k);
    const pool = known.length ? known : list.filter(o => o.iv).sort((a, b) => a.k - b.k);
    for (const o of list) {
      if (o.iv) continue;
      if (!pool.length) continue;
      let lo = 0, hi = pool.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (pool[m].k < o.k) lo = m + 1; else hi = m; }
      const a = pool[Math.max(0, lo - 1)], b = pool[lo];
      o.iv = Math.abs(a.k - o.k) <= Math.abs(b.k - o.k) ? a.iv : b.iv;
    }
  }
  return options.filter(o => o.iv > 0 && o.oi > 0);
}

/** Total exposure ($ per 1% move) if the future were at S, with vols held at each strike. */
function totalAt(options, S, r, mult) {
  let g = 0;
  for (const o of options) {
    const s = S + (o.basis || 0);
    const gm = gamma76(s, o.k, o.T, r, o.iv) * o.oi * mult * s * s * 0.01;
    g += o.cp === 'C' ? gm : -gm;
  }
  return g;
}

/**
 * Levels from a chain. F is the chart contract's reference price (the prior settlement).
 * opts: {r, mult (20 for NQ), range (fraction around F for the profile and the flip search)}.
 * Options may carry basis = (their underlying future − the chart contract) to line strikes up.
 */
export function computeGex(options, F, opts) {
  const r = (opts && opts.r) || 0.04, mult = (opts && opts.mult) || 20, range = (opts && opts.range) || 0.06;
  const strikes = new Map();
  let net = 0, callTot = 0, putTot = 0, oi = 0;
  const exps = new Set();
  for (const o of options) {
    const s = F + (o.basis || 0);
    const gm = gamma76(s, o.k, o.T, r, o.iv) * o.oi * mult * s * s * 0.01;
    const K = o.k - (o.basis || 0); // the strike in chart prices
    let row = strikes.get(K);
    if (!row) { row = { k: K, call: 0, put: 0 }; strikes.set(K, row); }
    if (o.cp === 'C') { row.call += gm; callTot += gm; } else { row.put -= gm; putTot -= gm; }
    oi += o.oi; exps.add(o.exp);
  }
  net = callTot + putTot;
  const rows = [...strikes.values()].sort((a, b) => a.k - b.k);
  const near = rows.filter(x => Math.abs(x.k - F) <= F * range);
  let callWall = null, putWall = null;
  for (const x of near) {
    if (x.call > 0 && (!callWall || x.call > callWall.call)) callWall = x;
    if (x.put < 0 && (!putWall || x.put < putWall.put)) putWall = x;
  }
  // gamma flip: where total exposure changes sign, nearest to the reference price
  let zero = null;
  const steps = 120, lo = F * (1 - range), hi = F * (1 + range);
  let prevS = lo, prevG = totalAt(options, lo, r, mult);
  for (let i = 1; i <= steps; i++) {
    const S = lo + (hi - lo) * i / steps, G = totalAt(options, S, r, mult);
    if ((prevG < 0) !== (G < 0)) {
      const x = prevS + (S - prevS) * (Math.abs(prevG) / (Math.abs(prevG) + Math.abs(G) || 1));
      if (zero == null || Math.abs(x - F) < Math.abs(zero - F)) zero = x;
    }
    prevS = S; prevG = G;
  }
  const byNet = near.map(x => ({ k: x.k, net: x.call + x.put })).filter(x => x.net !== 0);
  const pos = byNet.filter(x => x.net > 0).sort((a, b) => b.net - a.net).slice(0, 3);
  const neg = byNet.filter(x => x.net < 0).sort((a, b) => a.net - b.net).slice(0, 3);
  const levels = [];
  if (callWall) levels.push({ kind: 'call', price: callWall.k, gex: callWall.call });
  if (putWall) levels.push({ kind: 'put', price: putWall.k, gex: putWall.put });
  if (zero != null) levels.push({ kind: 'zero', price: Math.round(zero * 4) / 4, gex: 0 });
  for (const x of pos) if (!levels.some(l => l.price === x.k)) levels.push({ kind: 'pos', price: x.k, gex: x.net });
  for (const x of neg) if (!levels.some(l => l.price === x.k)) levels.push({ kind: 'neg', price: x.k, gex: x.net });
  return {
    ref: F, net, call: callTot, put: putTot, oi, expiries: exps.size, options: options.length,
    callWall: callWall ? callWall.k : null, putWall: putWall ? putWall.k : null,
    zeroGamma: zero != null ? Math.round(zero * 4) / 4 : null,
    levels,
    profile: near.map(x => [x.k, Math.round(x.call), Math.round(x.put)])
  };
}

// ------------------------------------------------------- generated chains
function hash(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const DAY = 86400;
const ymd = sec => new Date(sec * 1000).toISOString().slice(0, 10);

/**
 * A made-up but plausible NQ options chain for the practice days: daily and weekly expiries,
 * month-end and quarterly ones, calls stacked above the price and puts below, extra open
 * interest at round strikes and a normal put skew. Deterministic for a date.
 * F: the prior session's close. dayStart: UTC seconds of 09:30 ET on the replay day.
 */
export function syntheticChain(date, F, dayStart) {
  const R = rng(hash('gex:' + date));
  const atm = 0.16 + R() * 0.12;
  const exps = [];
  const close = dayStart + 6.5 * 3600;
  for (let i = 0; i < 40 && exps.length < 12; i++) {
    const t = close + i * DAY, d = new Date(t * 1000), wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const dom = d.getUTCDate(), m = d.getUTCMonth();
    const last = new Date(Date.UTC(d.getUTCFullYear(), m + 1, 0)).getUTCDate();
    const thirdFri = wd === 5 && dom >= 15 && dom <= 21;
    const quarterly = thirdFri && m % 3 === 2;
    const eom = dom >= last - 2 && (wd === 5 || dom === last || (dom === last - 1 && new Date(Date.UTC(d.getUTCFullYear(), m, last)).getUTCDay() === 6) || (dom === last - 2 && new Date(Date.UTC(d.getUTCFullYear(), m, last)).getUTCDay() === 0));
    const days = Math.round((t - dayStart) / DAY);
    if (days <= 5 || wd === 5 || eom || quarterly) exps.push({ t, days, w: quarterly ? 3.2 : eom ? 1.8 : wd === 5 ? 1.3 : 0.7 });
  }
  const out = [];
  const step = 25;
  const k0 = Math.round(F * 0.92 / step) * step, k1 = Math.round(F * 1.08 / step) * step;
  // a few strikes where big positions sit today, and whether puts or calls dominate
  const hot = [];
  for (let i = 0; i < 4; i++) {
    const call = R() < 0.5;
    hot.push({ k: Math.round(F * (1 + (call ? 1 : -1) * (0.002 + R() * 0.014)) / 25) * 25, cp: call ? 'C' : 'P', x: 2.5 + R() * 4 });
  }
  const regime = R() < 0.3 ? 1.8 : 1;
  for (const e of exps) {
    const T = Math.max(1, e.days) / 365;
    const spread = F * atm * Math.sqrt(T) * 0.8 + F * 0.002;
    const callC = F + spread * (0.4 + R() * 0.6), putC = F - spread * (0.8 + R() * 0.8);
    const putW = 0.75 + R() * 0.55;
    for (let k = k0; k <= k1; k += step) {
      const round = k % 1000 === 0 ? 3 : k % 500 === 0 ? 2.2 : k % 250 === 0 ? 1.5 : k % 100 === 0 ? 1.2 : 1;
      const lm = Math.log(k / F);
      const iv = Math.min(0.9, Math.max(0.07, atm * (1 - 1.6 * lm + 4 * lm * lm) * (1 + 0.15 / Math.sqrt(e.days + 1))));
      const base = 900 * e.w * round;
      const cOi = base * Math.exp(-0.5 * ((k - callC) / (spread * 1.1)) ** 2) * (0.4 + R() * 1.2);
      const pOi = base * putW * Math.exp(-0.5 * ((k - putC) / (spread * 1.3)) ** 2) * (0.4 + R() * 1.2);
      const boost = cp => hot.reduce((m, h) => (h.k === k && h.cp === cp ? m * h.x : m), 1);
      const c = cOi * boost('C'), p = pOi * boost('P') * regime;
      if (c >= 5) out.push({ k, cp: 'C', exp: e.t, oi: Math.round(c), iv });
      if (p >= 5) out.push({ k, cp: 'P', exp: e.t, oi: Math.round(p), iv });
    }
  }
  return out;
}

/** GEX levels for a practice day (generated chain). */
export function sampleGex(date, F, dayStart) {
  const chain = fillVols(syntheticChain(date, F, dayStart), F, dayStart, dayStart, { r: 0.04 });
  const g = computeGex(chain, F, { mult: 20, range: 0.06 });
  return Object.assign(g, { date, source: 'sample', asOf: ymd(dayStart) });
}
