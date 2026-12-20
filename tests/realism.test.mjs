// Tests for tick playback, the bid/ask fill model, evaluation rules and GEX levels.
//   node tests/realism.test.mjs
import E from '../src/lib/engine.js';
import * as T from '../src/lib/ticks.js';
import * as P from '../src/lib/prop.js';
import * as G from '../src/lib/gex.js';
import { createGexCollector } from '../src/lib/gexData.js';
import { createCsvReader } from '../src/lib/databento.js';

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) pass++; else { fail++; console.log('FAIL', name); } }
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-9 : eps);

// ------------------------------------------------------------ second paths
{
  const bar = { t: 1716213600, o: 18700, h: 18712.5, l: 18695.25, c: 18709, v: 457 };
  const s = T.syntheticSeconds(bar, 0.25, 60);
  ok(s.t.length === 60 && s.t[0] === bar.t && s.t[59] === bar.t + 59, 'sixty seconds, one per second');
  ok(s.o[0] === bar.o && s.c[59] === bar.c, 'starts at the open, ends at the close');
  ok(Math.max(...s.h) === bar.h && Math.min(...s.l) === bar.l, 'reaches the high and the low exactly');
  ok([...s.h, ...s.l, ...s.o, ...s.c].every(x => x >= bar.l && x <= bar.h && near(x * 4, Math.round(x * 4))), 'stays inside the bar, on ticks');
  let cont = true;
  for (let i = 1; i < 60; i++) if (s.o[i] !== s.c[i - 1]) cont = false;
  ok(cont, 'each second opens where the last closed');
  ok(s.v.reduce((a, b) => a + b, 0) === bar.v, 'volume adds up to the bar');
  ok([...Array(60).keys()].every(i => s.h[i] >= Math.max(s.o[i], s.c[i]) && s.l[i] <= Math.min(s.o[i], s.c[i])), 'second bars are well formed');
  const s2 = T.syntheticSeconds(bar, 0.25, 60);
  ok(s2.c.every((x, i) => x === s.c[i]), 'the same bar always gets the same path');
  const up = T.syntheticSeconds({ t: 60, o: 100, h: 110, l: 99, c: 109, v: 10 }, 0.25, 60);
  const iLow = up.l.indexOf(99), iHigh = up.h.indexOf(110);
  ok(iLow >= 0 && iHigh >= 0 && iLow < iHigh, 'an up bar makes its low before its high');
  const flat = T.syntheticSeconds({ t: 0, o: 100, h: 100, l: 100, c: 100, v: 0 }, 0.25, 60);
  ok(flat.c.every(x => x === 100), 'a flat bar stays flat');
  const tf = T.syntheticSeconds({ t: 0, o: 100, h: 101, l: 99, c: 100.5, v: 30 }, 0.25, 300);
  ok(tf.t.length === 300 && tf.c[299] === 100.5, 'works for longer bars too');
}
{
  const steps = T.microSteps(100, 102, 99.5, 101);
  ok(steps.length === 3 && steps[0].c === 99.5 && steps[1].c === 102 && steps[2].c === 101, 'micro steps: open, low, high, close for an up second');
  const down = T.microSteps(100, 100.5, 98, 98.25);
  ok(down[0].c === 100.5 && down[1].c === 98 && down[2].c === 98.25, 'micro steps: high first on a down second');
  ok(T.microSteps(100, 100, 100, 100).length === 1, 'a flat second is one step');
}
{
  const src = { t: [10, 11, 13, 70], o: [1, 2, 3, 4], h: [1, 2, 3, 4], l: [1, 2, 3, 4], c: [1, 2, 3, 4], v: [1, 1, 1, 1] };
  const r = T.realSeconds(src, 0, 60);
  ok(r && r.t.length === 3 && r.t[2] === 13, 'real seconds are cut to the minute');
  ok(T.realSeconds(src, 120, 60) === null, 'no real seconds outside the data');
  const w = T.encodeSeconds({ t: [100, 101, 105], o: [18700, 18700.5, 18699], h: [18701, 18701, 18699.5], l: [18699.75, 18700, 18698], c: [18700.5, 18700.25, 18699.25], v: [12, 3, 40] }, 0.25);
  const d = T.decodeSeconds(JSON.parse(JSON.stringify(w)));
  ok([...d.t].join() === '100,101,105' && [...d.c].join() === '18700.5,18700.25,18699.25' && [...d.h].join() === '18701,18701,18699.5' && [...d.l].join() === '18699.75,18700,18698' && [...d.v].join() === '12,3,40', 'second bars survive the compact format');
}

