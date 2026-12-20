// Price action inside each bar, for playback that moves like a live chart.
//
// Real days use Databento 1-second bars when they are loaded. Otherwise each bar is filled in
// with a generated path that starts at its open, reaches its low and high in a sensible order
// and ends at its close, so the bar always matches history exactly; only the route inside it
// is invented. Also here: the bid/ask quote, fast-market slippage, the queue model for resting
// limit orders and a compact wire format for real 1-second bars. No DOM.

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A stable pseudo-random number in [0, 1) for an integer key (e.g. a timestamp). */
export function noise(key, salt) {
  let h = (Math.imul((key | 0) ^ ((key / 4294967296) | 0), 2654435761) ^ Math.imul(salt | 0, 40503)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const qz = (x, tick) => Math.round(x / tick) * tick;

/**
 * Generated second bars for one bar {t, o, h, l, c, v} lasting `dur` seconds (default 60).
 * Returns column arrays {t, o, h, l, c, v} with one entry per second.
 */
export function syntheticSeconds(bar, tick, dur) {
  const n = Math.max(2, Math.round(dur || 60));
  const { o, h, l, c } = bar, v = Math.max(0, bar.v || 0);
  const rnd = mulberry32((bar.t * 2654435761) ^ 0x9e3779b9);
  const up = c >= o;
  // when the extremes are reached: low then high on an up bar, high then low on a down bar
  const a = 1 + Math.floor(rnd() * Math.max(1, Math.round(n * 0.37)));
  let b = Math.min(n - 1, a + Math.max(2, Math.round(n * 0.1)) + Math.floor(rnd() * Math.max(1, n - a - Math.round(n * 0.1) - 2)));
  if (b <= a) b = Math.min(n - 1, a + 1);
  const A = up ? l : h, B = up ? h : l;
  const anchors = [[0, o], [a, A], [b, B], [n, c]];
  const x = new Float64Array(n + 1);
  const sigma = Math.max(tick, h - l) / Math.sqrt(n) * 0.9;
  for (let k = 0; k < 3; k++) {
    const [s0, v0] = anchors[k], [s1, v1] = anchors[k + 1], len = s1 - s0;
    if (len <= 0) continue;
    const w = new Float64Array(len + 1);
    for (let s = 1; s <= len; s++) {
      const g = Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
      w[s] = w[s - 1] + g;
    }
    for (let s = 0; s <= len; s++) {
      const f = s / len;
      const bridge = (w[s] - f * w[len]) * sigma;
      x[s0 + s] = v0 + (v1 - v0) * f + bridge;
    }
  }
  for (let s = 0; s <= n; s++) x[s] = Math.min(h, Math.max(l, qz(x[s], tick)));
  for (const [s, val] of anchors) x[s] = val;
  const T = new Float64Array(n), O = new Float64Array(n), H = new Float64Array(n), L = new Float64Array(n), Cc = new Float64Array(n), V = new Float64Array(n);
  const wts = new Float64Array(n);
  let wsum = 0;
  for (let s = 0; s < n; s++) {
    const op = x[s], cl = x[s + 1];
    let hi = Math.max(op, cl), lo = Math.min(op, cl);
    const r = rnd();
    if (r < 0.14 && hi + tick <= h) hi += tick;
    else if (r > 0.86 && lo - tick >= l) lo -= tick;
    T[s] = bar.t + s; O[s] = op; H[s] = hi; L[s] = lo; Cc[s] = cl;
    wts[s] = (Math.abs(cl - op) / tick + 0.6) * (0.45 + rnd());
    wsum += wts[s];
  }
  // volume: proportional to movement, whole contracts, same total as the bar
  if (v > 0 && wsum > 0) {
    let used = 0;
    const frac = [];
    for (let s = 0; s < n; s++) {
      const exact = v * wts[s] / wsum, fl = Math.floor(exact);
      V[s] = fl; used += fl; frac.push([exact - fl, s]);
    }
    frac.sort((p, q) => q[0] - p[0]);
    for (let k = 0; k < Math.round(v - used) && k < frac.length; k++) V[frac[k][1]] += 1;
  }
  return { t: T, o: O, h: H, l: L, c: Cc, v: V };
}

/** Real second bars inside [t, t + dur) from sorted columns, or null when there are none. */
export function realSeconds(src, t, dur) {
  if (!src || !src.t || !src.t.length) return null;
  const T = src.t, end = t + (dur || 60);
  let lo = 0, hi = T.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] < t) lo = m + 1; else hi = m; }
  let j = lo;
  while (j < T.length && T[j] < end) j++;
  if (j === lo) return null;
  const pick = k => Float64Array.from(src[k].slice(lo, j));
  return { t: pick('t'), o: pick('o'), h: pick('h'), l: pick('l'), c: pick('c'), v: pick('v') };
}

