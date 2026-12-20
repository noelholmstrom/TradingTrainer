// Evaluation ("funded account") rules for the practice account. Pure functions, no DOM.
//
// Each replay session counts as one trading day of the evaluation. The account carries its
// balance from day to day and fails the moment equity touches the liquidation level, the way
// prop-firm evaluations do. The presets are generic examples, not any firm's current rules.

export const PROP_PRESETS = {
  practice: { name: 'Practice account', balance: 50000, rules: false },
  eval50eod: {
    name: '50K evaluation · end-of-day drawdown', balance: 50000, rules: true,
    target: 3000, maxLoss: 2000, trail: 'eod', lockAtStart: true, dailyLoss: 1000, dailyAction: 'day',
    maxContracts: { NQ: 5, MNQ: 50 }, minDays: 2, consistency: 0
  },
  eval50intra: {
    name: '50K evaluation · intraday trailing drawdown', balance: 50000, rules: true,
    target: 3000, maxLoss: 2500, trail: 'intraday', lockAtStart: true, dailyLoss: 0, dailyAction: 'day',
    maxContracts: { NQ: 10, MNQ: 100 }, minDays: 1, consistency: 0
  },
  eval100eod: {
    name: '100K evaluation · end-of-day drawdown', balance: 100000, rules: true,
    target: 6000, maxLoss: 3000, trail: 'eod', lockAtStart: true, dailyLoss: 2000, dailyAction: 'day',
    maxContracts: { NQ: 10, MNQ: 100 }, minDays: 2, consistency: 0
  },
  eval150eod: {
    name: '150K evaluation · end-of-day drawdown', balance: 150000, rules: true,
    target: 9000, maxLoss: 4500, trail: 'eod', lockAtStart: true, dailyLoss: 3000, dailyAction: 'day',
    maxContracts: { NQ: 15, MNQ: 150 }, minDays: 2, consistency: 0
  },
  funded50: {
    name: '50K funded · static drawdown', balance: 50000, rules: true,
    target: 0, maxLoss: 2000, trail: 'static', lockAtStart: false, dailyLoss: 1000, dailyAction: 'day',
    maxContracts: { NQ: 5, MNQ: 50 }, minDays: 0, consistency: 0
  }
};

const clone = o => JSON.parse(JSON.stringify(o));

/** A fresh account from a preset key or a rules object. */
export function createAccount(rulesOrKey, now) {
  const r = clone(typeof rulesOrKey === 'string' ? (PROP_PRESETS[rulesOrKey] || PROP_PRESETS.practice) : rulesOrKey);
  r.key = typeof rulesOrKey === 'string' ? rulesOrKey : (r.key || 'custom');
  const a = {
    rules: r, start: r.balance, balance: r.balance, peak: r.balance,
    floor: r.rules ? r.balance - r.maxLoss : -Infinity,
    status: 'active', failReason: null, failedAt: null, passedAt: null,
    days: [], day: null, createdAt: now || Date.now()
  };
  return a;
}

/** Begin a trading day (one replay session). */
export function startDay(a, date) {
  a.day = { date, startBalance: a.balance, peakEquity: a.balance, lowEquity: a.balance, locked: a.status !== 'active', lockReason: a.status === 'failed' ? 'failed' : a.status === 'passed' ? 'passed' : null, breach: null };
  return a.day;
}

/** The liquidation level after a new equity or balance high. */
function trailFloor(a, high) {
  const r = a.rules;
  let f = high - r.maxLoss;
  if (r.lockAtStart) f = Math.min(f, a.start);
  return Math.max(a.floor, f);
}

/**
 * Check the rules against current equity (balance + open P&L). Call on every price update.
 * Returns null, or {kind: 'fail' | 'daily', reason} the first time a rule is broken.
 */
export function onEquity(a, equity, time) {
  const r = a.rules, d = a.day;
  if (!r.rules || !d || a.status !== 'active') return null;
  if (equity > d.peakEquity) d.peakEquity = equity;
  if (equity < d.lowEquity) d.lowEquity = equity;
  if (r.trail === 'intraday' && equity > a.peak) { a.peak = equity; a.floor = trailFloor(a, equity); }
  if (equity <= a.floor + 1e-9) {
    a.status = 'failed'; a.failedAt = time || null;
    a.failReason = `Equity reached the ${r.trail === 'static' ? '' : 'trailing '}drawdown limit of ${money(a.floor)}.`;
    d.locked = true; d.lockReason = 'failed'; d.breach = 'fail';
    return { kind: 'fail', reason: a.failReason };
  }
  if (r.dailyLoss > 0 && !d.locked && equity - d.startBalance <= -r.dailyLoss + 1e-9) {
    d.locked = true; d.lockReason = 'daily'; d.breach = 'daily';
    if (r.dailyAction === 'fail') {
      a.status = 'failed'; a.failedAt = time || null;
      a.failReason = `Daily loss limit of ${money(r.dailyLoss)} hit.`;
      return { kind: 'fail', reason: a.failReason };
    }
    return { kind: 'daily', reason: `Daily loss limit of ${money(r.dailyLoss)} hit. Trading is closed for the rest of this session.` };
  }
  return null;
}