// ------------------------------------------------------------ bid / ask fills
const MNQ = E.INSTRUMENTS.MNQ, NQ = E.INSTRUMENTS.NQ;
const bar = (t, o, h, l, c, v, idx, dur) => ({ t, o, h, l, c, v: v == null ? 0 : v, idx: idx || 0, dur: dur || 1 });
{
  const b = E.createBroker(MNQ, { quotes: true });
  E.bMark(b, 100, 0, 0);
  let q = E.bQuote(b);
  ok(q.ask === 100 && q.bid === 99.75, 'after a mark the ask is the last trade and the bid a tick under');
  let r = E.bPlace(b, { side: 1, type: 'market', qty: 1 });
  ok(r.ok && r.fill.price === 100, 'a market buy pays the ask');
  E.bOnBar(b, bar(1, 100, 100, 99, 99, 5, 0, 1));
  q = E.bQuote(b);
  ok(q.bid === 99 && q.ask > 99, 'when price ticks down the trade is on the bid');
  r = E.bPlace(b, { side: -1, type: 'market', qty: 1 });
  ok(r.fill.price === 99, 'a market sell hits the bid');
  ok(b.trades.length === 1 && near(b.trades[0].points, -1), 'round trip cost the move');
}
{
  // queue: touching the price is not enough when there is size ahead
  const b = E.createBroker(NQ, { quotes: true, fillMode: 'queue' });
  E.bMark(b, 100, 0, 0);
  const r = E.bPlace(b, { side: 1, type: 'limit', qty: 1, price: 99 });
  ok(r.ok && r.order.queue >= 6, 'a resting limit joins the back of the queue');
  E.bOnBar(b, bar(1, 100, 100, 99, 99.5, 2, 0, 1)); // trades 2 lots across 5 prices, touches 99
  ok(b.orders.length === 1 && !b.pos, 'a touch with little volume does not fill');
  E.bOnBar(b, bar(2, 99.5, 99.5, 98.75, 99, 3, 0, 1)); // trades through
  ok(!b.orders.length && b.pos && b.pos.avg === 99, 'a trade through the price fills at the limit');
}
{
  const b = E.createBroker(NQ, { quotes: true, fillMode: 'queue' });
  E.bMark(b, 100, 0, 0);
  const r = E.bPlace(b, { side: 1, type: 'limit', qty: 1, price: 99 });
  const need = r.order.queue;
  // heavy volume at 99 without trading through: the queue gets worked off
  for (let i = 0; i < 40 && b.orders.length; i++) E.bOnBar(b, bar(1 + i, 99.25, 99.25, 99, 99.25, need, 0, 1));
  ok(b.pos && b.pos.avg === 99, 'volume at the price works the queue off and fills');
}
{
  const touch = E.createBroker(NQ, { quotes: true, fillMode: 'touch' });
  E.bMark(touch, 100, 0, 0);
  E.bPlace(touch, { side: 1, type: 'limit', qty: 1, price: 99 });
  E.bOnBar(touch, bar(1, 100, 100, 99, 99.5, 1, 0, 1));
  ok(touch.pos && touch.pos.avg === 99, 'touch mode fills on the first trade at the price');
  const thr = E.createBroker(NQ, { quotes: true, fillMode: 'through' });
  E.bMark(thr, 100, 0, 0);
  E.bPlace(thr, { side: 1, type: 'limit', qty: 1, price: 99 });
  E.bOnBar(thr, bar(1, 100, 100, 99, 99.5, 1000, 0, 1));
  ok(!thr.pos, 'through mode ignores touches, however busy');
}
{
  // stops: fill at the trigger or worse, never better
  let worse = 0, total = 0;
  for (let k = 0; k < 200; k++) {
    const b = E.createBroker(NQ, { quotes: true });
    E.bMark(b, 100, k * 10, 0);
    E.bPlace(b, { side: 1, type: 'market', qty: 1, sl: 2 });
    E.bOnBar(b, bar(k * 10 + 1, 100, 100, 97.5, 97.75, 20, 0, 60));
    const t = b.trades[0];
    if (t) { total++; if (t.exit < 98) worse++; if (t.exit > 98) worse = -9999; }
  }
  ok(total === 200, 'every stop is hit');
  ok(worse > 10 && worse < 120, 'some stops slip a tick, most fill at the stop');
  const fast = E.createBroker(NQ, { quotes: true });
  E.bMark(fast, 100, 0, 0);
  E.bPlace(fast, { side: 1, type: 'market', qty: 1, sl: 2 });
  E.bOnBar(fast, bar(1, 100, 100, 93, 93.5, 400, 0, 1)); // 28 ticks in one second
  ok(fast.trades[0].exit <= 97.5, 'a stop in a fast market slips more');
  const gap = E.createBroker(NQ, { quotes: true });
  E.bMark(gap, 100, 0, 0);
  E.bPlace(gap, { side: 1, type: 'market', qty: 1, sl: 2 });
  E.bOnBar(gap, bar(60, 95, 96, 94.5, 95.5, 10, 0, 60));
  ok(gap.trades[0].exit <= 95, 'a gap through the stop fills at the open or worse');
  const ex = E.createBroker(NQ, { quotes: true, extraSlip: 2 });
  E.bMark(ex, 100, 0, 0);
  ok(E.bPlace(ex, { side: 1, type: 'market', qty: 1 }).fill.price === 100.5, 'extra slippage setting adds ticks');
  const big = E.createBroker(MNQ, { quotes: true });
  E.bMark(big, 100, 0, 0);
  ok(E.bPlace(big, { side: 1, type: 'market', qty: 120 }).fill.price > 100, 'a large market order walks the book');
}
{
  const b = E.createBroker(NQ, { quotes: true });
  E.bMark(b, 100, 0, 0);
  const r = E.bPlace(b, { side: 1, type: 'limit', qty: 1, price: 101 });
  ok(r.ok && r.marketable && r.fill.price === 100, 'a marketable buy limit fills at the ask, not the limit');
  ok(!E.bPlace(b, { side: 1, type: 'stop', qty: 1, price: 99 }).ok, 'stops are still checked against the market');
  const tp = E.createBroker(NQ, { quotes: true, fillMode: 'queue' });
  E.bMark(tp, 100, 0, 0);
  E.bPlace(tp, { side: 1, type: 'market', qty: 1, tp: 2 });
  ok(tp.pos.tp === 102 && tp.pos.tpQueue > 0, 'a target is a resting limit with a queue');
  E.bOnBar(tp, bar(1, 100, 102, 100, 101.5, 2, 0, 1));
  ok(tp.pos, 'a target touched with little volume is not filled');
  E.bOnBar(tp, bar(2, 101.5, 102.25, 101.5, 102, 2, 0, 1));
  ok(!tp.pos && tp.trades[0].exit === 102, 'a target traded through fills at the target');
}
{
  // the legacy model is unchanged without quotes
  const b = E.createBroker(MNQ, { slippageTicks: 1 });
  E.bMark(b, 100, 0, 0);
  ok(E.bPlace(b, { side: 1, type: 'market', qty: 1 }).fill.price === 100.25, 'without quotes a market buy is last plus slippage');
  ok(E.bQuote(b).bid === 100 && E.bQuote(b).ask === 100, 'without quotes bid and ask are the last price');
}
{
  // a minute replayed second by second ends in the same place as the minute bar
  const minute = { t: 1716213600, o: 18700, h: 18712.5, l: 18695.25, c: 18709, v: 457 };
  const secs = T.syntheticSeconds(minute, 0.25, 60);
  const b = E.createBroker(NQ, { quotes: true });
  E.bMark(b, 18700, minute.t - 1, 0);
  E.bPlace(b, { side: 1, type: 'limit', qty: 1, price: 18696 });
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 60; i++) {
    for (const m of T.microSteps(secs.o[i], secs.h[i], secs.l[i], secs.c[i])) {
      E.bOnBar(b, { t: secs.t[i], o: m.o, h: m.h, l: m.l, c: m.c, v: secs.v[i] / 3, idx: 0, dur: 1 / 3, fast: T.fastness((secs.h[i] - secs.l[i]) / 0.25, 1) });
      lo = Math.min(lo, m.l); hi = Math.max(hi, m.h);
    }
  }
  ok(b.last.price === minute.c && lo === minute.l && hi === minute.h, 'second-by-second playback matches the minute');
  ok(b.pos && b.pos.avg === 18696, 'a limit inside the minute range fills during the playback');
}