/**
 * Split one second (or any bar) into the moves a live chart would show:
 * open → first extreme → second extreme → close. Up bars visit the low first.
 */
export function microSteps(o, h, l, c) {
  const pts = c >= o ? [o, l, h, c] : [o, h, l, c];
  const out = [];
  for (let k = 0; k < 3; k++) {
    const a = pts[k], z = pts[k + 1];
    if (a === z && out.length) continue;
    out.push({ o: a, h: Math.max(a, z), l: Math.min(a, z), c: z });
  }
  return out.length ? out : [{ o, h, l, c }];
}

// ------------------------------------------------------------------ bid / ask
/** How fast the market is moving: range in ticks per square root of a second. */
export function fastness(rangeTicks, durSec) {
  return rangeTicks / Math.sqrt(Math.max(1 / 16, durSec || 60));
}

/** Spread in ticks: one tick most of the time, wider when the market is thin or moving fast. */
export function spreadTicks(key, f, etMin) {
  const r = noise(key, 7);
  if (f >= 12 && r < 0.5) return 3;
  if (f >= 6 && r < 0.6) return 2;
  const thin = (etMin >= 1020 && etMin < 1200) || etMin < 180;
  const rth = etMin >= 570 && etMin < 960;
  const p2 = thin ? 0.12 : rth ? 0.02 : 0.06;
  return noise(key, 11) < p2 ? 2 : 1;
}

/**
 * Tracks the inside market. Trades print at the ask when price ticks up and at the bid when it
 * ticks down, so the quote sits around the last trade the way it does on a real feed.
 */
export function createQuoter(tick) {
  let side = 1, prev = null;
  const q = { bid: null, ask: null, last: null, spread: 1, side: 1 };
  return {
    reset(px) { prev = px; side = 1; q.last = px; q.ask = px; q.bid = px - tick; q.spread = 1; q.side = 1; return q; },
    update(px, key, f, etMin) {
      if (prev != null) { if (px > prev) side = 1; else if (px < prev) side = -1; }
      prev = px;
      const sp = spreadTicks(key, f || 0, etMin == null ? 600 : etMin);
      q.last = px; q.spread = sp; q.side = side;
      if (side === 1) { q.ask = px; q.bid = px - sp * tick; } else { q.bid = px; q.ask = px + sp * tick; }
      return q;
    },
    get: () => q
  };
}

/** Extra ticks of slippage for market and stop orders when the market is moving fast. */
export function fastSlipTicks(f) {
  return f >= 14 ? 2 : f >= 7 ? 1 : 0;
}

/** Contracts estimated to be ahead of a new resting limit order at its price. */
export function queueAhead(code, key) {
  const r = noise(key, 23);
  return code === 'NQ' ? Math.round(6 + r * 16) : Math.round(20 + r * 70);
}

/** Volume a bar traded at one price, assuming it spread evenly over the prices it covered. */
export function volumeAt(bar, price, tick) {
  if (!(price >= bar.l - 1e-9 && price <= bar.h + 1e-9)) return 0;
  const levels = Math.round((bar.h - bar.l) / tick) + 1;
  return (bar.v || 0) / Math.max(1, levels);
}

// ---------------------------------------------------- wire format (1s bars)
/** Compact columns for real 1-second bars: whole seconds and whole ticks, mostly small numbers. */
export function encodeSeconds(bars, tick) {
  const n = bars.t.length, w = { t0: n ? bars.t[0] : 0, tick, n, dt: [], o: [], c: [], hi: [], lo: [], v: [] };
  let pt = w.t0, pc = null;
  for (let i = 0; i < n; i++) {
    const o = bars.o[i], c = bars.c[i];
    w.dt.push(Math.round(bars.t[i] - pt)); pt = bars.t[i];
    w.o.push(pc == null ? Math.round(o / tick) : Math.round((o - pc) / tick));
    w.c.push(Math.round((c - o) / tick));
    w.hi.push(Math.round((bars.h[i] - Math.max(o, c)) / tick));
    w.lo.push(Math.round((Math.min(o, c) - bars.l[i]) / tick));
    w.v.push(Math.round(bars.v[i] || 0));
    pc = c;
  }
  return w;
}
export function decodeSeconds(w) {
  const n = w.n || (w.dt ? w.dt.length : 0), tick = w.tick;
  const out = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
  let t = w.t0, pc = null;
  for (let i = 0; i < n; i++) {
    t += w.dt[i];
    const o = pc == null ? w.o[i] * tick : pc + w.o[i] * tick;
    const c = o + w.c[i] * tick;
    out.t[i] = t; out.o[i] = o; out.c[i] = c;
    out.h[i] = Math.max(o, c) + w.hi[i] * tick; out.l[i] = Math.min(o, c) - w.lo[i] * tick;
    out.v[i] = w.v[i];
    pc = c;
  }
  return out;
}
