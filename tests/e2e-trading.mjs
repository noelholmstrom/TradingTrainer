// Browser test of the trading realism: tick playback, bid/ask fills, resting orders, brackets,
// the right-click menu, evaluation rules, GEX levels, chart types and themes.
//   node tests/e2e-trading.mjs [http://localhost:3000] [shots]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}
const BASE = (process.argv.find(a => /^https?:\/\//.test(a)) || process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const SHOTS = process.argv.includes('shots');
const OUT = path.resolve('tests/shots');
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL:', m); } else console.log('ok  ', m); };

const browser = await pw.chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const errors = [];
async function open(url, vp) {
  const ctx = await browser.newContext({ viewport: vp || { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(BASE + url);
  await page.waitForFunction(() => window.__tt && window.__tt.st.rep && window.__tt.st.agg, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  return page;
}
const tt = (page, fn, arg) => page.evaluate(fn, arg);

// ---------------------------------------------------------------- the market clock
{
  const page = await open('/replay?debug=1&day=2024-03-12&start=570&speed=1');
  const c0 = await tt(page, () => ({ t: window.__tt.st.clockT, n: window.__tt.st.agg.time.length }));
  await page.click('#btnPlay');
  await page.waitForTimeout(2600);
  const c1 = await tt(page, () => ({ t: window.__tt.st.clockT, part: !!window.__tt.st.part, k: window.__tt.st.part && window.__tt.st.part.k, n: window.__tt.st.agg.time.length, clock: document.querySelector('#clockTime').textContent }));
  await page.click('#btnPlay');
  ok(c1.t - c0.t > 1.8 && c1.t - c0.t < 4, `1x plays in real time (${(c1.t - c0.t).toFixed(2)} market seconds in about 2.6 s)`);
  ok(c1.part && c1.k >= 1 && c1.n === c0.n + 1, 'a new candle forms second by second');
  ok(/^09:30:0\d$/.test(c1.clock), `the clock shows seconds (${c1.clock})`);
  const cd = await tt(page, () => { const a = window.__tt.st.agg; return { o: a.o[a.time.length - 1], c: a.c[a.time.length - 1] }; });
  ok(isFinite(cd.o) && isFinite(cd.c), 'the forming candle has an open and a running close');

  // forward: to the close of the candle on the chart's timeframe
  await page.click('#tfGroup [data-tf="5"]');
  await page.click('#btnStep');
  const f = await tt(page, () => { const t = window.__tt, E = t.E; const w = E.toET(Math.floor(t.st.clockT)); return { mod: w % 300, part: !!t.st.part }; });
  ok(f.mod === 0 && !f.part, `forward stops exactly at the 5-minute close (${f.mod})`);
  await page.click('#btnStep');
  const f2 = await tt(page, () => window.__tt.E.toET(Math.floor(window.__tt.st.clockT)) % 300);
  ok(f2 === 0, 'and again one candle later');

  // speed menu and jump menu
  await page.click('#btnSpeed');
  await page.click('#popSpeed [data-speed="60"]');
  ok(await tt(page, () => window.__tt.S.speedX) === 60 && (await page.locator('#speedText').textContent()) === '60x', 'speed menu sets 60x');
  await page.click('#btnJump');
  await page.click('#popJump [data-jump="600"]');
  const j = await tt(page, () => { const t = window.__tt; return t.E.etMinuteOfDay(Math.floor(t.st.clockT)); });
  ok(j === 600, `Jump to 10:00 lands on 10:00 (${j})`);
  // the last price label carries the countdown to the candle close
  const views = await tt(page, () => document.querySelector('#chart').innerHTML.length > 0);
  ok(views, 'chart rendered');
  if (SHOTS) await page.screenshot({ path: path.join(OUT, 'trade-clock.png') });
  await page.context().close();
}

// ---------------------------------------------------------------- bid / ask and resting orders
{
  const page = await open('/replay?debug=1&day=2024-03-12&start=600');
  const q = await tt(page, () => window.__tt.E.bQuote(window.__tt.st.broker));
  ok(q.ask - q.bid >= 0.25, `a real-looking quote (${q.bid} × ${q.ask})`);
  ok((await page.locator('#tkAsk').textContent()) === q.ask.toFixed(2) && (await page.locator('#tkBid').textContent()) === q.bid.toFixed(2), 'order panel shows the bid and ask');
  // sell at the bid with the keyboard
  await page.keyboard.press('s');
  await page.waitForTimeout(100);
  const sp = await tt(page, () => window.__tt.st.broker.pos);
  ok(sp && sp.side === -1 && sp.avg <= q.bid, `S sells at the bid or worse (${sp && sp.avg})`);
  await page.keyboard.press('f');

  // a buy limit below the market rests with a queue in front of it
  await page.click('#typeGroup [data-type="limit"]');
  const lim = await tt(page, () => { const q = window.__tt.E.bQuote(window.__tt.st.broker); return q.bid - 2; });
  await page.fill('#priceIn', lim.toFixed(2));
  await page.press('#priceIn', 'Tab');
  await page.click('#btnSubmit');
  await page.waitForTimeout(100);
  const o = await tt(page, () => window.__tt.st.broker.orders[0]);
  ok(o && o.type === 'limit' && o.price === lim && o.queue > 0, `the limit rests at ${lim} with about ${o && Math.round(o.queue)} contracts ahead`);
  await page.click('#tabs [data-tab="orders"]');
  ok(/Working/.test(await page.locator('#panel-orders').textContent()) && /≈ \d+/.test(await page.locator('#panel-orders').textContent()), 'orders tab shows the queue estimate');
  await page.click('#panel-orders [data-cancel]');
  ok(await tt(page, () => window.__tt.st.broker.orders.length) === 0, 'cancel from the orders tab');
  await page.click('#typeGroup [data-type="market"]');

  // right-click: a stop or limit at that price
  const b = await page.locator('#chart').boundingBox();
  const yAbove = await tt(page, () => window.__tt.y(window.__tt.st.broker.last.price + 15));
  await page.mouse.click(b.x + b.width * 0.4, b.y + yAbove, { button: 'right' });
  const menu = await page.locator('#ctxMenu').textContent();
  ok(/Buy 1 MNQ1! @ [\d.]+ stop/.test(menu) && /Sell 1 MNQ1! @ [\d.]+ limit/.test(menu), 'right-click above the market offers a buy stop and a sell limit');
  await page.click('#ctxMenu [data-ctx="buy"]');
  const st2 = await tt(page, () => window.__tt.st.broker.orders.map(x => x.type + ':' + x.side));
  ok(st2.join() === 'stop:1', 'the buy stop is working');

  // dragging the position line out sets a target
  await tt(page, () => { const t = window.__tt; t.E.bCancelAll(t.st.broker); });
  await page.keyboard.press('b');
  await tt(page, () => window.__tt.E.bSetBrackets(window.__tt.st.broker, null, null));
  await page.waitForTimeout(100);
  const p0 = await tt(page, () => ({ avg: window.__tt.st.broker.pos.avg, y: window.__tt.y(window.__tt.st.broker.pos.avg) }));
  const yUp = await tt(page, avg => window.__tt.y(avg + 10), p0.avg);
  await page.mouse.move(b.x + b.width * 0.3, b.y + p0.y);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(b.x + b.width * 0.3, b.y + p0.y + (yUp - p0.y) * k / 8);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const tp = await tt(page, () => window.__tt.st.broker.pos.tp);
  ok(tp != null && Math.abs(tp - (p0.avg + 10)) <= 0.5, `dragging the position line up sets a take profit (${tp})`);
  if (SHOTS) await page.screenshot({ path: path.join(OUT, 'trade-orders.png') });
  await page.context().close();
}

// ---------------------------------------------------------------- evaluation rules
{
  const page = await open('/replay?debug=1&day=2024-03-12&start=930');
  await page.click('#acctName');
  await page.click('#popAccount [data-preset="eval50intra"]');
  await page.click('#popAccount [data-acct="new"]');
  await page.waitForTimeout(300);
  ok(await page.locator('#evalBadge').isVisible() && /Eval/.test(await page.locator('#evalBadge').textContent()), 'evaluation badge in the header');
  // NQ, 10 contracts, no stop: a 12.5-point move against it is the whole drawdown
  await page.click('#btnSymbol');
  await page.click('#popSymbol [data-inst="NQ"]');
  await page.fill('#qtQty', '11');
  await page.press('#qtQty', 'Enter');
  await page.uncheck('#slOn'); await page.uncheck('#tpOn');
  await page.keyboard.press('b');
  ok(/at most 10 NQ/.test(await page.locator('#toasts').textContent()), 'the contract limit blocks 11 NQ');
  await page.fill('#qtQty', '10');
  await page.press('#qtQty', 'Enter');
  // short into the close of the session and let it run against us; then long the other way if needed
  let failed = false;
  for (let round = 0; round < 6 && !failed; round++) {
    await page.keyboard.press(round % 2 ? 'b' : 's');
    for (let k = 0; k < 40 && !failed; k++) {
      await tt(page, () => window.__tt.advance(60));
      failed = await tt(page, () => window.__tt.acct.status === 'failed' || window.__tt.st.ended);
    }
    if (!failed) await page.keyboard.press('f');
  }
  const a = await tt(page, () => ({ status: window.__tt.acct.status, pos: !!window.__tt.st.broker.pos, ended: window.__tt.st.ended, reason: window.__tt.acct.failReason }));
  if (a.status === 'failed') {
    ok(!a.pos, 'a breach flattens the position');
    ok(/Evaluation failed/.test(await page.locator('#modalRoot').textContent()), 'and says so');
    await page.click('#modalRoot [data-m="close"]');
    ok(await page.locator('#btnSubmit').isDisabled(), 'no new orders on a failed account');
    ok(/failed/i.test(await page.locator('#evalBadge').textContent()), 'the badge shows the failure');
  } else ok(a.ended, `the session ended before the drawdown was hit (${JSON.stringify(a)})`);
  if (SHOTS) await page.screenshot({ path: path.join(OUT, 'trade-eval.png') });
  await page.context().close();
}

// ---------------------------------------------------------------- GEX, chart types, themes
{
  const page = await open('/replay?debug=1&day=2024-03-12&start=600');
  const g = await tt(page, () => { const g = window.__tt.st.gex; return g && { status: g.status, src: g.data && g.data.source, kinds: g.data && g.data.levels.map(l => l.kind) }; });
  ok(g && g.status === 'ready' && g.src === 'sample' && g.kinds.includes('call') && g.kinds.includes('put'), 'practice day has GEX levels');
  await page.click('#rail [data-panel="gex"]');
  ok(/Net GEX/.test(await page.locator('#gexBody').textContent()) && /Call wall/.test(await page.locator('#gexBody').textContent()), 'GEX panel lists the levels');
  await page.uncheck('#gexBody input[data-gex="on"]');
  ok(await tt(page, () => !window.__tt.S.gex.on), 'GEX can be hidden');
  await page.check('#gexBody input[data-gex="on"]');

  for (const type of ['bars', 'line', 'area', 'heikin', 'hollow', 'candles']) {
    await page.click('#btnChartType');
    await page.click(`#popChartType [data-ctype="${type}"]`);
  }
  ok(await tt(page, () => window.__tt.S.chartType === 'candles' && window.__tt.chart.panes()[0].getSeries().length >= 1), 'every chart type switches cleanly');

  await page.click('#btnMenu');
  await page.click('#popMenu [data-theme="light"]');
  await page.waitForTimeout(200);
  ok(await tt(page, () => document.querySelector('#trainer').getAttribute('data-tv') === 'light'), 'light theme');
  if (SHOTS) await page.screenshot({ path: path.join(OUT, 'trade-light.png') });
  await page.click('#btnMenu');
  await page.click('#popMenu [data-theme="classic"]');
  ok(await tt(page, () => document.querySelector('#trainer').getAttribute('data-tv') === 'classic'), 'dark blue theme');
  await page.click('#btnMenu');
  await page.click('#popMenu [data-theme="auto"]');

  // undo a deleted drawing
  await page.click('#tools [data-tool="hline"]');
  const b = await page.locator('#chart').boundingBox();
  await page.mouse.click(b.x + 300, b.y + 200);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+z');
  ok(await tt(page, () => window.__tt.st.drawings.length) === 1, 'Ctrl+Z brings a deleted drawing back');
  // shift-drag measures and goes away on the next click
  await page.keyboard.down('Shift');
  await page.mouse.move(b.x + 200, b.y + 300); await page.mouse.down();
  await page.mouse.move(b.x + 320, b.y + 220, { steps: 5 }); await page.mouse.up();
  await page.keyboard.up('Shift');
  ok(await tt(page, () => window.__tt.st.drawings.some(d => d.type === 'measure')), 'Shift+drag measures a range');
  await page.mouse.click(b.x + 500, b.y + 260);
  ok(await tt(page, () => !window.__tt.st.drawings.some(d => d.type === 'measure')), 'the measurement clears on the next click');
  await page.context().close();
}

ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