// ------------------------------------------------------------ evaluation rules
{
  const a = P.createAccount('eval50eod', 1);
  P.startDay(a, '2024-05-20');
  ok(P.canTrade(a, 'NQ', 5).ok && !P.canTrade(a, 'NQ', 6).ok, 'contract limit');
  ok(P.onEquity(a, 49500, 1) === null, 'small loss is fine');
  const d = P.onEquity(a, 48990, 2);
  ok(d && d.kind === 'daily' && a.status === 'active', 'daily loss limit closes the day but keeps the account');
  ok(!P.canTrade(a, 'MNQ', 1).ok, 'no trading after the daily limit');
  P.endDay(a, -1010, 3);
  ok(a.balance === 48990 && a.days.length === 1 && a.floor === 48000, 'end of day books the loss, floor unchanged');
  P.startDay(a, '2024-05-21');
  ok(P.canTrade(a, 'MNQ', 1).ok, 'a new day opens trading again');
  P.onEquity(a, 51500, 4);
  P.endDay(a, 2510, 5);
  ok(a.peak === 51500 && a.floor === 49500, 'end-of-day drawdown trails the closing balance');
  P.startDay(a, '2024-05-22');
  P.onEquity(a, 53100, 6);
  P.endDay(a, 1600, 7);
  ok(a.floor === 50000, 'the trailing floor stops at the starting balance');
  ok(a.status === 'passed', 'profit target reached after the minimum days');
  const s = P.summary(a, a.balance);
  ok(s.status === 'passed' && s.targetLeft === 0, 'summary shows the pass');
}
{
  const a = P.createAccount('eval50intra', 1);
  P.startDay(a, 'd1');
  P.onEquity(a, 51000, 1);
  ok(a.floor === 48500, 'intraday drawdown trails the equity high');
  const f = P.onEquity(a, 48500, 2);
  ok(f && f.kind === 'fail' && a.status === 'failed', 'touching the floor fails the account');
  ok(!P.canTrade(a, 'NQ', 1).ok, 'a failed account cannot trade');
  const prac = P.createAccount('practice', 1);
  P.startDay(prac, 'd1');
  ok(P.onEquity(prac, 1, 1) === null && P.canTrade(prac, 'NQ', 999).ok, 'the practice account has no rules');
  const sm = P.summary(P.createAccount('eval100eod'), 101000);
  ok(sm.targetLeft === 5000 && near(sm.targetPct, 1 / 6), 'summary progress to target');
}