/** Whether a new order can be sent: the account must be active and the day open, within size. */
export function canTrade(a, code, resultingQty) {
  const r = a.rules, d = a.day;
  if (!r.rules) return { ok: true };
  if (a.status === 'failed') return { ok: false, error: 'This evaluation has failed. Start a new account under Account.' };
  if (a.status === 'passed') return { ok: false, error: 'You passed this evaluation. Start a new account to keep practising under rules.' };
  if (d && d.locked) return { ok: false, error: 'The daily loss limit was hit. Trading is closed until the next session.' };
  const max = r.maxContracts ? r.maxContracts[code] : 0;
  if (max && resultingQty > max) return { ok: false, error: `The account allows at most ${max} ${code} contracts.` };
  return { ok: true };
}

/** Close the trading day with the session's realized result. */
export function endDay(a, sessionNet, time) {
  const r = a.rules, d = a.day;
  if (!d) return null;
  a.balance = d.startBalance + sessionNet;
  const rec = { date: d.date, pnl: sessionNet, balance: a.balance, peakEquity: d.peakEquity, lowEquity: d.lowEquity, breach: d.breach };
  a.days.push(rec);
  a.day = null;
  if (!r.rules) return rec;
  if (a.status === 'active') {
    if (r.trail === 'eod' && a.balance > a.peak) { a.peak = a.balance; a.floor = trailFloor(a, a.balance); }
    if (r.trail === 'static') a.floor = a.start - r.maxLoss;
    if (a.balance <= a.floor + 1e-9) {
      a.status = 'failed'; a.failedAt = time || null; a.failReason = `Balance closed at the drawdown limit of ${money(a.floor)}.`;
    } else if (r.target > 0 && a.balance - a.start >= r.target && tradingDays(a) >= (r.minDays || 0) && consistencyOk(a)) {
      a.status = 'passed'; a.passedAt = time || null;
    }
  }
  return rec;
}

export function tradingDays(a) { return a.days.length; }
export function consistencyOk(a) {
  const c = a.rules.consistency;
  if (!c) return true;
  const total = a.balance - a.start;
  if (total <= 0) return false;
  const best = Math.max(0, ...a.days.map(d => d.pnl));
  return best <= total * c / 100 + 1e-9;
}

/** Everything the account panel shows, at the current equity. */
export function summary(a, equity) {
  const r = a.rules, d = a.day;
  const eq = equity == null ? a.balance : equity;
  const out = {
    name: r.name, rules: !!r.rules, status: a.status, failReason: a.failReason,
    start: a.start, balance: a.balance, equity: eq, profit: eq - a.start,
    days: a.days.length, minDays: r.minDays || 0
  };
  if (!r.rules) return out;
  // a trailing floor that would move up if equity made a new high right now
  const liveFloor = r.trail === 'intraday' && eq > a.peak ? trailFloor(a, eq) : a.floor;
  out.floor = liveFloor;
  out.toFloor = eq - liveFloor;
  out.target = r.target;
  out.targetLeft = r.target > 0 ? Math.max(0, a.start + r.target - eq) : null;
  out.targetPct = r.target > 0 ? Math.max(0, Math.min(1, (eq - a.start) / r.target)) : null;
  out.maxLoss = r.maxLoss;
  out.drawdownUsedPct = Math.max(0, Math.min(1, 1 - (eq - liveFloor) / r.maxLoss));
  if (r.dailyLoss > 0) {
    const dayPnl = d ? eq - d.startBalance : 0;
    out.dailyLoss = r.dailyLoss;
    out.dailyLeft = Math.max(0, r.dailyLoss + dayPnl);
    out.dailyUsedPct = Math.max(0, Math.min(1, -dayPnl / r.dailyLoss));
  }
  out.maxContracts = r.maxContracts;
  out.locked = !!(d && d.locked);
  out.consistency = r.consistency || 0;
  return out;
}

function money(x) {
  const s = Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (x < 0 ? '−$' : '$') + s;
}