// ------------------------------------------------------------ GEX math
{
  ok(near(G.normCdf(0), 0.5, 1e-7) && near(G.normCdf(1.959964), 0.975, 1e-6), 'normal cdf');
  const p = G.black76(18000, 18500, 30 / 365, 0.04, 0.22, true);
  ok(near(G.impliedVol(p, 18000, 18500, 30 / 365, 0.04, true), 0.22, 1e-4), 'implied vol round trip (call)');
  const pp = G.black76(18000, 17500, 10 / 365, 0.04, 0.3, false);
  ok(near(G.impliedVol(pp, 18000, 17500, 10 / 365, 0.04, false), 0.3, 1e-4), 'implied vol round trip (put)');
  ok(G.impliedVol(1, 18000, 17000, 0.1, 0.04, true) === null, 'a price below intrinsic has no vol');
  // put-call parity
  const c = G.black76(100, 95, 0.5, 0.03, 0.25, true), q = G.black76(100, 95, 0.5, 0.03, 0.25, false);
  ok(near(c - q, Math.exp(-0.03 * 0.5) * (100 - 95), 1e-9), 'put-call parity');
  // gamma against a finite difference of the price
  const h = 0.5, F0 = 18000, K0 = 18100, Tt = 7 / 365, s = 0.2;
  const fd = (G.black76(F0 + h, K0, Tt, 0, s, true) - 2 * G.black76(F0, K0, Tt, 0, s, true) + G.black76(F0 - h, K0, Tt, 0, s, true)) / (h * h);
  ok(near(G.gamma76(F0, K0, Tt, 0, s), fd, 1e-6), 'gamma matches a finite difference');
}
{
  const exp = 1_800_000_000, now = exp - 10 * 86400;
  const chain = [
    { k: 18500, cp: 'C', exp, oi: 5000, iv: 0.2 },
    { k: 18200, cp: 'C', exp, oi: 800, iv: 0.2 },
    { k: 17500, cp: 'P', exp, oi: 6000, iv: 0.25 },
    { k: 17800, cp: 'P', exp, oi: 700, iv: 0.22 }
  ];
  const used = G.fillVols(chain, 18000, now, now);
  const g = G.computeGex(used, 18000, { mult: 20 });
  ok(g.callWall === 18500 && g.putWall === 17500, 'walls are the biggest call and put strikes');
  ok(g.zeroGamma > 17500 && g.zeroGamma < 18500, 'the gamma flip sits between the walls');
  ok(g.levels.some(l => l.kind === 'zero') && g.profile.length === 4, 'levels and profile');
  const callOnly = G.computeGex(G.fillVols([{ k: 18000, cp: 'C', exp, oi: 100, iv: 0.2 }], 18000, now, now), 18000, {});
  ok(callOnly.net > 0 && callOnly.zeroGamma === null, 'calls only: positive gamma and no flip');
  // a chain on the next contract, 100 points over the chart contract, lines up on chart prices
  const shifted = G.computeGex(G.fillVols([{ k: 18600, cp: 'C', exp, oi: 5000, iv: 0.2, basis: 100 }], 18000, now, now), 18000, {});
  ok(shifted.callWall === 18500, 'strikes are moved onto the chart contract');
  const missing = G.fillVols([
    { k: 18500, cp: 'C', exp, oi: 10, px: G.black76(18000, 18500, 10 / 365, 0.04, 0.2, true) },
    { k: 18550, cp: 'C', exp, oi: 10, px: null }
  ], 18000, now, now);
  ok(missing.length === 2 && near(missing[1].iv, missing[0].iv), 'a strike without a price borrows its neighbour\'s vol');
  const sg = G.sampleGex('2024-05-20', 18700, Date.UTC(2024, 4, 20, 13, 30) / 1000);
  ok(sg.source === 'sample' && sg.callWall > 18700 && sg.putWall < 18700 && sg.levels.length >= 3, 'practice-day GEX levels');
  const sg2 = G.sampleGex('2024-05-20', 18700, Date.UTC(2024, 4, 20, 13, 30) / 1000);
  ok(JSON.stringify(sg) === JSON.stringify(sg2), 'practice-day GEX is the same every time');
}

// ------------------------------------------------------------ GEX from records
{
  const date = '2024-05-21', prevDate = '2024-05-20';
  const asOf = E.etToUtc(date, 9, 30), settleTime = E.etToUtc(prevDate, 16, 0);
  const g = createGexCollector({ date, prevDate, asOf, settleTime });
  const exp = '2024-05-24T20:00:00.000000000Z', fexp = '2024-06-21T13:30:00.000000000Z';
  const defs = [
    'ts_recv,ts_event,rtype,publisher_id,instrument_id,raw_symbol,security_update_action,instrument_class,expiration,asset,underlying,strike_price,user_defined_instrument,group',
    `x,x,19,1,1,NQM4,A,F,${fexp},NQ,,,N,NQ`,
    `x,x,19,1,2,NQU4,A,F,2024-09-20T13:30:00.000000000Z,NQ,,,N,NQ`,
    `x,x,19,1,10,QN4K4 C18800,A,C,${exp},QN4,NQM4,18800.000000000,N,"Q,N"`,
    `x,x,19,1,11,QN4K4 P18400,A,P,${exp},QN4,NQM4,18400.000000000,N,QN`,
    `x,x,19,1,12,QN4K4 C18700,A,C,${exp},QN4,NQM4,18700.000000000,N,QN`,
    `x,x,19,1,13,UD:SPREAD,A,T,${exp},QN4,NQM4,,Y,QN`,
    `x,x,19,1,14,QN4K4 C18900,D,C,${exp},QN4,NQM4,18900.000000000,N,QN`
  ].join('\n');
  const rd = createCsvReader((v, ix) => g.definition(v, ix));
  rd.push(defs); rd.end();
  const F = 18600;
  const px = (k, cp) => G.black76(F, k, (Date.parse(exp) / 1000 - settleTime) / G.YEAR, 0.04, 0.2, cp === 'C').toFixed(2);
  const ref = '2024-05-20T00:00:00.000000000Z';
  const stats = [
    'ts_recv,ts_event,rtype,publisher_id,instrument_id,ts_ref,price,quantity,sequence,ts_in_delta,stat_type,channel_id,update_action,stat_flags',
    `2024-05-20T21:00:00Z,x,24,1,1,${ref},18590.000000000,,1,0,3,1,1,2`,
    `2024-05-20T23:00:00Z,x,24,1,1,${ref},${F}.000000000,,1,0,3,1,1,3`,
    `2024-05-21T01:00:00Z,x,24,1,1,${ref},18999.000000000,,1,0,3,1,1,10`,
    `2024-05-21T10:00:00Z,x,24,1,1,${ref},,250000,1,0,6,1,1,0`,
    `2024-05-21T10:00:00Z,x,24,1,2,${ref},18700.000000000,,1,0,3,1,1,3`,
    `2024-05-21T10:00:00Z,x,24,1,2,${ref},,9000,1,0,6,1,1,0`,
    `2024-05-20T22:00:00Z,x,24,1,10,${ref},${px(18800, 'C')},,1,0,3,1,1,3`,
    `2024-05-20T22:00:00Z,x,24,1,11,${ref},${px(18400, 'P')},,1,0,3,1,1,3`,
    `2024-05-20T22:00:00Z,x,24,1,12,${ref},${px(18700, 'C')},,1,0,3,1,1,3`,
    `2024-05-21T10:00:00Z,x,24,1,10,${ref},,5000,1,0,9,1,1,0`,
    `2024-05-21T10:00:00Z,x,24,1,11,${ref},,7000,1,0,9,1,1,0`,
    `2024-05-21T10:00:00Z,x,24,1,12,${ref},,300,1,0,9,1,1,0`,
    `2024-05-21T14:00:00Z,x,24,1,12,2024-05-21T00:00:00.000000000Z,,99999,1,0,9,1,1,0`,
    `2024-05-21T10:00:00Z,x,24,1,13,${ref},,99999,1,0,9,1,1,0`
  ].join('\n');
  const rs = createCsvReader((v, ix) => g.statistic(v, ix));
  rs.push(stats); rs.end();
  const cov = g.coverage();
  ok(cov.options === 3 && cov.withOi === 3, 'collector keeps options, drops spreads and deleted strikes');
  const out = g.finish();
  ok(!out.error && out.front === 'NQM4' && out.ref === F, 'front contract by volume, final settlement, intraday settlement ignored');
  ok(out.callWall === 18800 && out.putWall === 18400, 'walls from real-style records');
  ok(out.options === 3 && out.oi === 12300, 'open interest from the session before, not the replay day');
  ok(out.futures.length === 2, 'futures list for lining up the chart contract');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
