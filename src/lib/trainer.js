/* TradingTrainer replay screen: chart, tick-by-tick replay, orders with bid/ask fills,
   evaluation accounts, GEX levels, drawings, panels and the journal.
   mountTrainer(root, opts) runs inside a container that already holds TRAINER_MARKUP
   and returns { destroy } so React can unmount it cleanly.
   opts: { journal: JournalStore, coach: { enabled, request(payload) }, params, lesson, realData, debug } */
import E from './engine.js';
import * as LWC from 'lightweight-charts';
import { lineChart, hourBars } from './charts.js';
import { ICT_DEFAULTS, FVG, IFVG, createIct, ictStep, biasPanel } from './ict.js';
import * as T from './ticks.js';
import * as P from './prop.js';
import { sampleGex } from './gex.js';
import {
  MINUS, WD, MON, pad2, clamp, money, fmtPx, fmtPrice, fmtUsd, fmtUsdPlain, fmtPts, fmtR, fmtPct, fmtPF, fmtNum, fmtBig, fmtVol,
  signCls, esc, wallParts, etHM, etHMS, dayLabel, shortDay, sessionMinute, countdown, store, IDB, clickSound
} from './tv/util.js';
import { ICONS } from './tv/icons.js';

export function mountTrainer(root, opts) {
  opts = opts || {};
  let destroyed = false;
  const cleanups = [];
  const on = (target, type, fn, o) => { target.addEventListener(type, fn, o); cleanups.push(() => target.removeEventListener(type, fn, o)); };
  const $ = (s, el) => (el || root).querySelector(s);
  const $$ = (s, el) => Array.from((el || root).querySelectorAll(s));
  const newUuid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  const FONT = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
  const CONTEXT_DAYS = 5; // earlier sessions loaded before the replay day (indicators, prior-day levels, the weekly gap)
  const TFS = [1, 2, 3, 5, 10, 15, 30, 60, 120, 240];
  const SPEEDS = [1, 2, 3, 5, 10, 30, 60, 120, 300, 600];
  const STARTS = [1080, 180, 480, 510, 540, 570, 600, 720, 840, 930];
  const PART_SEC = 7200;
  const SYM = { MNQ: 'MNQ1!', NQ: 'NQ1!' };
  const TV = $('#trainer');

  // Real data: the site's own Databento key (owners only, decided on the server)
  // or the trader's own key, which stays in this browser.
  const REAL = opts.realData || { owner: false };
  const dbnKey = {
    get() { try { return localStorage.getItem('tt.dbnKey') || ''; } catch (e) { return ''; } },
    set(k) { try { if (k) localStorage.setItem('tt.dbnKey', k); else localStorage.removeItem('tt.dbnKey'); } catch (e) { /* storage unavailable here */ } }
  };
  const realAvailable = () => !!(REAL.owner || dbnKey.get());
  const KEY_RE = /^db-[A-Za-z0-9]{16,64}$/;
  const keyHeaders = () => { const k = REAL.owner ? '' : dbnKey.get(); return k ? { 'x-databento-key': k } : {}; };

  // -------------------------------------------------------------- settings
  const DEFAULTS = {
    inst: 'MNQ', tf: 1, start: 570, speedX: 10, blind: true, magnet: true, dataset: 'sample', csvTz: 'utc',
    type: 'market', side: 1, qty: 1, slOn: true, sl: 20, tpOn: true, tp: 40,
    chartType: 'candles', theme: 'auto', bidAsk: true, quick: true, sound: true,
    ind: {
      ema: [{ on: true, len: 9 }, { on: true, len: 21 }, { on: false, len: 50 }, { on: false, len: 200 }],
      vwap: { on: true, anchor: 'eth' }, bb: { on: false, len: 20, mult: 2 }, vol: { on: true },
      rsi: { on: false, len: 14 }, macd: { on: false, fast: 12, slow: 26, signal: 9 }
    },
    commission: { MNQ: 0.5, NQ: 2 }, extraSlip: 0, fillMode: 'queue', pauseFill: false,
    ticks: { real: true },
    gex: { on: true, profile: true, minor: true, labels: true },
    acct: { preset: 'practice', balance: 50000 },
    ict: Object.assign({}, ICT_DEFAULTS),
    layout: { widget: 'order', bottomH: 0, bottomMin: false }
  };
  function merge(a, b) {
    if (Array.isArray(a)) return Array.isArray(b) && b.length === a.length ? a.map((x, i) => merge(x, b[i])) : a;
    if (a && typeof a === 'object') { const o = {}; for (const k of Object.keys(a)) o[k] = b && typeof b === 'object' && k in b ? merge(a[k], b[k]) : a[k]; return o; }
    return b === undefined || b === null || typeof b !== typeof a ? a : b;
  }
  let S = merge(DEFAULTS, store.get('settings', {}));
  if (!TFS.includes(S.tf)) S.tf = 1;
  if (!SPEEDS.includes(S.speedX)) S.speedX = 10;
  const saveSettings = () => store.set('settings', S);
  const instSpec = () => Object.assign({}, E.INSTRUMENTS[S.inst], { commission: S.commission[S.inst] });
  const tick = () => E.INSTRUMENTS[S.inst].tick;

  // ------------------------------------------------------------- account
  // A paper account that carries over from session to session, optionally under evaluation rules.
  function practiceRules() { return Object.assign({}, P.PROP_PRESETS.practice, { balance: S.acct.balance, key: 'practice' }); }
  function freshAccount() { return P.createAccount(S.acct.preset === 'practice' ? practiceRules() : S.acct.preset, Date.now()); }
  let acct = store.get('account', null);
  if (!acct || !acct.rules || acct.v !== 1) { acct = freshAccount(); acct.v = 1; }
  acct.day = null; // a session left open when the page closed doesn't count
  const saveAcct = () => store.set('account', acct);
  const ruled = () => !!acct.rules.rules;

  // ------------------------------------------------------------------ state
  const st = {
    sample: null, csv: null, real: null, ds: null, dayIndex: new Map(),
    dayIdx: -1, rep: null, cursor: -1, part: null, clockT: 0, playing: false, ended: true, blindActive: false,
    agg: null, aggBase: null, iv: null, broker: null, sessionId: null, startedAt: 0,
    hoverIdx: null, drawings: [], undo: [], selected: null, tool: 'cursor', creating: null, drag: null, pickPrice: false, hideDraw: false,
    ticketPrice: null, lastTradeId: null, openRows: new Set(), tab: 'positions', lastPt: null,
    sec: { date: null, parts: new Map() }, realMinutes: 0, synthMinutes: 0,
    gex: null, gexReq: 0, lastDir: 0, locked: null
  };
  const tfSec = () => Math.max(S.tf * 60, st.rep ? st.rep.baseSec : 60);

  // ---------------------------------------------------------------- colours
  let C = {};
  function tok(n) { return getComputedStyle(TV).getPropertyValue(n).trim(); }
  function readColors() {
    C = {
      bg: tok('--tv-chart'), pane: tok('--tv-pane'), pop: tok('--tv-pop'), text: tok('--tv-text'), text2: tok('--tv-text-2'), muted: tok('--tv-muted'),
      line: tok('--tv-line'), line2: tok('--tv-line-2'), grid: tok('--tv-grid'), scale: tok('--tv-scale'), cross: tok('--tv-cross'), crossLabel: tok('--tv-cross-label'),
      up: '#089981', down: '#F23645', blue: '#2962FF', orange: '#FF9800', good: tok('--tv-good'), bad: tok('--tv-bad'),
      upVol: 'rgba(8,153,129,0.5)', downVol: 'rgba(242,54,69,0.5)', upSoft: 'rgba(8,153,129,0.2)', downSoft: 'rgba(242,54,69,0.2)'
    };
    C.light = isLightColor(C.bg);
    C.ema = ['#2962FF', '#FF9800', '#E91E63', C.light ? '#787B86' : '#B2B5BE'];
    C.vwap = '#00BCD4'; C.bbMid = '#FF6D00'; C.bbBand = '#2962FF'; C.rsi = '#7E57C2'; C.macd = '#2962FF'; C.signal = '#FF6D00';
    C.ict = {
      fvgB: '#00897B', fvgS: '#880E4F', ifvgB: '#00BCD4', ifvgS: '#9C27B0', rbB: '#2196F3', rbS: '#E040FB',
      asia: C.light ? '#C9A100' : '#FFEB3B', ldn: '#E040FB', ny: '#00BCD4',
      nwUp: C.light ? '#00A152' : '#00E676', nwDn: '#FF9800', pd: '#787B86', mo: C.light ? '#363A45' : '#FFFFFF', gray: '#787B86'
    };
  }
  function isLightColor(col) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(col || '');
    if (!m) return false;
    const [r, g, b] = [m[1], m[2], m[3]].map(x => parseInt(x, 16));
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150;
  }
  function rgba(hex, a) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
    return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : hex;
  }
  function resolvedTheme() {
    if (S.theme === 'dark' || S.theme === 'classic' || S.theme === 'light') return S.theme;
    const site = document.documentElement.getAttribute('data-theme');
    if (site === 'light' || site === 'dark') return site;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  // ================================================================== chart
  let chart, main, mainType = '', markersApi, overlay, drawPrim, ictPrim, gexPrim, axisPrim;
  const ind = { vol: null, emas: [], vwap: null, bb: [], rsi: null, macdH: null, macdL: null, macdS: null };
  const isBlind = () => st.blindActive && !st.ended;

  function relDayLabel(t) {
    const p = wallParts(t);
    if (!isBlind()) return String(p.d);
    const ds = `${p.y}-${pad2(p.mo + 1)}-${pad2(p.d)}`;
    const i = st.dayIndex.get(ds);
    if (i == null) return '';
    const k = i - st.dayIdx;
    return k === 0 ? 'Today' : `D${MINUS}${-k}`;
  }
  function chartOptions() {
    return {
      autoSize: true,
      layout: {
        background: { type: LWC.ColorType.Solid, color: C.bg }, textColor: C.scale, fontFamily: FONT, fontSize: 12,
        attributionLogo: true, panes: { separatorColor: C.line, separatorHoverColor: rgba(C.blue, 0.4), enableResize: true }
      },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: { color: C.cross, labelBackgroundColor: C.crossLabel, style: LWC.LineStyle.LargeDashed, width: 1 },
        horzLine: { color: C.cross, labelBackgroundColor: C.crossLabel, style: LWC.LineStyle.LargeDashed, width: 1 }
      },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.08 }, entireTextOnly: true },
      leftPriceScale: { visible: false },
      timeScale: {
        borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 12, barSpacing: 6, minBarSpacing: 0.5,
        shiftVisibleRangeOnNewBar: true, lockVisibleTimeRangeOnResize: true,
        tickMarkFormatter: (t, type) => {
          const p = wallParts(t);
          if (type === 3 || type === 4) return pad2(p.h) + ':' + pad2(p.mi);
          if (type === 2) return relDayLabel(t);
          if (type === 1) return isBlind() ? relDayLabel(t) : MON[p.mo];
          return isBlind() ? '' : String(p.y);
        }
      },
      localization: {
        priceFormatter: p => fmtPx(p),
        timeFormatter: t => {
          const p = wallParts(t), hm = pad2(p.h) + ':' + pad2(p.mi);
          return isBlind() ? hm : `${WD[p.wd]} ${p.d} ${MON[p.mo]} '${String(p.y).slice(2)}   ${hm}`;
        }
      },
      handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
      kineticScroll: { mouse: false, touch: true }
    };
  }
  const PRICE_FMT = { type: 'price', precision: 2, minMove: 0.25 };
  function mainOptions() {
    const common = { priceFormat: PRICE_FMT, lastValueVisible: false, priceLineVisible: true, priceLineStyle: LWC.LineStyle.Dotted, priceLineWidth: 1, priceLineColor: C.up };
    if (S.chartType === 'bars') return Object.assign(common, { upColor: C.up, downColor: C.down, thinBars: false, openVisible: true });
    if (S.chartType === 'line') return Object.assign(common, { color: C.blue, lineWidth: 2, priceLineColor: C.blue, crosshairMarkerVisible: true });
    if (S.chartType === 'area') return Object.assign(common, { lineColor: C.blue, topColor: rgba(C.blue, 0.28), bottomColor: rgba(C.blue, 0.02), lineWidth: 2, priceLineColor: C.blue });
    if (S.chartType === 'hollow') return Object.assign(common, { upColor: 'rgba(0,0,0,0)', downColor: C.down, borderVisible: true, borderUpColor: C.up, borderDownColor: C.down, wickUpColor: C.up, wickDownColor: C.down });
    return Object.assign(common, { upColor: C.up, downColor: C.down, borderVisible: false, wickUpColor: C.up, wickDownColor: C.down });
  }
  function seriesClass() {
    if (S.chartType === 'bars') return LWC.BarSeries;
    if (S.chartType === 'line') return LWC.LineSeries;
    if (S.chartType === 'area') return LWC.AreaSeries;
    return LWC.CandlestickSeries;
  }
  const isOhlcType = () => S.chartType !== 'line' && S.chartType !== 'area';
  /** Create (or recreate, after a chart type change) the main price series and its overlays. */
  function buildMain() {
    if (main) {
      for (const p of [ictPrim, gexPrim, drawPrim, overlay, axisPrim]) try { main.detachPrimitive(p); } catch (e) { /* not attached */ }
      try { if (markersApi) markersApi.detach(); } catch (e) { /* already gone */ }
      chart.removeSeries(main);
    }
    main = chart.addSeries(seriesClass(), mainOptions(), 0);
    mainType = S.chartType;
    main.attachPrimitive(gexPrim);
    main.attachPrimitive(ictPrim);
    main.attachPrimitive(drawPrim);
    main.attachPrimitive(overlay);
    main.attachPrimitive(axisPrim);
    markersApi = LWC.createSeriesMarkers(main, []);
    st.lastDir = 0;
  }
  function lineSeries(color, width, pane, extra) {
    return chart.addSeries(LWC.LineSeries, Object.assign({
      color, lineWidth: width, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false
    }, extra || {}), pane);
  }
  function buildIndicatorSeries() {
    const old = [ind.vol, ...ind.emas.map(e => e.s), ind.vwap, ...ind.bb, ind.rsi, ind.macdH, ind.macdL, ind.macdS].filter(Boolean);
    for (const s of old) chart.removeSeries(s);
    Object.assign(ind, { vol: null, emas: [], vwap: null, bb: [], rsi: null, macdH: null, macdL: null, macdS: null });
    const I = S.ind;
    if (I.vol.on) {
      ind.vol = chart.addSeries(LWC.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false }, 0);
      ind.vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }
    const lbl = {}; // indicator values stay off the price scale so the price and countdown label is never covered
    if (I.bb.on) ind.bb = [lineSeries(C.bbBand, 1, 0), lineSeries(C.bbMid, 1, 0), lineSeries(C.bbBand, 1, 0)];
    I.ema.forEach((e, k) => { if (e.on) ind.emas.push({ k, s: lineSeries(C.ema[k], 1, 0, lbl) }); });
    if (I.vwap.on) ind.vwap = lineSeries(C.vwap, 1, 0, lbl);
    let pane = 1;
    if (I.rsi.on) {
      ind.rsi = lineSeries(C.rsi, 1, pane, { lastValueVisible: true, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
      for (const v of [70, 30]) ind.rsi.createPriceLine({ price: v, color: C.muted, lineStyle: LWC.LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false });
      ind.rsi.createPriceLine({ price: 50, color: rgba('#787B86', 0.4), lineStyle: LWC.LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false });
      pane++;
    }
    if (I.macd.on) {
      ind.macdH = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
      ind.macdL = lineSeries(C.macd, 1, pane, { lastValueVisible: true });
      ind.macdS = lineSeries(C.signal, 1, pane, { lastValueVisible: true });
      pane++;
    }
    let panes = chart.panes();
    for (let i = panes.length - 1; i >= pane; i--) chart.removePane(i);
    panes = chart.panes();
    panes.forEach((p, i) => p.setStretchFactor(i === 0 ? 4 : 1));
  }

  function heikin(a) {
    const n = a.time.length, o = new Float64Array(n), c = new Float64Array(n), h = new Float64Array(n), l = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      c[i] = (a.o[i] + a.h[i] + a.l[i] + a.c[i]) / 4;
      o[i] = i ? (o[i - 1] + c[i - 1]) / 2 : (a.o[i] + a.c[i]) / 2;
      h[i] = Math.max(a.h[i], o[i], c[i]); l[i] = Math.min(a.l[i], o[i], c[i]);
    }
    return { o, h, l, c };
  }
  function computeInd() {
    const a = st.agg, I = S.ind, c = a.c;
    st.iv = {
      emas: I.ema.map(e => e.on ? E.ema(c, e.len) : null),
      vwap: I.vwap.on ? E.vwap(a, I.vwap.anchor) : null,
      bb: I.bb.on ? E.bollinger(c, I.bb.len, I.bb.mult) : null,
      rsi: I.rsi.on ? E.rsi(c, I.rsi.len) : null,
      macd: I.macd.on ? E.macd(c, I.macd.fast, I.macd.slow, I.macd.signal) : null,
      ha: S.chartType === 'heikin' ? heikin(a) : null
    };
  }
  const pt = (t, v) => isFinite(v) ? { time: t, value: v } : { time: t };
  const seriesData = arr => st.agg.time.map((t, i) => pt(t, arr[i]));
  function macdColor(h, prev) {
    if (!isFinite(h)) return C.muted;
    return h >= 0 ? (isFinite(prev) && h < prev ? '#B2DFDB' : '#26A69A') : (isFinite(prev) && h > prev ? '#FFCDD2' : '#FF5252');
  }
  const histPt = (t, v, prev) => isFinite(v) ? { time: t, value: v, color: macdColor(v, prev) } : { time: t };
  function mainPoint(i) {
    const a = st.agg, t = a.time[i];
    if (!isOhlcType()) return { time: t, value: a.c[i] };
    if (st.iv && st.iv.ha) { const h = st.iv.ha; return { time: t, open: h.o[i], high: h.h[i], low: h.l[i], close: h.c[i] }; }
    return { time: t, open: a.o[i], high: a.h[i], low: a.l[i], close: a.c[i] };
  }
  const volPoint = i => ({ time: st.agg.time[i], value: st.agg.v[i], color: st.agg.c[i] >= st.agg.o[i] ? C.upVol : C.downVol });

  let renderedN = 0;
  function renderAll() {
    const a = st.agg;
    if (!a || !chart) return;
    computeInd();
    main.setData(a.time.map((t, i) => mainPoint(i)));
    if (ind.vol) ind.vol.setData(a.time.map((t, i) => volPoint(i)));
    const iv = st.iv;
    ind.emas.forEach(({ k, s }) => s.setData(seriesData(iv.emas[k])));
    if (ind.vwap) ind.vwap.setData(seriesData(iv.vwap));
    if (ind.bb.length) { ind.bb[0].setData(seriesData(iv.bb.up)); ind.bb[1].setData(seriesData(iv.bb.mid)); ind.bb[2].setData(seriesData(iv.bb.lo)); }
    if (ind.rsi) ind.rsi.setData(seriesData(iv.rsi));
    if (ind.macdH) { ind.macdH.setData(a.time.map((t, i) => histPt(t, iv.macd.hist[i], iv.macd.hist[i - 1]))); ind.macdL.setData(seriesData(iv.macd.macd)); ind.macdS.setData(seriesData(iv.macd.signal)); }
    renderedN = a.time.length;
    updatePriceLine();
    updateMarkers();
    syncIct();
    requestOverlays();
    updateLegend();
    renderIctPanel();
  }
  /** Bring the chart up to date after the forming candle changed (and maybe a new one started). */
  function renderStep() {
    const a = st.agg, n = a.time.length;
    if (!n) return;
    if (n - renderedN > 1 || n < renderedN) { renderAll(); return; }
    computeInd();
    const iv = st.iv;
    const idxs = n > renderedN && n > 1 ? [n - 2, n - 1] : [n - 1];
    for (const i of idxs) {
      const t = a.time[i], hist = i < n - 1;
      main.update(mainPoint(i), hist);
      if (ind.vol) ind.vol.update(volPoint(i), hist);
      ind.emas.forEach(({ k, s }) => s.update(pt(t, iv.emas[k][i]), hist));
      if (ind.vwap) ind.vwap.update(pt(t, iv.vwap[i]), hist);
      if (ind.bb.length) { ind.bb[0].update(pt(t, iv.bb.up[i]), hist); ind.bb[1].update(pt(t, iv.bb.mid[i]), hist); ind.bb[2].update(pt(t, iv.bb.lo[i]), hist); }
      if (ind.rsi) ind.rsi.update(pt(t, iv.rsi[i]), hist);
      if (ind.macdH) { ind.macdH.update(histPt(t, iv.macd.hist[i], iv.macd.hist[i - 1]), hist); ind.macdL.update(pt(t, iv.macd.macd[i]), hist); ind.macdS.update(pt(t, iv.macd.signal[i]), hist); }
    }
    renderedN = n;
    updatePriceLine();
    syncIct();
    requestOverlays();
  }
  /** The dotted last-price line follows the direction of the forming candle. */
  function updatePriceLine() {
    const a = st.agg, n = a ? a.time.length : 0;
    if (!n || !isOhlcType()) return;
    const dir = a.c[n - 1] >= a.o[n - 1] ? 1 : -1;
    if (dir !== st.lastDir) { st.lastDir = dir; main.applyOptions({ priceLineColor: dir > 0 ? C.up : C.down }); }
  }
  function fitRecent() {
    const n = st.agg.time.length;
    const w = ($('#chart').clientWidth || 900) - 70;
    const bars = clamp(Math.round(w / 6), 40, 420);
    chart.timeScale().setVisibleLogicalRange({ from: n - bars, to: n + 12 });
  }
  function updateMarkers() {
    if (!markersApi || !st.broker || !st.agg) return;
    const tf = st.agg.tfSec;
    const ms = st.broker.fills.map(f => ({
      time: E.bucketStart(f.time, tf), position: f.side === 1 ? 'belowBar' : 'aboveBar', color: f.side === 1 ? C.blue : C.down,
      shape: f.side === 1 ? 'arrowUp' : 'arrowDown', text: (f.side === 1 ? 'Buy ' : 'Sell ') + f.qty, size: 0.8
    })).sort((x, y) => x.time - y.time);
    markersApi.setMarkers(ms);
  }

  // ------------------------------------------------------------- legend
  let legendHtml = '';
  function updateLegend() {
    const el = $('#legend'), a = st.agg;
    if (!a || !a.time.length || !st.iv) { el.innerHTML = ''; legendHtml = ''; return; }
    let i = st.hoverIdx;
    if (i == null || i < 0 || i >= a.time.length) i = a.time.length - 1;
    const o = a.o[i], h = a.h[i], l = a.l[i], c = a.c[i], ref = i > 0 ? a.c[i - 1] : o, ch = c - ref, pct = ref ? ch / ref * 100 : 0;
    const dir = c >= o ? 'up' : 'down';
    const tfLabel = S.tf >= 60 ? (S.tf / 60) + 'h' : String(S.tf);
    const sample = !st.ds || st.ds.kind === 'sample';
    const name = S.inst === 'NQ' ? 'E-mini Nasdaq-100 Futures' : 'Micro E-mini Nasdaq-100 Futures';
    const v = (x, d) => `<span class="${dir}">${fmtPx(x)}</span>`;
    let html = `<div class="row"><span class="title"><b>${SYM[S.inst]}</b><span class="nm"> · ${name}</span> · ${tfLabel} · <span class="src">CME</span></span>` +
      (sample ? '<span class="badge">Practice data</span>' : st.ds.kind === 'csv' ? '<span class="badge">Your CSV</span>' : '') +
      `<span class="ohlc"><span><i>O</i>${v(o)}</span><span><i>H</i>${v(h)}</span><span><i>L</i>${v(l)}</span><span><i>C</i>${v(c)}</span>` +
      `<span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '+' : MINUS}${Math.abs(ch).toFixed(2)} (${ch >= 0 ? '+' : MINUS}${Math.abs(pct).toFixed(2)}%)</span></span></div>`;
    if (S.quick && st.rep && !st.ended) html += '<div class="qt-space"></div>';
    const iv = st.iv, parts = [];
    const item = (key, name, vals, cls) => `<span class="ind ${cls || ''}" data-li="${key}"><span class="nm">${name}</span><span class="vals">${vals}</span><button type="button" class="lx" data-lx="${key}" aria-label="Remove ${name}">${ICONS.close}</button></span>`;
    const col = (c, x) => `<span style="color:${c}">${x}</span>`;
    if (S.ind.vol.on) parts.push(item('vol', 'Vol', col(dir === 'up' ? C.up : C.down, fmtVol(a.v[i])), 'vol'));
    S.ind.ema.forEach((e, k) => { if (e.on && iv.emas[k]) parts.push(item('ema.' + k, `EMA ${e.len}`, col(C.ema[k], fmtPx(iv.emas[k][i])))); });
    if (iv.vwap) parts.push(item('vwap', 'VWAP', col(C.vwap, fmtPx(iv.vwap[i]))));
    if (iv.bb) parts.push(item('bb', `BB ${S.ind.bb.len} ${S.ind.bb.mult}`, `${col(C.bbMid, fmtPx(iv.bb.mid[i]))} ${col(C.bbBand, fmtPx(iv.bb.up[i]) + ' ' + fmtPx(iv.bb.lo[i]))}`));
    if (iv.rsi) parts.push(item('rsi', `RSI ${S.ind.rsi.len}`, col(C.rsi, fmtNum(iv.rsi[i], 2))));
    if (iv.macd) parts.push(item('macd', `MACD ${S.ind.macd.fast} ${S.ind.macd.slow} ${S.ind.macd.signal}`, `${col(macdColor(iv.macd.hist[i], iv.macd.hist[i - 1]), fmtNum(iv.macd.hist[i], 2))} ${col(C.macd, fmtNum(iv.macd.macd[i], 2))} ${col(C.signal, fmtNum(iv.macd.signal[i], 2))}`));
    if (S.gex.on && st.gex && st.gex.data) parts.push(item('gex', 'GEX', col(st.gex.data.net >= 0 ? C.up : C.down, fmtBig(st.gex.data.net))));
    for (let k = 0; k < parts.length; k += 3) html += `<div class="row">${parts.slice(k, k + 3).join('')}</div>`;
    if (html !== legendHtml) { el.innerHTML = html; legendHtml = html; }
  }

  // ------------------------------------------------- coordinate helpers
  const priceToY = p => main.priceToCoordinate(p);
  const yToPrice = y => main.coordinateToPrice(y);
  const snapTick = p => E.roundTo(p, tick());
  function timeToX(utc) {
    const a = st.agg;
    if (!a || !a.time.length) return null;
    const ct = E.toET(utc), Tm = a.time, n = Tm.length, tf = a.tfSec;
    let lg;
    if (ct >= Tm[n - 1]) lg = n - 1 + (ct - Tm[n - 1]) / tf;
    else if (ct <= Tm[0]) lg = (ct - Tm[0]) / tf;
    else {
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (Tm[mid] <= ct) lo = mid; else hi = mid; }
      lg = lo + Math.min(1, (ct - Tm[lo]) / tf);
    }
    return chart.timeScale().logicalToCoordinate(lg);
  }
  function xToTime(x) {
    const a = st.agg, lg = chart.timeScale().coordinateToLogical(x);
    if (lg == null || !a.time.length) return null;
    const n = a.time.length, i = Math.round(lg);
    if (i < 0) return a.utc[0] + i * a.tfSec;
    if (i >= n) return a.utc[n - 1] + (i - (n - 1)) * a.tfSec;
    return a.utc[i];
  }
  function magnetPrice(p) {
    let price = yToPrice(p.y);
    if (price == null) return null;
    if (S.magnet && st.agg) {
      const lg = chart.timeScale().coordinateToLogical(p.x);
      const i = lg == null ? -1 : Math.round(lg);
      if (i >= 0 && i < st.agg.time.length) {
        let best = null, bd = 16;
        for (const v of [st.agg.o[i], st.agg.h[i], st.agg.l[i], st.agg.c[i]]) {
          const y = priceToY(v);
          if (y != null && Math.abs(y - p.y) < bd) { bd = Math.abs(y - p.y); best = v; }
        }
        if (best != null) price = best;
      }
    }
    return snapTick(price);
  }
  const bad = (...v) => v.some(x => x == null || !isFinite(x));

  // ------------------------------------------------------ canvas helpers
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function hLine(ctx, x0, x1, y, color, width, dash) {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []);
    const yy = Math.round(y) + (width % 2 ? 0.5 : 0);
    ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x1, yy); ctx.stroke(); ctx.restore();
  }
  function vLine(ctx, x, y0, y1, color, width, dash) {
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []);
    const xx = Math.round(x) + (width % 2 ? 0.5 : 0);
    ctx.beginPath(); ctx.moveTo(xx, y0); ctx.lineTo(xx, y1); ctx.stroke(); ctx.restore();
  }
  /** A filled label box (text centred). Returns its bounds. */
  function box(ctx, x, y, text, bg, fg, opt) {
    const o = opt || {};
    ctx.font = `${o.weight || 400} ${o.size || 12}px ${FONT}`;
    const lines = String(text).split('\n');
    const lh = (o.size || 12) + 4;
    const w = Math.max(...lines.map(s => ctx.measureText(s).width)) + (o.padX != null ? o.padX : 8) * 2;
    const h = lines.length * lh + (o.padY != null ? o.padY : 3) * 2;
    let x0 = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    let y0 = o.valign === 'bottom' ? y - h : o.valign === 'top' ? y : y - h / 2;
    roundRect(ctx, x0, y0, w, h, o.r != null ? o.r : 3);
    ctx.fillStyle = bg; ctx.fill();
    if (o.border) { ctx.strokeStyle = o.border; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.fillStyle = fg; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    lines.forEach((s, k) => ctx.fillText(s, x0 + w / 2, y0 + (o.padY != null ? o.padY : 3) + lh * k + lh / 2 + 0.5));
    return { x0, y0, x1: x0 + w, y1: y0 + h };
  }
  function handle(ctx, x, y, col) {
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = C.bg; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = col || C.blue; ctx.stroke();
  }

  // ------------------------------------------- price axis labels
  // The last price with the time left in the candle under it, the bid and ask, and labels for
  // the position, orders, brackets and GEX levels, drawn by the price scale like its own labels.
  const LABEL_H = 18;
  function lastBar() { const a = st.agg; return a && a.time.length ? a.time.length - 1 : -1; }
  function candleEndIn() {
    if (!st.agg || !st.rep) return null;
    const tf = st.agg.tfSec, w = E.toET(Math.floor(st.clockT));
    return E.bucketStart(Math.floor(st.clockT), tf) + tf - w;
  }
  class AxisPrimitive {
    constructor() { this.req = null; }
    attached(p) { this.req = p.requestUpdate; }
    detached() { this.req = null; }
    priceAxisViews() {
      const views = [];
      const i = lastBar();
      if (i < 0 || !main) return views;
      const a = st.agg, last = a.c[i];
      const up = isOhlcType() ? a.c[i] >= a.o[i] : true;
      const col = isOhlcType() ? (up ? C.up : C.down) : C.blue;
      const y = priceToY(last);
      if (y == null) return views;
      const left = !st.ended && st.rep ? candleEndIn() : null;
      const hasCd = left != null && left > 0;
      const b = st.broker;
      if (b && b.last && S.bidAsk && b.quote && !st.ended) {
        // the bid and ask get labels when they don't sit under the last price label
        const q = b.quote, clear = pr => { const yy = priceToY(pr); return yy != null && (yy < y - LABEL_H || yy > y + LABEL_H * (hasCd ? 2 : 1)); };
        if (q.ask !== last && clear(q.ask)) views.push(label(q.ask, fmtPx(q.ask), C.blue));
        if (q.bid !== last && clear(q.bid)) views.push(label(q.bid, fmtPx(q.bid), C.down));
      }
      if (b && b.pos) {
        const p = b.pos;
        views.push(label(p.avg, fmtPx(p.avg), p.side === 1 ? C.blue : C.down));
        if (p.sl != null) views.push(label(dragPrice('sl', null, p.sl), fmtPx(dragPrice('sl', null, p.sl)), C.down));
        if (p.tp != null) views.push(label(dragPrice('tp', null, p.tp), fmtPx(dragPrice('tp', null, p.tp)), C.up));
      }
      if (b) for (const o of b.orders) { const pr = dragPrice('order', o.id, o.price); views.push(label(pr, fmtPx(pr), o.side === 1 ? C.blue : C.down)); }
      const g = gexShown();
      if (g && S.gex.labels) {
        for (const L of g.levels) {
          if (L.kind !== 'call' && L.kind !== 'put' && L.kind !== 'zero') continue;
          views.push(label(L.price, fmtPx(L.price), gexColor(L.kind)));
        }
      }
      // last: the price and the candle countdown, drawn over everything else
      views.push({ fixedCoordinate: () => y, coordinate: () => -1e6, text: () => fmtPx(last), textColor: () => '#fff', backColor: () => col, tickVisible: () => true });
      if (hasCd) views.push({ fixedCoordinate: () => y + LABEL_H, coordinate: () => -1e6, text: () => countdown(left), textColor: () => '#fff', backColor: () => col, tickVisible: () => false });
      return views;
    }
  }
  function label(price, text, color) {
    return { coordinate: () => { const y = priceToY(price); return y == null ? -1e6 : y; }, text: () => text, textColor: () => '#fff', backColor: () => color, visible: () => priceToY(price) != null, tickVisible: () => true };
  }

  // ------------------------------------------- orders / position overlay
  function dragPrice(kind, id, price) {
    const D = overlay && overlay.drag;
    return D && D.kind === kind && (id == null || D.id === id) ? D.price : price;
  }
  function overlayItems() {
    const b = st.broker, items = [];
    if (!b || !b.last) return items;
    const pv = b.inst.pointValue;
    const p = b.pos;
    for (const o of b.orders) {
      const price = dragPrice('order', o.id, o.price), col = o.side === 1 ? C.blue : C.down;
      // what the order would make or lose against the open position, if it closes some of it
      let text = (o.type === 'limit' ? 'LMT' : 'STP');
      if (p && p.side !== o.side) text += ' ' + fmtUsd((price - p.avg) * p.side * Math.min(o.qty, p.qty) * pv);
      items.push({ kind: 'order', id: o.id, price, color: col, dash: [4, 4], drag: true, close: true, text, qty: String(o.qty) });
      if (o.sl) {
        const sp = dragPrice('osl', o.id, o.price - o.side * o.sl);
        items.push({ kind: 'osl', id: o.id, price: sp, color: C.down, dash: [2, 3], drag: true, close: true, text: 'SL ' + fmtUsd(-Math.abs(price - sp) * pv * o.qty), qty: String(o.qty) });
      }
      if (o.tp) {
        const tp = dragPrice('otp', o.id, o.price + o.side * o.tp);
        items.push({ kind: 'otp', id: o.id, price: tp, color: C.up, dash: [2, 3], drag: true, close: true, text: 'TP ' + fmtUsd(Math.abs(tp - price) * pv * o.qty), qty: String(o.qty) });
      }
    }
    if (p) {
      const u = (b.last.price - p.avg) * p.side * p.qty * pv;
      items.push({ kind: 'pos', price: p.avg, color: p.side === 1 ? C.blue : C.down, drag: true, close: true, text: fmtUsd(u), textColor: u >= 0 ? C.good : C.bad, qty: String(p.qty), solid: true });
      if (p.sl != null) {
        const sp = dragPrice('sl', null, p.sl);
        items.push({ kind: 'sl', price: sp, color: C.down, drag: true, close: true, text: 'SL ' + fmtUsd((sp - p.avg) * p.side * p.qty * pv), qty: String(p.qty) });
      }
      if (p.tp != null) {
        const tp = dragPrice('tp', null, p.tp);
        items.push({ kind: 'tp', price: tp, color: C.up, drag: true, close: true, text: 'TP ' + fmtUsd((tp - p.avg) * p.side * p.qty * pv), qty: String(p.qty) });
      }
    }
    const D = overlay && overlay.drag;
    if (D && D.kind === 'pos' && p) {
      const prof = (D.price - p.avg) * p.side > 0;
      items.push({ kind: 'ghost', price: D.price, color: prof ? C.up : C.down, dash: [2, 3], text: (prof ? 'TP ' : 'SL ') + fmtUsd((D.price - p.avg) * p.side * p.qty * pv), qty: String(p.qty) });
    }
    return items;
  }
  class OverlayPrimitive {
    constructor() {
      this.hits = []; this.drag = null; this.req = null;
      this.views = [
        { zOrder: () => 'bottom', renderer: () => ({ draw: tg => this.drawBack(tg) }) },
        { zOrder: () => 'top', renderer: () => ({ draw: tg => this.drawLines(tg) }) }
      ];
    }
    attached(p) { this.req = p.requestUpdate; }
    detached() { this.req = null; }
    paneViews() { return this.views; }
    drawBack(tg) {
      const b = st.broker;
      if (!b || !st.agg) return;
      tg.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        // bid and ask lines
        if (S.bidAsk && b.quote && !st.ended && b.quote.spread > 0) {
          const ya = priceToY(b.quote.ask), yb = priceToY(b.quote.bid);
          if (!bad(ya)) hLine(ctx, 0, mediaSize.width, ya, rgba(C.blue, 0.55), 1, [1, 2]);
          if (!bad(yb)) hLine(ctx, 0, mediaSize.width, yb, rgba(C.down, 0.55), 1, [1, 2]);
        }
        const p = b.pos;
        if (!p) return;
        const x0 = timeToX(p.openTime);
        const xl = chart.timeScale().logicalToCoordinate(st.agg.time.length - 1);
        if (x0 == null || xl == null) return;
        const x1 = Math.min(mediaSize.width, xl + 30);
        const yE = priceToY(p.avg);
        if (yE == null) return;
        if (p.tp != null) { const y = priceToY(p.tp); if (y != null) { ctx.fillStyle = rgba(C.up, 0.1); ctx.fillRect(x0, Math.min(y, yE), x1 - x0, Math.abs(y - yE)); } }
        if (p.sl != null) { const y = priceToY(p.sl); if (y != null) { ctx.fillStyle = rgba(C.down, 0.1); ctx.fillRect(x0, Math.min(y, yE), x1 - x0, Math.abs(y - yE)); } }
      });
    }
    drawLines(tg) {
      tg.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        const W = mediaSize.width, H = mediaSize.height;
        this.hits = [];
        const rows = overlayItems().map(it => ({ it, y: priceToY(it.price) })).filter(r => r.y != null && isFinite(r.y));
        rows.sort((a, b) => a.y - b.y);
        const placed = [];
        const h = 20;
        for (const { it, y } of rows) {
          hLine(ctx, 0, W, y, it.color, 1, it.solid ? null : it.dash);
          ctx.font = `400 12px ${FONT}`;
          const tw = ctx.measureText(it.text).width + 14, qw = Math.max(22, ctx.measureText(it.qty).width + 12), cw = it.close ? 20 : 0;
          const w = tw + qw + cw;
          let x1 = W - 12, x0 = x1 - w;
          for (let guard = 0; guard < 6; guard++) {
            const hit = placed.find(pl => Math.abs(pl.y - y) < h + 1 && x0 < pl.x1 + 4 && x1 > pl.x0 - 4);
            if (!hit) break;
            x1 = hit.x0 - 6; x0 = x1 - w;
          }
          const yy = clamp(y, h / 2, H - h / 2), top = Math.round(yy - h / 2) + 0.5;
          // text box
          ctx.fillStyle = C.bg; ctx.fillRect(x0, top, w, h);
          ctx.strokeStyle = it.color; ctx.lineWidth = 1; ctx.strokeRect(Math.round(x0) + 0.5, top, Math.round(w), h);
          ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
          ctx.fillStyle = it.textColor || it.color;
          ctx.fillText(it.text, x0 + tw / 2, yy + 0.5);
          // quantity box
          ctx.fillStyle = it.color; ctx.fillRect(Math.round(x0 + tw) + 0.5, top, Math.round(qw), h);
          ctx.fillStyle = '#fff'; ctx.fillText(it.qty, x0 + tw + qw / 2, yy + 0.5);
          if (it.close) {
            const cx = x0 + tw + qw;
            ctx.strokeStyle = it.color; ctx.lineWidth = 1.2; ctx.beginPath();
            ctx.moveTo(cx + 6.5, yy - 3.5); ctx.lineTo(cx + 13.5, yy + 3.5); ctx.moveTo(cx + 13.5, yy - 3.5); ctx.lineTo(cx + 6.5, yy + 3.5); ctx.stroke();
          }
          placed.push({ x0, x1, y: yy });
          if (it.kind !== 'ghost') this.hits.push({ kind: it.kind, id: it.id, drag: !!it.drag, y, x0, x1: x0 + w, y0: yy - h / 2, y1: yy + h / 2, cx: it.close ? x0 + tw + qw : null });
        }
      });
    }
    find(x, y) {
      for (const h of this.hits) if (h.cx != null && x >= h.cx && x <= h.x1 && y >= h.y0 && y <= h.y1) return Object.assign({ part: 'close' }, h);
      for (const h of this.hits) if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) return Object.assign({ part: 'label' }, h);
      let best = null, bd = 4;
      for (const h of this.hits) { const d = Math.abs(y - h.y); if (h.drag && d < bd) { bd = d; best = Object.assign({ part: 'line' }, h); } }
      return best;
    }
    hitTest(x, y) {
      const h = this.find(x, y);
      if (!h) return null;
      return { externalId: 'overlay', zOrder: 'top', cursorStyle: h.part === 'close' ? 'pointer' : h.drag ? 'ns-resize' : 'default' };
    }
  }

  // ------------------------------------------- GEX levels on the chart
  const GEX_NAME = { call: 'Call wall', put: 'Put wall', zero: 'Zero gamma', pos: '+GEX', neg: '−GEX' };
  function gexColor(kind) { return kind === 'call' ? C.up : kind === 'put' ? C.down : kind === 'zero' ? C.orange : kind === 'pos' ? rgba(C.up, 0.8) : rgba(C.down, 0.8); }
  function gexShown() { return S.gex.on && st.gex && st.gex.data && st.gex.data.levels ? st.gex.data : null; }
  class GexPrimitive {
    constructor() {
      this.req = null;
      this.views = [
        { zOrder: () => 'bottom', renderer: () => ({ draw: tg => this.draw(tg, true) }) },
        { zOrder: () => 'normal', renderer: () => ({ draw: tg => this.draw(tg, false) }) }
      ];
    }
    attached(p) { this.req = p.requestUpdate; }
    detached() { this.req = null; }
    paneViews() { return gexShown() && st.agg ? this.views : []; }
    draw(tg, back) {
      const g = gexShown();
      if (!g) return;
      tg.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        const W = mediaSize.width;
        if (back) {
          if (!S.gex.profile || !g.profile.length) return;
          let max = 0;
          for (const [, c, p] of g.profile) max = Math.max(max, Math.abs(c + p));
          if (!max) return;
          const step = g.profile.length > 1 ? Math.abs(g.profile[1][0] - g.profile[0][0]) : 25;
          const maxW = Math.min(180, W * 0.18);
          for (const [k, c, p] of g.profile) {
            const net = c + p, y = priceToY(k);
            if (bad(y) || !net) continue;
            const y2 = priceToY(k + step);
            const th = clamp(bad(y2) ? 2 : Math.abs(y - y2) * 0.72, 1, 10);
            const w = Math.max(1, Math.abs(net) / max * maxW);
            ctx.fillStyle = net > 0 ? rgba(C.up, 0.32) : rgba(C.down, 0.32);
            ctx.fillRect(W - w, y - th / 2, w, th);
          }
          return;
        }
        for (const L of g.levels) {
          if ((L.kind === 'pos' || L.kind === 'neg') && !S.gex.minor) continue;
          const y = priceToY(L.price);
          if (bad(y)) continue;
          const major = L.kind === 'call' || L.kind === 'put' || L.kind === 'zero';
          const col = gexColor(L.kind);
          hLine(ctx, 0, W, y, col, major ? 1.5 : 1, L.kind === 'zero' ? [6, 4] : major ? null : [2, 3]);
          if (!S.gex.labels) continue;
          const txt = `${GEX_NAME[L.kind]} ${fmtPx(L.price)}${L.gex ? ' · ' + fmtBig(L.gex) : ''}`;
          let xr = W - 8;
          const busy = (overlay && overlay.hits || []).filter(h => h.y1 > y - 19 && h.y0 < y).sort((a, c) => a.x0 - c.x0);
          if (busy.length) xr = busy[0].x0 - 6;
          box(ctx, xr, y - 2, txt, rgba(col, major ? 0.9 : 0.75), '#fff', { size: 11, align: 'right', valign: 'bottom', padY: 1, padX: 5 });
        }
      });
    }
  }

  // ------------------------------------------- ICT Levels Helper overlay
  // Noel's TradingView indicator (v5.0), worked out candle by candle on closed candles only.
  const ictState = { s: null, agg: null, sig: '' };
  /** Candles that have closed: all but the last one while it is still forming. */
  function ictClosedCount() {
    const a = st.agg;
    if (!a || !a.time.length) return 0;
    const n = a.time.length;
    if (st.ended || !st.rep) return n;
    if (st.part) return n - 1;
    const endWall = E.toET(st.rep.bars.t[st.cursor]) + st.rep.baseSec;
    return endWall >= a.time[n - 1] + a.tfSec ? n : n - 1;
  }
  function syncIct() {
    if (!S.ict.on || !st.agg) { ictState.s = null; return; }
    const sig = JSON.stringify(S.ict);
    if (!ictState.s || ictState.agg !== st.agg || ictState.sig !== sig || ictState.s.i >= ictClosedCount()) {
      ictState.s = createIct(S.ict, tick());
      ictState.agg = st.agg;
      ictState.sig = sig;
    }
    const upto = ictClosedCount();
    for (let i = ictState.s.i + 1; i < upto; i++) ictStep(ictState.s, st.agg, i);
  }
  const ictZoneColor = z => {
    const Pc = C.ict;
    return z.kind === FVG ? (z.dir === 1 ? Pc.fvgB : Pc.fvgS) : z.kind === IFVG ? (z.dir === 1 ? Pc.ifvgB : Pc.ifvgS) : (z.dir === 1 ? Pc.rbB : Pc.rbS);
  };
  const ictSessions = () => [['asia', S.ict.asia, C.ict.asia], ['ldn', S.ict.london, C.ict.ldn], ['ny', S.ict.ny, C.ict.ny]];
  function ictLine(ctx, x0, x1, y, color, width, dash) {
    if (bad(x0, x1, y)) return;
    hLine(ctx, Math.min(x0, x1), Math.max(x0, x1), y, color, width, dash);
  }
  function ictText(ctx, x, y, text, color, align) {
    ctx.font = `500 10px ${FONT}`;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = C.bg; ctx.lineWidth = 3; ctx.strokeText(text, x, y);
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  }
  function drawIctBack(ctx) {
    const s = ictState.s, c = s.cfg, X = i => chart.timeScale().logicalToCoordinate(i), last = st.agg.time.length - 1, Pc = C.ict;
    for (const z of s.zones) {
      const x0 = X(z.left), x1 = X(last), y0 = priceToY(z.top), y1 = priceToY(z.bot);
      if (bad(x0, x1, y0, y1)) continue;
      ctx.fillStyle = rgba(ictZoneColor(z), z.mit ? 0.10 : 0.12);
      ctx.fillRect(x0, Math.min(y0, y1), x1 - x0, Math.abs(y1 - y0));
    }
    if (c.sessShade) {
      for (const [key, show, col] of ictSessions()) {
        if (!show) continue;
        for (const r of s.sess[key].hist) {
          const x0 = X(r.start), x1 = X(r.end), y0 = priceToY(r.hi), y1 = priceToY(r.lo);
          if (bad(x0, x1, y0, y1)) continue;
          ctx.fillStyle = rgba(col, 0.06); ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          ctx.strokeStyle = rgba(col, 0.15); ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0, y1 - y0);
        }
      }
    }
    if (c.nwog) {
      for (const g of s.nwogs) {
        const x0 = X(g.start), x1 = X(g.end == null ? last : g.end), y0 = priceToY(g.top), y1 = priceToY(g.bot);
        if (bad(x0, x1, y0, y1)) continue;
        const dim = g.filled && c.nwogDim;
        ctx.fillStyle = dim ? rgba(Pc.gray, 0.07) : rgba(g.up ? Pc.nwUp : Pc.nwDn, 0.12);
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
  }
  function drawIctFront(ctx, W) {
    const s = ictState.s, c = s.cfg, X = i => chart.timeScale().logicalToCoordinate(i), last = st.agg.time.length - 1, Pc = C.ict;
    const xLast = X(last), edge = [];
    for (const z of s.zones) {
      const col = ictZoneColor(z), x0 = X(z.left), x1 = xLast, y0 = priceToY(z.top), y1 = priceToY(z.bot);
      if (bad(x0, x1, y0, y1)) continue;
      ctx.save();
      ctx.strokeStyle = rgba(col, z.mit ? 0.55 : 1); ctx.lineWidth = 1;
      ctx.setLineDash(z.kind === FVG ? [] : z.kind === IFVG ? [5, 4] : [1.5, 3]);
      ctx.strokeRect(Math.round(x0) + 0.5, Math.round(Math.min(y0, y1)) + 0.5, Math.round(x1 - x0), Math.round(Math.abs(y1 - y0)));
      ctx.restore();
      if (z.ce) ictLine(ctx, x0, x1, (y0 + y1) / 2, rgba(col, 0.65), 1, [2, 3]);
      if (x1 - x0 > 34 && Math.abs(y1 - y0) > 9) {
        ctx.font = `600 9.5px ${FONT}`; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        ctx.fillStyle = rgba(col, z.mit ? 0.65 : 1);
        ctx.fillText(z.kind === FVG ? 'FVG' : z.kind === IFVG ? 'IFVG' : 'RB', x1 - 4, Math.min(y0, y1) + 2);
      }
    }
    for (const [key, show, col] of ictSessions()) {
      if (!show) continue;
      for (const r of s.sess[key].hist) {
        const cur = r.stop == null, xe = X(cur ? (c.sessExt ? last : r.drawn) : r.stop), x0 = X(r.start);
        const hiCol = c.sessDim && r.hiSwept ? rgba(Pc.gray, 0.65) : col, loCol = c.sessDim && r.loSwept ? rgba(Pc.gray, 0.65) : col;
        ictLine(ctx, x0, xe, priceToY(r.hi), hiCol, 2, c.sessDim && r.hiSwept ? [2, 3] : null);
        ictLine(ctx, x0, xe, priceToY(r.lo), loCol, 2, c.sessDim && r.loSwept ? [2, 3] : null);
        if (c.sessMid) ictLine(ctx, x0, xe, priceToY((r.hi + r.lo) / 2), rgba(col, 0.45), 1, [2, 3]);
        if (c.sessLabels) {
          const hi = { y: priceToY(r.hi), text: `${r.name} H ${fmtPx(r.hi)}${r.hiSwept ? ' ·swept' : ''}`, color: c.sessDim && r.hiSwept ? rgba(Pc.gray, 0.85) : col };
          const lo = { y: priceToY(r.lo), text: `${r.name} L ${fmtPx(r.lo)}${r.loSwept ? ' ·swept' : ''}`, color: c.sessDim && r.loSwept ? rgba(Pc.gray, 0.85) : col };
          if (cur) edge.push(hi, lo);
          else for (const L of [hi, lo]) if (!bad(xe, L.y)) ictText(ctx, xe + 4, L.y, L.text, L.color);
        }
      }
    }
    if (c.nwog) {
      for (const g of s.nwogs) {
        const act = g.end == null, x0 = X(g.start), x1 = X(act ? last : g.end), y0 = priceToY(g.top), y1 = priceToY(g.bot);
        if (bad(x0, x1, y0, y1)) continue;
        const col = g.up ? Pc.nwUp : Pc.nwDn, dim = g.filled && c.nwogDim;
        ctx.strokeStyle = dim ? rgba(Pc.gray, 0.4) : col; ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
        if (c.nwogCE) ictLine(ctx, x0, x1, (y0 + y1) / 2, rgba(col, 0.8), 1, [2, 3]);
        const L = { y: y0, text: `NWOG ${g.up ? '▲' : '▼'} ${g.gap.toFixed(2)}`, color: col };
        if (act) edge.push(L); else ictText(ctx, x1 + 4, L.y, L.text, L.color);
      }
    }
    const D = s.day;
    if (D.start >= 0) {
      const x0 = X(D.start);
      if (c.pd && Number.isFinite(D.pdH)) {
        ictLine(ctx, x0, xLast, priceToY(D.pdH), Pc.pd, 2, [6, 4]);
        ictLine(ctx, x0, xLast, priceToY(D.pdL), Pc.pd, 2, [6, 4]);
        edge.push({ y: priceToY(D.pdH), text: 'PDH', color: Pc.pd }, { y: priceToY(D.pdL), text: 'PDL', color: Pc.pd });
      }
      if (c.mo && Number.isFinite(D.mo)) {
        ictLine(ctx, x0, xLast, priceToY(D.mo), rgba(Pc.mo, 0.9), 2, [2, 3]);
        edge.push({ y: priceToY(D.mo), text: '00:00', color: Pc.mo });
      }
    }
    if (bad(xLast)) return;
    const rows = edge.filter(L => !bad(L.y)).sort((a, b) => a.y - b.y);
    let prev = -Infinity;
    ctx.font = `500 10px ${FONT}`;
    for (const L of rows) {
      const y = Math.max(L.y, prev + 12);
      prev = y;
      const w = ctx.measureText(L.text).width;
      ictText(ctx, Math.min(xLast + 10, W - w - 4), y, L.text, L.color);
    }
  }
  class IctPrimitive {
    constructor() {
      this.req = null;
      this.views = [
        { zOrder: () => 'bottom', renderer: () => ({ draw: tg => this.draw(tg, true) }) },
        { zOrder: () => 'normal', renderer: () => ({ draw: tg => this.draw(tg, false) }) }
      ];
    }
    attached(p) { this.req = p.requestUpdate; }
    detached() { this.req = null; }
    paneViews() { return S.ict.on && ictState.s && st.agg ? this.views : []; }
    draw(tg, back) {
      if (!ictState.s || !st.agg || !st.agg.time.length) return;
      tg.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        ctx.save();
        if (back) drawIctBack(ctx); else drawIctFront(ctx, mediaSize.width);
        ctx.restore();
      });
    }
  }
  let ictPanelHtml = '';
  function renderIctPanel() {
    const el = $('#ictPanel'), s = ictState.s, c = S.ict;
    if (!el) return;
    if (!c.on || !c.bias || !s || !st.agg || !st.agg.time.length) { el.hidden = true; return; }
    const p = biasPanel(s, st.agg.c[st.agg.time.length - 1]);
    const arrow = v => (v > 0 ? '▲' : v < 0 ? '▼' : '–');
    const r = p.reads;
    const reads = [c.bTrend && 'EQ' + arrow(r.trend), c.bMO && 'MO' + arrow(r.mo), c.bPD && 'PD' + arrow(r.pd), c.bAsia && 'AS' + arrow(r.asia), c.bLdn && 'LN' + arrow(r.ldn), c.bNWOG && 'WG' + arrow(r.nwog)].filter(Boolean).join(' ');
    const lv = x => (x ? `${fmtPx(x.hi)}${x.hiSwept ? 's' : ''} / ${fmtPx(x.lo)}${x.loSwept ? 's' : ''}` : '—');
    const cls = p.text === 'BULLISH' ? 'bull' : p.text === 'BEARISH' ? 'bear' : '';
    let html = `<div><span>BIAS</span><b class="${cls}">${p.text} ${p.score}${p.locked ? ' ·lock' : ''}</b></div>` +
      `<div><span>Reads</span><span>${reads}</span></div>`;
    if (c.biasLevels) {
      html += `<div><span style="color:${C.ict.asia}">Asia</span><span>${lv(p.asia)}</span></div>` +
        `<div><span style="color:${C.ict.ldn}">London</span><span>${lv(p.ldn)}</span></div>` +
        `<div><span style="color:${C.ict.ny}">NY</span><span>${lv(p.ny)}</span></div>` +
        `<div><span>Zones</span><span>F${p.counts.fvg} I${p.counts.ifvg} R${p.counts.rb}</span></div>`;
    }
    if (html !== ictPanelHtml) { el.innerHTML = html; ictPanelHtml = html; }
    el.hidden = false;
  }
  // Floating pieces on the chart follow its panes and price scale; runs on every chart paint.
  const uiPos = { key: '' };
  function positionChartUi() {
    if (!chart) return;
    const pane = Math.round(chart.panes()[0].getHeight());
    const scale = Math.round(chart.priceScale('right').width());
    const timeH = Math.round(chart.timeScale().height());
    const lg = $('#legend');
    const first = lg.firstElementChild;
    const qTop = lg.offsetTop + (first ? first.offsetHeight : 20) + 4;
    const panel = $('#ictPanel');
    const ph = panel.hidden ? 0 : panel.offsetHeight, pw = panel.hidden ? 0 : panel.offsetWidth;
    const W = chart.timeScale().width();
    const key = [pane, scale, timeH, qTop, ph, pw, W, S.ict.biasPos, lg.offsetHeight].join('|');
    if (key === uiPos.key) return;
    uiPos.key = key;
    $('#quickTrade').style.top = qTop + 'px';
    lg.style.maxWidth = Math.max(240, W - 24 - (pw && (S.ict.biasPos || 'tr') === 'tr' ? pw + 12 : 0)) + 'px';
    $('#replayBar').style.bottom = (timeH + 10) + 'px';
    const sb = $('#scaleBtns');
    sb.style.minWidth = scale + 'px'; sb.style.height = timeH + 'px';
    $('#btnScrollRt').style.right = (scale + 10) + 'px';
    $('#btnScrollRt').style.bottom = (timeH + 62) + 'px';
    if (panel.hidden || scale <= 0) return;
    const pos = S.ict.biasPos || 'tr', below = lg.offsetTop + lg.offsetHeight + 46;
    let css;
    if (pos === 'br') css = { top: Math.max(8, pane - ph - 60), right: scale + 8 };
    else if (pos === 'tl') css = { top: below, left: 10 };
    else if (pos === 'bl') css = { top: Math.max(8, pane - ph - 60), left: 10 };
    else css = { top: 8, right: scale + 8 };
    panel.style.top = css.top + 'px';
    panel.style.right = css.right != null ? css.right + 'px' : 'auto';
    panel.style.left = css.left != null ? css.left + 'px' : 'auto';
  }

  // --------------------------------------------------------- drawings
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
  const FIB_COL = ['#787B86', '#F23645', '#FF9800', '#4CAF50', '#089981', '#00BCD4', '#787B86', '#2962FF'];
  const DRAW_COLORS = ['#2962FF', '#F23645', '#089981', '#FF9800', '#9C27B0', '#00BCD4', '#E91E63', '#FFEB3B', '#787B86', '#FFFFFF', '#131722', '#4CAF50'];
  const TOOL_DEFAULT = { trend: '#2962FF', ray: '#2962FF', hline: '#2962FF', vline: '#2962FF', rect: '#9C27B0', text: '#2962FF', fib: '#787B86', measure: '#2962FF' };
  const isPlan = d => d.type === 'long' || d.type === 'short';
  const twoPoint = d => d.type === 'trend' || d.type === 'rect' || d.type === 'fib' || d.type === 'measure';
  function planMetrics(d) {
    const spec = E.INSTRUMENTS[S.inst], pv = spec.pointValue * S.qty;
    const risk = Math.abs(d.entry - d.stop), reward = Math.abs(d.target - d.entry);
    return { risk, reward, rr: risk > 0 ? reward / risk : 0, riskUsd: risk * pv, rewardUsd: reward * pv };
  }
  function drawingGeom(d) {
    if (d.type === 'hline' || d.type === 'ray' || d.type === 'text') return { x1: timeToX(d.p1.t), y: priceToY(d.p1.p) };
    if (d.type === 'vline') return { x1: timeToX(d.p1.t) };
    if (isPlan(d)) return { x1: timeToX(d.t1), x2: timeToX(d.t2), yE: priceToY(d.entry), yS: priceToY(d.stop), yT: priceToY(d.target) };
    return { x1: timeToX(d.p1.t), y1: priceToY(d.p1.p), x2: timeToX(d.p2.t), y2: priceToY(d.p2.p) };
  }
  function barsBetween(t1, t2) {
    const a = st.agg;
    if (!a) return 0;
    return Math.round((E.toET(t2) - E.toET(t1)) / a.tfSec);
  }
  function rangeVolume(t1, t2) {
    const a = st.agg;
    if (!a) return 0;
    const lo = E.toET(Math.min(t1, t2)), hi = E.toET(Math.max(t1, t2));
    let v = 0;
    for (let i = 0; i < a.time.length; i++) if (a.time[i] >= lo && a.time[i] <= hi) v += a.v[i];
    return v;
  }
  function renderDrawing(ctx, d, W, H, sel) {
    const g = drawingGeom(d), col = d.color || TOOL_DEFAULT[d.type] || C.blue, lw = d.width || (d.type === 'trend' ? 2 : 1);
    ctx.save();
    if (d.type === 'hline') {
      if (bad(g.y)) { ctx.restore(); return; }
      hLine(ctx, 0, W, g.y, col, lw);
      if (sel) handle(ctx, W / 2, g.y, col);
    } else if (d.type === 'ray') {
      if (bad(g.x1, g.y)) { ctx.restore(); return; }
      hLine(ctx, g.x1, W, g.y, col, lw);
      if (sel) handle(ctx, g.x1, g.y, col);
    } else if (d.type === 'vline') {
      if (bad(g.x1)) { ctx.restore(); return; }
      vLine(ctx, g.x1, 0, H, col, lw);
      if (sel) handle(ctx, g.x1, H / 2, col);
    } else if (d.type === 'text') {
      if (bad(g.x1, g.y)) { ctx.restore(); return; }
      ctx.font = `400 14px ${FONT}`; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
      ctx.fillStyle = col; ctx.fillText(d.text || 'Text', g.x1, g.y);
      if (sel) { const w = ctx.measureText(d.text || 'Text').width; ctx.strokeStyle = col; ctx.setLineDash([3, 3]); ctx.strokeRect(g.x1 - 3, g.y - 19, w + 6, 22); }
    } else if (d.type === 'trend') {
      if (bad(g.x1, g.y1, g.x2, g.y2)) { ctx.restore(); return; }
      ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
      if (sel) { handle(ctx, g.x1, g.y1, col); handle(ctx, g.x2, g.y2, col); }
    } else if (d.type === 'rect') {
      if (bad(g.x1, g.y1, g.x2, g.y2)) { ctx.restore(); return; }
      const x = Math.min(g.x1, g.x2), y = Math.min(g.y1, g.y2), w = Math.abs(g.x2 - g.x1), h = Math.abs(g.y2 - g.y1);
      ctx.fillStyle = rgba(col, 0.2); ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
      if (sel) { handle(ctx, g.x1, g.y1, col); handle(ctx, g.x2, g.y2, col); handle(ctx, g.x1, g.y2, col); handle(ctx, g.x2, g.y1, col); }
    } else if (d.type === 'fib') {
      if (bad(g.x1, g.y1, g.x2, g.y2)) { ctx.restore(); return; }
      const xa = Math.min(g.x1, g.x2), xb = Math.max(g.x1, g.x2, xa + 60);
      const lv = FIB.map((L, k) => { const price = d.p2.p + (d.p1.p - d.p2.p) * L; return { L, k, price, y: priceToY(price) }; });
      for (let k = 0; k < lv.length - 1; k++) {
        const a = lv[k], b = lv[k + 1];
        if (bad(a.y, b.y)) continue;
        ctx.fillStyle = rgba(FIB_COL[k + 1], 0.12); ctx.fillRect(xa, Math.min(a.y, b.y), xb - xa, Math.abs(b.y - a.y));
      }
      ctx.font = `400 11px ${FONT}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
      for (const v of lv) {
        if (bad(v.y)) continue;
        hLine(ctx, xa, xb, v.y, FIB_COL[v.k], 1);
        ctx.fillStyle = FIB_COL[v.k];
        ctx.fillText(`${v.L} (${fmtPx(v.price)})`, xa - 4, v.y);
      }
      ctx.strokeStyle = rgba('#787B86', 0.8); ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
      ctx.setLineDash([]);
      if (sel) { handle(ctx, g.x1, g.y1); handle(ctx, g.x2, g.y2); }
    } else if (d.type === 'measure') {
      if (bad(g.x1, g.y1, g.x2, g.y2)) { ctx.restore(); return; }
      const up = d.p2.p >= d.p1.p, mc = up ? C.blue : C.down;
      const x = Math.min(g.x1, g.x2), y = Math.min(g.y1, g.y2), w = Math.abs(g.x2 - g.x1), h = Math.abs(g.y2 - g.y1);
      ctx.fillStyle = rgba(mc, 0.2); ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = mc; ctx.lineWidth = 1;
      const xm = (g.x1 + g.x2) / 2, ym = (g.y1 + g.y2) / 2;
      ctx.beginPath(); ctx.moveTo(xm, g.y1); ctx.lineTo(xm, g.y2); ctx.moveTo(g.x1, ym); ctx.lineTo(g.x2, ym); ctx.stroke();
      const dp = d.p2.p - d.p1.p, bars = barsBetween(d.p1.t, d.p2.t), mins = Math.round((d.p2.t - d.p1.t) / 60);
      const dur = Math.abs(mins) >= 60 ? `${Math.floor(Math.abs(mins) / 60)}h ${Math.abs(mins) % 60}m` : `${Math.abs(mins)}m`;
      const txt = `${dp >= 0 ? '' : MINUS}${Math.abs(dp).toFixed(2)} (${(dp / d.p1.p * 100).toFixed(2)}%) ${Math.round(dp / tick())}\n${bars} bars, ${dur}\nVol ${fmtVol(rangeVolume(d.p1.t, d.p2.t))}`;
      box(ctx, xm, up ? y - 6 : y + h + 6, txt, mc, '#fff', { align: 'center', valign: up ? 'bottom' : 'top', size: 12, padY: 4 });
    } else if (isPlan(d)) {
      if (bad(g.x1, g.x2, g.yE, g.yS, g.yT)) { ctx.restore(); return; }
      const x = Math.min(g.x1, g.x2), w = Math.max(10, Math.abs(g.x2 - g.x1));
      ctx.fillStyle = rgba(C.up, 0.2); ctx.fillRect(x, Math.min(g.yE, g.yT), w, Math.abs(g.yT - g.yE));
      ctx.fillStyle = rgba(C.down, 0.2); ctx.fillRect(x, Math.min(g.yE, g.yS), w, Math.abs(g.yS - g.yE));
      hLine(ctx, x, x + w, g.yE, '#787B86', 1);
      const m = planMetrics(d), long = d.type === 'long';
      const pct = v => (v / d.entry * 100).toFixed(2) + '%';
      const tTxt = `Target: ${m.reward.toFixed(2)} (${pct(m.reward)}) ${Math.round(m.reward / tick())}, Amount: ${money(m.rewardUsd)}`;
      const sTxt = `Stop: ${m.risk.toFixed(2)} (${pct(m.risk)}) ${Math.round(m.risk / tick())}, Amount: ${money(m.riskUsd)}`;
      const last = st.broker && st.broker.last ? st.broker.last.price : d.entry;
      const open = (last - d.entry) * (long ? 1 : -1) * E.INSTRUMENTS[S.inst].pointValue * S.qty;
      const cTxt = `${long ? 'Long' : 'Short'} ${S.qty} ${SYM[S.inst]} · Risk/Reward Ratio: ${m.rr.toFixed(2)}${sel ? ` · Open P&L ${money(open)}` : ''}`;
      const xc = x + w / 2;
      box(ctx, xc, long ? g.yT - 4 : g.yT + 4, tTxt, C.up, '#fff', { align: 'center', valign: long ? 'bottom' : 'top' });
      box(ctx, xc, long ? g.yS + 4 : g.yS - 4, sTxt, C.down, '#fff', { align: 'center', valign: long ? 'top' : 'bottom' });
      if (sel) box(ctx, xc, g.yE, cTxt, rgba('#787B86', 0.95), '#fff', { align: 'center' });
      if (sel) { handle(ctx, x, g.yE); handle(ctx, x, g.yS, C.down); handle(ctx, x, g.yT, C.up); handle(ctx, x + w, g.yE); }
    }
    ctx.restore();
  }
  function distToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
    let t = L ? ((px - x1) * dx + (py - y1) * dy) / L : 0;
    t = clamp(t, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }
  // A drawing is grabbed by its lines, edges and handles. Inside a box (rectangle, Fibonacci,
  // long/short planner) the chart still pans; a plain click there selects the drawing, and once
  // it is selected you can drag it by its body.
  function hitDrawing(d, x, y) {
    const g = drawingGeom(d), near = (ax, ay) => ax != null && ay != null && Math.hypot(x - ax, y - ay) <= 8;
    const onH = (x0, x1, yy) => !bad(yy) && Math.abs(y - yy) <= 5 && x >= Math.min(x0, x1) - 4 && x <= Math.max(x0, x1) + 4;
    const onV = (xx, y0, y1) => !bad(xx) && Math.abs(x - xx) <= 5 && y >= Math.min(y0, y1) - 4 && y <= Math.max(y0, y1) + 4;
    if (d.type === 'hline') return !bad(g.y) && Math.abs(y - g.y) <= 6 ? { handle: null, cursor: 'ns-resize', part: 'edge' } : null;
    if (d.type === 'ray') {
      if (bad(g.x1, g.y)) return null;
      if (near(g.x1, g.y)) return { handle: 'p1', cursor: 'move', part: 'handle' };
      return Math.abs(y - g.y) <= 6 && x >= g.x1 - 4 ? { handle: null, cursor: 'move', part: 'edge' } : null;
    }
    if (d.type === 'vline') return !bad(g.x1) && Math.abs(x - g.x1) <= 6 ? { handle: null, cursor: 'ew-resize', part: 'edge' } : null;
    if (d.type === 'text') {
      if (bad(g.x1, g.y)) return null;
      return x >= g.x1 - 4 && x <= g.x1 + Math.max(30, (d.text || 'Text').length * 8) && y >= g.y - 20 && y <= g.y + 4 ? { handle: null, cursor: 'move', part: 'edge' } : null;
    }
    if (isPlan(d)) {
      if (bad(g.x1, g.x2, g.yE, g.yS, g.yT)) return null;
      const x0 = Math.min(g.x1, g.x2), x1 = x0 + Math.max(10, Math.abs(g.x2 - g.x1));
      if (near(x0, g.yE)) return { handle: 'entry', cursor: 'move', part: 'handle' };
      if (near(x0, g.yS)) return { handle: 'stop', cursor: 'ns-resize', part: 'handle' };
      if (near(x0, g.yT)) return { handle: 'target', cursor: 'ns-resize', part: 'handle' };
      if (near(x1, g.yE)) return { handle: 'right', cursor: 'ew-resize', part: 'handle' };
      if (onH(x0, x1, g.yS)) return { handle: 'stop', cursor: 'ns-resize', part: 'edge' };
      if (onH(x0, x1, g.yT)) return { handle: 'target', cursor: 'ns-resize', part: 'edge' };
      if (onH(x0, x1, g.yE)) return { handle: null, cursor: 'move', part: 'edge' };
      const top = Math.min(g.yS, g.yT), btm = Math.max(g.yS, g.yT);
      return x >= x0 && x <= x1 && y >= top && y <= btm ? { handle: null, cursor: 'move', part: 'body' } : null;
    }
    if (bad(g.x1, g.y1, g.x2, g.y2)) return null;
    if (near(g.x1, g.y1)) return { handle: 'p1', cursor: 'pointer', part: 'handle' };
    if (near(g.x2, g.y2)) return { handle: 'p2', cursor: 'pointer', part: 'handle' };
    if (d.type === 'rect' && near(g.x1, g.y2)) return { handle: 'c12', cursor: 'pointer', part: 'handle' };
    if (d.type === 'rect' && near(g.x2, g.y1)) return { handle: 'c21', cursor: 'pointer', part: 'handle' };
    if (d.type === 'trend') return distToSeg(x, y, g.x1, g.y1, g.x2, g.y2) <= 6 ? { handle: null, cursor: 'move', part: 'edge' } : null;
    if (d.type === 'rect' || d.type === 'measure') {
      const x0 = Math.min(g.x1, g.x2), x1 = Math.max(g.x1, g.x2), y0 = Math.min(g.y1, g.y2), y1 = Math.max(g.y1, g.y2);
      if (onH(x0, x1, y0) || onH(x0, x1, y1) || onV(x0, y0, y1) || onV(x1, y0, y1)) return { handle: null, cursor: 'move', part: 'edge' };
      return x > x0 && x < x1 && y > y0 && y < y1 ? { handle: null, cursor: 'move', part: 'body' } : null;
    }
    if (d.type === 'fib') {
      const xa = Math.min(g.x1, g.x2), xb = Math.max(g.x1, g.x2, xa + 60);
      for (const L of FIB) {
        const yy = priceToY(d.p2.p + (d.p1.p - d.p2.p) * L);
        if (onH(xa, xb, yy)) return { handle: null, cursor: 'move', part: 'edge' };
      }
      if (distToSeg(x, y, g.x1, g.y1, g.x2, g.y2) <= 5) return { handle: null, cursor: 'move', part: 'edge' };
      return x >= xa && x <= xb && y >= Math.min(g.y1, g.y2) && y <= Math.max(g.y1, g.y2) ? { handle: null, cursor: 'move', part: 'body' } : null;
    }
    return null;
  }
  /** Lines, edges and handles of any drawing win over the inside of another; topmost first. */
  function drawingAt(x, y) {
    if (st.hideDraw) return null;
    let body = null;
    for (let k = st.drawings.length - 1; k >= 0; k--) {
      const h = hitDrawing(st.drawings[k], x, y);
      if (!h) continue;
      if (h.part !== 'body') return Object.assign({ d: st.drawings[k] }, h);
      if (!body) body = Object.assign({ d: st.drawings[k] }, h);
    }
    return body;
  }
  class DrawingPrimitive {
    constructor() {
      this.req = null;
      this.views = [{ zOrder: () => 'top', renderer: () => ({ draw: tg => this.draw(tg) }) }];
    }
    attached(p) { this.req = p.requestUpdate; }
    detached() { this.req = null; }
    paneViews() { return this.views; }
    draw(tg) {
      positionChartUi();
      if (!st.agg) return;
      tg.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
        if (!st.hideDraw) for (const d of st.drawings) renderDrawing(ctx, d, mediaSize.width, mediaSize.height, d.id === st.selected);
        if (st.creating) renderDrawing(ctx, st.creating.d, mediaSize.width, mediaSize.height, true);
      });
    }
    hitTest(x, y) {
      if (st.tool !== 'cursor') return { externalId: 'tool', zOrder: 'top', cursorStyle: 'crosshair' };
      const h = drawingAt(x, y);
      if (!h || (h.part === 'body' && h.d.id !== st.selected)) return null; // the inside of an unselected box pans
      return { externalId: 'drawing', zOrder: 'top', cursorStyle: h.cursor };
    }
  }
  function requestOverlays() {
    for (const p of [overlay, drawPrim, ictPrim, gexPrim, axisPrim]) if (p && p.req) p.req();
  }
  function pushUndo() {
    st.undo.push(JSON.stringify(st.drawings));
    if (st.undo.length > 60) st.undo.shift();
  }
  function undoDraw() {
    if (!st.undo.length) { toast('Nothing to undo.'); return; }
    st.drawings = JSON.parse(st.undo.pop());
    st.selected = null;
    requestOverlays(); updateDrawActions();
  }

  // ------------------------------------------------ chart interaction
  function localPt(e) {
    const r = $('#chart').getBoundingClientRect();
    const p = e.touches && e.touches.length ? e.touches[0] : e.changedTouches && e.changedTouches.length ? e.changedTouches[0] : e;
    return { x: p.clientX - r.left, y: p.clientY - r.top };
  }
  function inMain(p) {
    if (!chart) return false;
    const w = chart.timeScale().width(), h = chart.panes()[0].getHeight();
    return p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h;
  }
  function block(e) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); }
  const newId = () => Math.random().toString(36).slice(2, 9);
  const UI_SEL = '#drawActions, #dropHint, #quickTrade, #ictPanel, #replayBar, #ctxMenu, #textEdit, #scaleBtns, #btnScrollRt, #legend';

  function onChartDown(e) {
    if (!st.agg || (e.type === 'mousedown' && e.button !== 0)) return;
    if (e.target && e.target.closest && e.target.closest(UI_SEL) && !(st.tool !== 'cursor' && e.target.closest('#legend'))) return;
    hideCtx();
    const p = localPt(e);
    if (!inMain(p)) return;
    st.lastPt = p;
    if (st.tempMeasure) { st.drawings = st.drawings.filter(d => d.id !== st.tempMeasure); st.tempMeasure = null; requestOverlays(); }
    if (st.pickPrice) {
      block(e);
      const price = yToPrice(p.y);
      if (price != null) { st.ticketPrice = snapTick(price); renderTicket(); }
      setPickPrice(false);
      return;
    }
    if (e.shiftKey && st.tool === 'cursor') { block(e); st.tool = 'measure'; st.measureTemp = true; creationDown(p); return; }
    if (st.tool !== 'cursor') { block(e); creationDown(p); return; }
    const oh = overlay.find(p.x, p.y);
    if (oh) {
      block(e);
      if (oh.part === 'close') overlayClose(oh);
      else if (oh.drag) st.drag = { src: 'ovl', hit: oh, start: p, moved: false };
      return;
    }
    const dh = drawingAt(p.x, p.y);
    if (dh && dh.part === 'body' && dh.d.id !== st.selected) {
      st.pendingSel = { id: dh.d.id, start: p };
      return;
    }
    if (dh) {
      block(e);
      select(dh.d.id);
      st.drag = { src: 'draw', id: dh.d.id, handle: dh.handle, start: p, orig: JSON.parse(JSON.stringify(dh.d)), moved: false, snap: JSON.stringify(st.drawings) };
      return;
    }
    if (st.selected) select(null);
  }
  function onWindowMove(e) {
    if (!st.creating && !st.drag) return;
    const p = localPt(e);
    st.lastPt = p;
    if (st.creating) { creationMove(p); if (e.cancelable && e.type === 'touchmove') e.preventDefault(); return; }
    const D = st.drag;
    if (e.cancelable) e.preventDefault();
    if (Math.abs(p.x - D.start.x) + Math.abs(p.y - D.start.y) > 3) D.moved = true;
    if (!D.moved) return;
    if (D.src === 'ovl') {
      const price = yToPrice(p.y);
      if (price != null) { overlay.drag = { kind: D.hit.kind, id: D.hit.id, price: snapTick(price) }; requestOverlays(); }
    } else moveDrawing(D, p);
  }
  function onWindowUp(e) {
    if (st.creating) { creationUp(); return; }
    if (st.pendingSel) {
      const ps = st.pendingSel, p = e ? localPt(e) : ps.start;
      st.pendingSel = null;
      if (Math.abs(p.x - ps.start.x) + Math.abs(p.y - ps.start.y) <= 4 && st.drawings.some(d => d.id === ps.id)) select(ps.id);
    }
    const D = st.drag;
    if (!D) return;
    st.drag = null;
    if (D.src === 'ovl') {
      const od = overlay.drag;
      overlay.drag = null;
      if (od && D.moved) commitOverlayDrag(od);
      requestOverlays();
    } else {
      if (D.moved) { st.undo.push(D.snap); if (st.undo.length > 60) st.undo.shift(); }
      updateDrawActions();
    }
  }
  function onChartHover(e) {
    if (st.creating && st.creating.phase === 'click') creationMove(localPt(e));
  }

  function defaultPlanDist() {
    const a = st.agg;
    const at = E.atr(a.h.slice(-60), a.l.slice(-60), a.c.slice(-60), 14);
    const v = at[at.length - 1];
    return Math.max(2, snapTick(isFinite(v) ? v * 3 : 20));
  }
  function creationDown(p) {
    const t = xToTime(p.x), price = magnetPrice(p);
    if (t == null || price == null) return;
    const type = st.tool;
    if (type === 'hline' || type === 'ray' || type === 'vline') { addDrawing({ id: newId(), type, p1: { t, p: price }, color: TOOL_DEFAULT[type], width: 1 }); return; }
    if (type === 'text') { const d = { id: newId(), type, p1: { t, p: price }, text: 'Text', color: TOOL_DEFAULT.text }; addDrawing(d); editText(d); return; }
    if (type === 'long' || type === 'short') {
      const dist = defaultPlanDist(), s = type === 'long' ? 1 : -1;
      addDrawing({ id: newId(), type, t1: t, t2: t + st.agg.tfSec * 36, entry: price, stop: snapTick(price - s * dist), target: snapTick(price + s * 2 * dist) });
      return;
    }
    if (st.creating) { st.creating.d.p2 = { t, p: price }; commitCreating(); return; }
    st.creating = { d: { id: newId(), type, p1: { t, p: price }, p2: { t, p: price }, color: TOOL_DEFAULT[type], width: type === 'trend' ? 2 : 1 }, down: p, phase: 'drag' };
    requestOverlays();
  }
  function creationMove(p) {
    const c = st.creating, t = xToTime(p.x);
    if (t == null) return;
    const raw = yToPrice(p.y);
    const pr = c.d.type === 'measure' ? (raw == null ? null : snapTick(raw)) : magnetPrice(p);
    if (pr == null) return;
    c.d.p2 = { t, p: pr };
    requestOverlays();
  }
  function creationUp() {
    const c = st.creating;
    if (c.phase !== 'drag') return;
    const p = st.lastPt || c.down;
    if (Math.hypot(p.x - c.down.x, p.y - c.down.y) > 6) commitCreating();
    else c.phase = 'click';
  }
  function commitCreating() {
    const d = st.creating.d;
    st.creating = null;
    if (st.measureTemp) {
      // a shift-drag measurement stays until the next click
      st.measureTemp = false;
      st.drawings.push(d);
      st.tempMeasure = d.id;
      setTool('cursor');
      requestOverlays();
      return;
    }
    addDrawing(d);
  }
  function addDrawing(d) {
    pushUndo();
    st.drawings.push(d);
    setTool('cursor');
    select(d.id);
  }
  function moveDrawing(D, p) {
    const d = st.drawings.find(x => x.id === D.id);
    if (!d) return;
    const o = D.orig, h = D.handle;
    const t = xToTime(p.x), price = magnetPrice(p);
    const p0 = yToPrice(D.start.y), p1 = yToPrice(p.y);
    if (t == null || price == null || p0 == null || p1 == null) return;
    const dp = snapTick(p1 - p0);
    const l0 = chart.timeScale().coordinateToLogical(D.start.x), l1 = chart.timeScale().coordinateToLogical(p.x);
    const dt = (l0 != null && l1 != null ? Math.round(l1 - l0) : 0) * st.agg.tfSec;
    if (d.type === 'hline') d.p1.p = snapTick(o.p1.p + dp);
    else if (d.type === 'vline') d.p1.t = o.p1.t + dt;
    else if (d.type === 'ray' || d.type === 'text') { if (h === 'p1') d.p1 = { t, p: price }; else d.p1 = { t: o.p1.t + dt, p: snapTick(o.p1.p + dp) }; }
    else if (isPlan(d)) {
      const s = d.type === 'long' ? 1 : -1, tk = tick();
      if (h === 'entry') { d.entry = price; d.t1 = t; if ((d.entry - d.stop) * s <= 0) d.stop = snapTick(d.entry - s * tk); if ((d.target - d.entry) * s <= 0) d.target = snapTick(d.entry + s * tk); if (d.t2 <= d.t1) d.t2 = d.t1 + st.agg.tfSec * 10; }
      else if (h === 'stop') d.stop = (d.entry - price) * s > 0 ? price : snapTick(d.entry - s * tk);
      else if (h === 'target') d.target = (price - d.entry) * s > 0 ? price : snapTick(d.entry + s * tk);
      else if (h === 'right') d.t2 = Math.max(t, d.t1 + st.agg.tfSec * 2);
      else { d.t1 = o.t1 + dt; d.t2 = o.t2 + dt; d.entry = snapTick(o.entry + dp); d.stop = snapTick(o.stop + dp); d.target = snapTick(o.target + dp); }
    } else {
      if (h === 'p1') d.p1 = { t, p: price };
      else if (h === 'p2') d.p2 = { t, p: price };
      else if (h === 'c12') { d.p1 = { t, p: d.p1.p }; d.p2 = { t: d.p2.t, p: price }; }
      else if (h === 'c21') { d.p2 = { t, p: d.p2.p }; d.p1 = { t: d.p1.t, p: price }; }
      else { d.p1 = { t: o.p1.t + dt, p: snapTick(o.p1.p + dp) }; d.p2 = { t: o.p2.t + dt, p: snapTick(o.p2.p + dp) }; }
    }
    requestOverlays();
    updateDrawActions();
  }
  function select(id) {
    st.selected = id;
    requestOverlays();
    updateDrawActions();
  }
  function deleteSelected() {
    if (!st.selected) return;
    pushUndo();
    st.drawings = st.drawings.filter(d => d.id !== st.selected);
    select(null);
  }
  function editText(d) {
    const g = drawingGeom(d), box = $('#textEdit'), input = $('#textInput');
    if (bad(g.x1, g.y)) return;
    box.style.left = Math.round(g.x1 - 4) + 'px';
    box.style.top = Math.round(g.y - 26) + 'px';
    box.hidden = false;
    input.value = d.text === 'Text' ? '' : d.text;
    input.dataset.id = d.id;
    input.focus();
  }
  function finishText(commit) {
    const box = $('#textEdit'), input = $('#textInput');
    if (box.hidden) return;
    box.hidden = true;
    const d = st.drawings.find(x => x.id === input.dataset.id);
    if (!d) return;
    const v = input.value.trim();
    if (commit && v) d.text = v;
    else if (!v && d.text === 'Text') st.drawings = st.drawings.filter(x => x !== d);
    requestOverlays(); updateDrawActions();
  }
  let palOpen = false;
  function updateDrawActions() {
    const bar = $('#drawActions');
    const d = st.drawings.find(x => x.id === st.selected);
    if (!d || !st.agg || st.drag || st.hideDraw) { bar.hidden = true; palOpen = false; return; }
    const g = drawingGeom(d);
    let xr, yt;
    if (d.type === 'hline') { xr = chart.timeScale().width() / 2 + 20; yt = g.y; }
    else if (d.type === 'vline') { xr = g.x1; yt = 40; }
    else if (d.type === 'ray' || d.type === 'text') { xr = g.x1; yt = g.y; }
    else if (isPlan(d)) { xr = Math.min(g.x1, g.x2); yt = Math.min(g.yE, g.yS, g.yT); }
    else { xr = Math.min(g.x1, g.x2); yt = Math.min(g.y1, g.y2); }
    if (bad(xr, yt)) { bar.hidden = true; return; }
    const col = d.color || TOOL_DEFAULT[d.type] || C.blue;
    let html = '';
    if (!isPlan(d) && d.type !== 'fib' && d.type !== 'measure') html += `<button type="button" data-act="color" aria-label="Colour" data-tip="Colour"><span class="swatch" style="background:${col}"></span></button>`;
    if (!isPlan(d) && d.type !== 'text' && d.type !== 'measure' && d.type !== 'fib') html += `<button type="button" data-act="width" aria-label="Line width" data-tip="Line width"><span class="wline" style="height:${d.width || 1}px"></span>${d.width || 1}px</button>`;
    if (d.type === 'text') html += `<button type="button" data-act="edit">Edit text</button>`;
    if (isPlan(d)) html += `<button type="button" class="primary" data-act="order">${ICONS.order}Place order</button>`;
    html += `<span class="sep"></span><button type="button" data-act="delete" aria-label="Delete" data-tip="Delete · Del">${ICONS.trash}</button>`;
    if (palOpen) html += `<div class="draw-pal">${DRAW_COLORS.map(c => `<button type="button" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}</div>`;
    bar.innerHTML = html;
    bar.hidden = false;
    const bw = bar.offsetWidth, W = chart.timeScale().width();
    bar.style.left = Math.round(clamp((W - bw) / 2, 4, Math.max(4, W - bw - 4))) + 'px';
    bar.style.top = '8px';
  }
  function setTool(t) {
    st.tool = t;
    TV.classList.toggle('drawing', t !== 'cursor');
    if (t !== 'cursor') { setPickPrice(false); select(null); }
    st.creating = null;
    $$('#tools [data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
    requestOverlays();
  }

  // right-click: trade at that price, a line, or reset the view
  function showCtx(e) {
    if (!st.agg || !chart) return;
    const p = localPt(e);
    if (!inMain(p)) return;
    e.preventDefault();
    const price = snapTick(yToPrice(p.y));
    if (!isFinite(price)) return;
    const b = st.broker, q = b && b.last ? E.bQuote(b) : null, live = b && !st.ended;
    const qty = S.qty, sym = SYM[S.inst];
    const buyType = q && price < q.ask ? 'limit' : 'stop', sellType = q && price > q.bid ? 'limit' : 'stop';
    const menu = $('#ctxMenu');
    menu.innerHTML =
      `<button type="button" class="mi buy" data-ctx="buy" data-type="${buyType}" data-price="${price}" ${live ? '' : 'disabled'}>Buy ${qty} ${sym} @ ${fmtPx(price)} ${buyType}</button>` +
      `<button type="button" class="mi sell" data-ctx="sell" data-type="${sellType}" data-price="${price}" ${live ? '' : 'disabled'}>Sell ${qty} ${sym} @ ${fmtPx(price)} ${sellType}</button>` +
      `<div class="msep"></div>` +
      `<button type="button" class="mi" data-ctx="hline" data-price="${price}">Horizontal line at ${fmtPx(price)}</button>` +
      `<button type="button" class="mi" data-ctx="reset">Reset chart view<span class="k">Alt+R</span></button>` +
      `<button type="button" class="mi" data-ctx="gex">${S.gex.on ? 'Hide' : 'Show'} GEX levels</button>` +
      (st.drawings.length ? `<button type="button" class="mi" data-ctx="clear">Remove ${st.drawings.length} drawing${st.drawings.length > 1 ? 's' : ''}</button>` : '');
    menu.hidden = false;
    const wrap = $('#chartWrap').getBoundingClientRect();
    menu.style.left = clamp(p.x, 4, wrap.width - menu.offsetWidth - 4) + 'px';
    menu.style.top = clamp(p.y, 4, wrap.height - menu.offsetHeight - 4) + 'px';
    menu.dataset.t = String(xToTime(p.x) || 0);
  }
  function hideCtx() { const m = $('#ctxMenu'); if (m && !m.hidden) m.hidden = true; }
  function onCtx(e) {
    const btn = e.target.closest('[data-ctx]');
    if (!btn || btn.disabled) return;
    const a = btn.dataset.ctx, price = +btn.dataset.price;
    hideCtx();
    if (a === 'buy' || a === 'sell') placeAt(a === 'buy' ? 1 : -1, btn.dataset.type, price);
    else if (a === 'hline') { pushUndo(); st.drawings.push({ id: newId(), type: 'hline', p1: { t: +$('#ctxMenu').dataset.t, p: price }, color: TOOL_DEFAULT.hline, width: 1 }); requestOverlays(); }
    else if (a === 'reset') resetView();
    else if (a === 'gex') { S.gex.on = !S.gex.on; saveSettings(); if (S.gex.on) loadGex(); requestOverlays(); renderGexWidget(); updateLegend(); }
    else if (a === 'clear') { pushUndo(); st.drawings = []; select(null); }
  }
  function resetView() {
    if (!chart || !st.agg) return;
    chart.priceScale('right').applyOptions({ autoScale: true });
    fitRecent();
    renderScaleBtns();
  }

  // overlay actions
  function overlayClose(h) {
    const b = st.broker;
    if (!b || st.ended) return;
    if (h.kind === 'order') { E.bCancel(b, h.id); toast('Order cancelled.'); }
    else if (h.kind === 'osl' || h.kind === 'otp') { const o = b.orders.find(x => x.id === h.id); if (o) o[h.kind === 'osl' ? 'sl' : 'tp'] = null; }
    else if (h.kind === 'pos') { const f = E.bFlatten(b, 'Manual'); if (f) onFills([f]); }
    else if (h.kind === 'sl') E.bSetBrackets(b, null, undefined);
    else if (h.kind === 'tp') E.bSetBrackets(b, undefined, null);
    afterBrokerChange();
  }
  function commitOverlayDrag(od) {
    const b = st.broker;
    if (!b || st.ended) return;
    if (od.kind === 'order') {
      const r = E.bModify(b, od.id, od.price);
      if (!r.ok) toast(r.error, 'bad');
      else if (r.fill) onFills([r.fill]);
    } else if (od.kind === 'pos') {
      // dragging the position line out sets a target on the winning side, a stop on the losing side
      const p = b.pos;
      if (!p || od.price === p.avg) return;
      const prof = (od.price - p.avg) * p.side > 0;
      const r = prof ? E.bSetBrackets(b, undefined, od.price) : E.bSetBrackets(b, od.price, undefined);
      if (!r.ok) toast(r.error, 'bad');
    } else if (od.kind === 'sl' || od.kind === 'tp') {
      const r = od.kind === 'sl' ? E.bSetBrackets(b, od.price, undefined) : E.bSetBrackets(b, undefined, od.price);
      if (!r.ok) toast(r.error, 'bad');
    } else {
      const o = b.orders.find(x => x.id === od.id);
      if (o) {
        const dist = (o.price - od.price) * o.side;
        if (od.kind === 'osl') { if (dist > 0) o.sl = dist; else toast('A stop has to sit on the losing side of the entry price.', 'bad'); }
        else { if (-dist > 0) o.tp = -dist; else toast('A target has to sit on the winning side of the entry price.', 'bad'); }
      }
    }
    afterBrokerChange();
  }

  // ================================================================ replay
  function datasetFor(kind) {
    if (kind === 'csv' && st.csv) return st.csv.ds;
    if (kind === 'real' && st.real && realAvailable()) return st.real;
    return st.sample;
  }
  function setDataset(kind) {
    const ds = datasetFor(kind);
    st.ds = ds;
    st.dayIndex = new Map(ds.days.map((d, i) => [d, i]));
    S.dataset = ds.kind;
    saveSettings();
    renderDataChip();
    const di = $('#dayInput');
    di.min = ds.days[0];
    di.max = ds.days[ds.days.length - 1];
  }
  /** Leaving a session early: close out, save the journal, book the day on the account. */
  function closeOutCurrent() {
    const b = st.broker;
    if (!b || st.ended) return;
    if (b.pos || b.orders.length) {
      const f = E.bEndSession(b);
      if (f) toast('Position closed when you left the session.', 'warn');
    }
    st.ended = true;
    if (b.trades.length) {
      for (const t of b.trades) if (!t.after) t.after = E.afterExitNote(t, st.rep.bars, st.rep.sessionEnd - 1, st.rep.baseSec);
      saveJournal(true);
    }
    bookDay();
  }
  // Real days are fetched before they open: the day plus CONTEXT_DAYS earlier
  // sessions, from memory, then this browser's cache, then /api/bars.
  async function ensureReal(ds, dayIdx) {
    const need = ds.days.slice(Math.max(0, dayIdx - CONTEXT_DAYS), dayIdx + 1);
    for (const d of need) {
      if (ds.has(d)) continue;
      const v = await IDB.get('real:NQ:' + d);
      if (v && v.t && v.t.length) ds.put(d, v);
    }
    const missing = need.filter(d => !ds.has(d));
    if (missing.length) {
      if (!realAvailable()) throw new Error('Add your Databento API key under Data to load real days.');
      let res, body = null;
      try {
        res = await fetch(`/api/bars?symbol=NQ&from=${missing[0]}&to=${missing[missing.length - 1]}`, { headers: keyHeaders(), credentials: 'same-origin' });
        body = await res.json().catch(() => null);
      } catch (e) { throw new Error('Could not reach the server. Check your connection and try again.'); }
      if (!res.ok || !body || !body.bars) throw new Error((body && body.error) || `Could not load real data (error ${res.status}).`);
      const b = body.bars;
      const bars = { t: Float64Array.from(b.t), o: Float64Array.from(b.o), h: Float64Array.from(b.h), l: Float64Array.from(b.l), c: Float64Array.from(b.c), v: Float64Array.from(b.v) };
      const byDay = new Map(E.splitSessions(bars).map(([d, a, z]) => [d, E.sliceBars(bars, a, z)]));
      for (const d of need) {
        if (ds.has(d)) continue;
        const s = byDay.get(d) || E.emptyBars();
        ds.put(d, s);
        if (s.t.length >= 30) IDB.put('real:NQ:' + d, s);
      }
    }
    need.forEach(d => ds.touch(d));
  }
  function showLoading(text) {
    const el = $('#chartEmpty');
    el.textContent = text;
    el.classList.add('busy');
    el.hidden = false;
  }
  function hideLoading() {
    const el = $('#chartEmpty');
    el.classList.remove('busy');
    if (st.rep) el.hidden = true;
  }
  let openSeq = 0;
  /**
   * Open a day on the current dataset. Resolves true when loaded, null when the day has no data,
   * false on error, and 'stale' when a newer request (another day or data source) took over.
   */
  async function openDay(dayIdx, blind, quiet) {
    const ds = st.ds;
    if (!ds || dayIdx < 0 || dayIdx >= ds.days.length) return false;
    const seq = ++openSeq;
    if (ds.kind !== 'real') { st.loading = false; hideLoading(); loadSession(dayIdx, blind); return true; }
    const date = ds.days[dayIdx];
    st.loading = true;
    showLoading(blind ? 'Loading a real session…' : `Loading ${dayLabel(date)}…`);
    try {
      await ensureReal(ds, dayIdx);
    } catch (e) {
      if (seq !== openSeq || destroyed) return 'stale';
      st.loading = false;
      hideLoading();
      toast((e && e.message) || 'Could not load real data.', 'bad');
      if (!st.rep) fallbackToSample(false);
      return false;
    }
    if (seq !== openSeq || destroyed || st.ds !== ds) return 'stale';
    st.loading = false;
    hideLoading();
    if (ds.session(dayIdx).t.length < 30) {
      if (!quiet) toast(`No trading data for ${blind ? 'that day' : dayLabel(date)}. The market was probably closed.`, 'warn');
      return null;
    }
    loadSession(dayIdx, blind);
    return true;
  }
  function fallbackToSample(random) {
    setDataset('sample');
    if (random) randomDay(); else loadSession(st.ds.days.length - 1, false);
  }
  async function openLatest() {
    const n = st.ds.days.length;
    for (let i = n - 1; i >= Math.max(0, n - 6); i--) {
      const r = await openDay(i, false, true);
      if (r !== null) return r;
    }
    return false;
  }
  function newBroker() {
    const b = E.createBroker(instSpec(), { quotes: true, fillMode: S.fillMode, extraSlip: S.extraSlip, conservative: true });
    b.onOpen = onPositionOpen;
    b.onClose = onTradeClosed;
    return b;
  }
  function loadSession(dayIdx, blind) {
    if (!st.ds || dayIdx < 0 || dayIdx >= st.ds.days.length) return;
    pause();
    closeOutCurrent();
    st.dayIdx = dayIdx;
    st.rep = E.assembleReplay(st.ds, dayIdx, CONTEXT_DAYS);
    st.rep.kind = st.ds.kind;
    if (S.tf * 60 < st.rep.baseSec) S.tf = st.rep.baseSec / 60;
    const startIdx = E.indexAtEtMinute(st.rep, S.start);
    st.cursor = Math.max(0, startIdx - 1);
    st.part = null;
    st.clockT = st.rep.bars.t[st.cursor] + st.rep.baseSec;
    st.ended = false;
    st.blindActive = !!blind;
    st.broker = newBroker();
    const B = st.rep.bars;
    E.bMark(st.broker, B.c[st.cursor], B.t[st.cursor] + st.rep.baseSec, st.cursor);
    st.sessionId = newUuid();
    st.startedAt = Date.now();
    st.openRows.clear();
    st.lastTradeId = null;
    st.drawings = []; st.undo = []; st.selected = null; st.creating = null; st.drag = null; st.tempMeasure = null;
    st.ticketPrice = null;
    st.hoverIdx = null;
    st.realMinutes = 0; st.synthMinutes = 0;
    if (st.sec.date !== st.rep.date) st.sec = { date: st.rep.date, parts: new Map() };
    st.locked = null;
    startAccountDay();
    rebuildAgg();
    renderAll();
    fitRecent();
    $('#chartEmpty').hidden = true;
    renderSessionControls();
    renderStripStatic();
    renderEverything();
    loadGex();
    ensureParts(st.clockT);
  }

  // ---------------------------------------------------- candles in the making
  // st.agg holds the chart's candles. The minute being played (st.part) is merged into the last
  // candle second by second; when the minute ends its official bar replaces the running values.
  function rebuildAgg() {
    st.agg = E.aggregate(st.rep.bars, 0, st.cursor - (st.part ? 1 : 0), tfSec());
    st.aggBase = null;
    if (st.part && st.part.agg) { aggBegin(st.part.i); aggSet(st.part.agg); }
  }
  function aggBegin(i) {
    const a = st.agg, B = st.rep.bars, b = E.bucketStart(B.t[i], a.tfSec), n = a.time.length;
    if (n && a.time[n - 1] === b) st.aggBase = { merged: true, o: a.o[n - 1], h: a.h[n - 1], l: a.l[n - 1], c: a.c[n - 1], v: a.v[n - 1] };
    else {
      a.time.push(b); a.utc.push(B.t[i] - (E.toET(B.t[i]) - b));
      a.o.push(B.o[i]); a.h.push(B.o[i]); a.l.push(B.o[i]); a.c.push(B.o[i]); a.v.push(0); a.first.push(i);
      st.aggBase = { merged: false };
    }
  }
  function aggSet(x) {
    const a = st.agg, n = a.time.length - 1, base = st.aggBase;
    if (!base || n < 0) return;
    if (base.merged) { a.h[n] = Math.max(base.h, x.h); a.l[n] = Math.min(base.l, x.l); a.c[n] = x.c; a.v[n] = base.v + x.v; }
    else { a.o[n] = x.o; a.h[n] = x.h; a.l[n] = x.l; a.c[n] = x.c; a.v[n] = x.v; }
  }

  // ------------------------------------------------------ seconds for a minute
  const sessionOpen = () => E.etToUtc(E.addDays(st.rep.date, -1), 18, 0);
  const partOf = t => Math.floor((t - sessionOpen()) / PART_SEC);
  const wantRealTicks = () => !!st.rep && st.rep.kind === 'real' && S.ticks.real && realAvailable();
  function ensureParts(t) {
    if (!wantRealTicks() || !st.rep) return;
    const p = partOf(t);
    const end = sessionOpen() + (p + 1) * PART_SEC;
    for (const q of [p, p + 1]) {
      if (q < 0 || q > 11 || st.sec.parts.has(q)) continue;
      if (q === p || end - t < 900) loadPart(q);
    }
  }
  async function loadPart(q) {
    const date = st.rep.date, key = `sec:NQ:${date}:${q}`;
    st.sec.parts.set(q, 'loading');
    let w = await IDB.get(key);
    if (!w) {
      try {
        const res = await fetch(`/api/ticks?symbol=NQ&date=${date}&part=${q}`, { headers: keyHeaders(), credentials: 'same-origin' });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body || !body.sec) throw new Error((body && body.error) || 'error ' + res.status);
        w = body.sec;
        if (w.n > 0) IDB.put(key, w);
      } catch (e) {
        if (st.sec.date === date) st.sec.parts.set(q, 'error');
        if (!st.tickErrShown) { st.tickErrShown = true; toast('Second-by-second data did not load, so the replay fills in each minute instead. ' + ((e && e.message) || ''), 'warn'); }
        return;
      }
    }
    if (destroyed || st.sec.date !== date) return;
    st.sec.parts.set(q, T.decodeSeconds(w));
    renderDataChip();
  }
  function reconcile(s, bar) {
    const n = s.t.length;
    s.o[0] = bar.o; s.c[n - 1] = bar.c;
    let hi = -Infinity, lo = Infinity, ih = 0, il = 0;
    for (let k = 0; k < n; k++) {
      s.h[k] = clamp(Math.max(s.h[k], s.o[k], s.c[k]), bar.l, bar.h);
      s.l[k] = clamp(Math.min(s.l[k], s.o[k], s.c[k]), bar.l, bar.h);
      s.o[k] = clamp(s.o[k], bar.l, bar.h); s.c[k] = clamp(s.c[k], bar.l, bar.h);
      if (s.h[k] > hi) { hi = s.h[k]; ih = k; }
      if (s.l[k] < lo) { lo = s.l[k]; il = k; }
    }
    if (hi < bar.h) s.h[ih] = bar.h;
    if (lo > bar.l) s.l[il] = bar.l;
    return s;
  }
  function secondsFor(i) {
    const B = st.rep.bars, base = st.rep.baseSec;
    const bar = { t: B.t[i], o: B.o[i], h: B.h[i], l: B.l[i], c: B.c[i], v: B.v[i] };
    if (i >= st.rep.sessionStart && wantRealTicks()) {
      const src = st.sec.parts.get(partOf(bar.t));
      if (src && typeof src === 'object') {
        const r = T.realSeconds(src, bar.t, base);
        if (r) { st.realMinutes++; return reconcile(r, bar); }
      }
    }
    st.synthMinutes++;
    return T.syntheticSeconds(bar, tick(), base);
  }

  // ---------------------------------------------------------- the market clock
  function startMinute(i) {
    st.cursor = i;
    st.part = { i, s: secondsFor(i), k: 0, micro: [], agg: null };
    ensureParts(st.rep.bars.t[i]);
  }
  function queueSecond(p, whole) {
    const s = p.s, k = p.k++, ts = s.t[k];
    const f = T.fastness((s.h[k] - s.l[k]) / tick(), 1);
    if (whole) { p.micro.push({ at: ts + 1, o: s.o[k], h: s.h[k], l: s.l[k], c: s.c[k], v: s.v[k], dur: 1, fast: f }); return; }
    const steps = T.microSteps(s.o[k], s.h[k], s.l[k], s.c[k]);
    steps.forEach((m, j) => p.micro.push({ at: ts + (j + 1) / steps.length, o: m.o, h: m.h, l: m.l, c: m.c, v: s.v[k] / steps.length, dur: 1 / steps.length, fast: f }));
  }
  function applyTick(m) {
    const p = st.part;
    const fills = E.bOnBar(st.broker, { t: m.at, o: m.o, h: m.h, l: m.l, c: m.c, v: m.v, idx: p.i, dur: m.dur, fast: m.fast });
    if (!p.agg) { aggBegin(p.i); p.agg = { o: m.o, h: m.h, l: m.l, c: m.c, v: m.v }; }
    else { const x = p.agg; if (m.h > x.h) x.h = m.h; if (m.l < x.l) x.l = m.l; x.c = m.c; x.v += m.v; }
    aggSet(p.agg);
    st.dirty = true;
    return fills;
  }
  function finishMinute() {
    const p = st.part, B = st.rep.bars, i = p.i;
    if (!p.agg) { aggBegin(i); p.agg = { o: B.o[i], h: B.h[i], l: B.l[i], c: B.c[i], v: 0 }; }
    aggSet({ o: B.o[i], h: B.h[i], l: B.l[i], c: B.c[i], v: B.v[i] });
    st.part = null;
    st.aggBase = null;
    st.dirty = true;
  }
  /** Play the market forward to time `target` (UTC seconds). Returns the fills on the way. */
  function advanceTo(target, whole, stopOnFill) {
    const B = st.rep.bars, base = st.rep.baseSec, out = [];
    for (let n = 0; n < 400000 && !st.ended; n++) {
      const p = st.part;
      if (p && p.micro.length) {
        if (p.micro[0].at > target) break;
        const fl = applyTick(p.micro.shift());
        if (fl.length) { out.push(...fl); if (stopOnFill) { st.clockT = Math.max(st.clockT, fl[0].time); return out; } }
        continue;
      }
      if (p && p.k < p.s.t.length) {
        if (p.s.t[p.k] > target) break;
        queueSecond(p, whole);
        continue;
      }
      if (p) {
        if (B.t[p.i] + base > target) break;
        finishMinute();
        continue;
      }
      const ni = st.cursor + 1;
      if (ni >= st.rep.sessionEnd) { endSession(); break; }
      if (B.t[ni] >= target) break; // a minute starting exactly now has not traded yet
      startMinute(ni);
    }
    if (!st.ended) st.clockT = Math.max(st.clockT, target);
    return out;
  }
  /** While nothing trades (a pause in the data), jump the clock to the next bar. */
  function skipQuiet() {
    if (st.part || st.ended) return;
    const ni = st.cursor + 1;
    if (ni >= st.rep.sessionEnd) return;
    const next = st.rep.bars.t[ni];
    if (next - st.clockT > 90) st.clockT = next - 1;
  }
  let raf = 0, lastTs = 0;
  function loop(ts) {
    if (!st.playing || destroyed) return;
    const dt = lastTs ? Math.min(0.25, (ts - lastTs) / 1000) : 0;
    lastTs = ts;
    skipQuiet();
    const fills = advanceTo(st.clockT + dt * S.speedX, S.speedX > 10, S.pauseFill);
    if (st.dirty) { st.dirty = false; renderStep(); scheduleUI(); }
    if (fills.length) {
      onFills(fills);
      if (S.pauseFill && st.playing) { pause(); toast('Paused: an order filled.', 'warn'); }
    } else if (st.broker && st.broker.pos) checkRules();
    if (st.playing) raf = requestAnimationFrame(loop);
  }
  function play() {
    if (!st.rep || st.ended || st.playing) return;
    st.playing = true; lastTs = 0;
    raf = requestAnimationFrame(loop);
    renderTransport();
  }
  function pause() {
    if (!st.playing) return;
    st.playing = false;
    cancelAnimationFrame(raf);
    renderTransport();
  }
  const togglePlay = () => st.playing ? pause() : play();
  function afterJump(fills) {
    if (st.dirty) { st.dirty = false; renderStep(); }
    if (fills.length) onFills(fills); else afterBrokerChange();
    scheduleUI();
  }
  /** Forward: to the close of the current candle on the chart's timeframe. */
  function stepBar() {
    if (!st.rep || st.ended) return;
    pause();
    const tf = st.agg.tfSec;
    let fills = [];
    for (let guard = 0; guard < 8 && !st.ended; guard++) {
      const t0 = Math.floor(st.clockT), w = E.toET(t0);
      const end = t0 + (E.bucketStart(t0, tf) + tf - w);
      const before = st.cursor + ':' + (st.part ? st.part.k : -1);
      fills = fills.concat(advanceTo(end, true, false));
      if (st.cursor + ':' + (st.part ? st.part.k : -1) !== before || st.ended) break;
      skipQuiet();
    }
    afterJump(fills);
  }
  function skipTo(etMin) {
    if (!st.rep || st.ended) return;
    const target = E.indexAtEtMinute(st.rep, etMin);
    const tT = st.rep.bars.t[target];
    if (tT <= st.clockT + 1) { toast('That time has already passed in this session.'); return; }
    pause();
    const fills = advanceTo(tT, true, S.pauseFill);
    afterJump(fills);
    if (S.pauseFill && fills.length) toast('Stopped early: an order filled.', 'warn');
  }
  function endSession() {
    if (!st.rep || st.ended) return;
    pause();
    const b = st.broker;
    const f = E.bEndSession(b);
    st.ended = true;
    if (st.part) finishMinute();
    if (st.cursor < st.rep.sessionEnd - 1) {
      for (let i = st.cursor + 1; i < st.rep.sessionEnd; i++) E.aggPush(st.agg, st.rep.bars, i);
      st.cursor = st.rep.sessionEnd - 1;
    }
    st.clockT = st.rep.bars.t[st.cursor] + st.rep.baseSec;
    b.last = { price: st.rep.bars.c[st.cursor], time: st.clockT, idx: st.cursor };
    if (f) onFills([f]);
    for (const t of b.trades) t.after = E.afterExitNote(t, st.rep.bars, st.rep.sessionEnd - 1, st.rep.baseSec);
    chart.applyOptions(chartOptions());
    renderAll();
    renderSessionControls();
    const rec = bookDay();
    renderEverything();
    saveJournal(true);
    showSummary(rec);
  }

  // broker hooks
  function onPositionOpen(p) {
    const idx = Math.max(0, st.part ? st.part.i - 1 : p.openIdx);
    try {
      p.ctx = E.entryContext(st.rep.bars, idx, st.rep.baseSec);
      p.ctx.price = p.avg;
    } catch (e) { p.ctx = null; }
  }
  function onTradeClosed(t) {
    const tr = st.broker.trades, prev = tr.length > 1 ? tr[tr.length - 2] : null;
    t.notes = E.coachNotes(t, prev, Math.round(st.rep.baseSec / 60));
    if (t.slippage >= 2) t.notes.push({ key: 'slip', tone: 'info', text: `You gave up about ${t.slippage.toFixed(0)} ticks to the spread and slippage on this trade. Market orders in fast moves cost more; a limit order gets you the price you ask for, or no fill.` });
    st.lastTradeId = t.id;
    saveJournal(false);
  }
  function onFills(fills) {
    for (const f of fills) {
      if (f.closed) {
        const t = f.closed;
        toast(`${t.side === 1 ? 'Long' : 'Short'} closed · ${t.reason}: ${fmtUsd(t.net)}${t.r != null ? ' (' + fmtR(t.r) + ')' : ''}`, t.net > 0 ? 'good' : 'bad');
      }
      if (f.opened || !f.closed) toast(`${f.side === 1 ? 'Bought' : 'Sold'} ${f.qty} ${SYM[S.inst]} @ ${fmtPx(f.price)} · ${f.reason.toLowerCase()}${f.slip > 0.5 ? ` · ${f.slip.toFixed(0)} tick${f.slip >= 1.5 ? 's' : ''} slippage` : ''}`);
    }
    if (S.sound && fills.length) clickSound(fills.some(f => f.closed && f.closed.net < 0) ? 'bad' : 'good');
    updateMarkers();
    checkRules();
    afterBrokerChange();
  }
  function afterBrokerChange() {
    requestOverlays();
    renderTicket();
    renderAccount();
    renderCoach();
    renderPanels();
    renderStripMarks();
    renderEvalWidget();
    renderEvalBadge();
  }

  // ---------------------------------------------------------- account rules
  function startAccountDay() {
    st.dayStartBal = acct.balance;
    if (acct.status === 'active') P.startDay(acct, st.rep.date);
    else acct.day = null;
    st.locked = acct.status === 'failed' ? 'failed' : acct.status === 'passed' && ruled() ? 'passed' : null;
  }
  const dayStart = () => (st.dayStartBal != null ? st.dayStartBal : acct.balance);
  const equityNow = () => dayStart() + (st.broker ? st.broker.realized + E.unrealized(st.broker) : 0);
  /** Check the evaluation rules against live equity; on a breach, flatten and lock trading. */
  function checkRules() {
    if (!ruled() || !acct.day || !st.broker || st.ended) return;
    const r = P.onEquity(acct, equityNow(), st.clockT);
    if (!r) return;
    const b = st.broker;
    E.bCancelAll(b);
    const f = b.pos ? E.bFlatten(b, r.kind === 'fail' ? 'Account limit' : 'Daily limit') : null;
    st.locked = r.kind === 'fail' ? 'failed' : 'daily';
    saveAcct();
    pause();
    if (f) { updateMarkers(); }
    afterBrokerChange();
    renderEvalBadge();
    openModal(`<h2 id="mTitle">${r.kind === 'fail' ? 'Evaluation failed' : 'Daily loss limit hit'}</h2><div class="sub">${esc(acct.rules.name)}</div>` +
      `<p style="margin:0;font-size:14px;line-height:1.5">${esc(r.reason)} ${f ? 'Your position was closed at ' + fmtPx(f.price) + ' and working orders were cancelled.' : 'Working orders were cancelled.'}</p>` +
      (r.kind === 'fail' ? '<p class="hint" style="margin:0">Start a new account from the account menu when you are ready. Review the trades in the History tab first.</p>' : '<p class="hint" style="margin:0">You can keep watching the session, but no new orders until the next day.</p>') +
      `<div class="actions"><button type="button" class="btn" data-m="acct">Account</button><button type="button" class="btn primary" data-m="close">OK</button></div>`, 'alert');
  }
  /** Book the session on the account. Days only count when you traded. */
  function bookDay() {
    const b = st.broker;
    if (!acct.day || !b) return null;
    if (!b.fills.length) { acct.day = null; return null; }
    const rec = P.endDay(acct, b.realized, Date.now());
    saveAcct();
    renderEvalBadge();
    return rec;
  }
  function canSend(side, qty) {
    if (!ruled()) return { ok: true };
    const p = st.broker && st.broker.pos;
    const cur = p ? p.side * p.qty : 0;
    return P.canTrade(acct, S.inst, Math.abs(cur + side * qty));
  }
  function newAccount(preset, balance) {
    if (preset) S.acct.preset = preset;
    if (balance) S.acct.balance = clamp(Math.round(balance), 1000, 1e7);
    saveSettings();
    const had = st.rep && !st.ended;
    if (had) closeOutCurrent();
    acct = freshAccount(); acct.v = 1;
    saveAcct();
    if (had) loadSession(st.dayIdx, st.blindActive);
    renderEvalBadge(); renderAccount(); renderEvalWidget(); renderPanels();
    toast(`New account: ${acct.rules.name}.`, 'good');
  }

  // ---------------------------------------------------------------- GEX
  async function loadGex() {
    const rep = st.rep;
    if (!rep) return;
    const date = rep.date, seq = ++st.gexReq;
    st.gex = { date, status: 'loading', data: null, error: null };
    renderGexWidget();
    if (rep.kind === 'csv') { st.gex = { date, status: 'off', data: null, error: 'GEX levels need Nasdaq-100 options data, so they are only for the practice days and real NQ days.' }; renderGexWidget(); requestOverlays(); return; }
    if (rep.kind === 'sample') {
      const B = rep.bars, prev = rep.sessionStart > 0 ? B.c[rep.sessionStart - 1] : B.o[rep.sessionStart];
      const data = sampleGex(date, prev, E.etToUtc(date, 9, 30));
      if (seq !== st.gexReq) return;
      st.gex = { date, status: 'ready', data, error: null };
      afterGex();
      return;
    }
    if (!S.gex.on) { st.gex = { date, status: 'idle', data: null, error: null }; renderGexWidget(); return; }
    let data = await IDB.get('gex:' + date);
    if (!data) {
      try {
        const res = await fetch(`/api/gex?date=${date}`, { headers: keyHeaders(), credentials: 'same-origin' });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body || !body.levels) throw new Error((body && body.error) || `GEX levels could not be calculated (error ${res.status}).`);
        data = body;
        IDB.put('gex:' + date, data);
      } catch (e) {
        if (seq !== st.gexReq || destroyed) return;
        st.gex = { date, status: 'error', data: null, error: (e && e.message) || 'GEX levels could not be calculated.' };
        renderGexWidget();
        return;
      }
    }
    if (seq !== st.gexReq || destroyed) return;
    st.gex = { date, status: 'ready', data: anchorGex(data), error: null };
    afterGex();
  }
  /** Line the levels up with the contract on the chart (it may differ from the options' future in roll week). */
  function anchorGex(d) {
    const rep = st.rep;
    if (!d.futures || !d.futures.length || !rep || rep.sessionStart <= 0) return d;
    const close = rep.bars.c[rep.sessionStart - 1];
    let best = d.futures[0];
    for (const f of d.futures) if (Math.abs(f.settle - close) < Math.abs(best.settle - close)) best = f;
    const shift = best.settle - d.ref;
    if (!shift) return d;
    const mv = x => (x == null ? x : x + shift);
    return Object.assign({}, d, {
      shifted: shift, ref: d.ref + shift, callWall: mv(d.callWall), putWall: mv(d.putWall), zeroGamma: mv(d.zeroGamma),
      levels: d.levels.map(L => Object.assign({}, L, { price: L.price + shift })),
      profile: d.profile.map(([k, c, p]) => [k + shift, c, p])
    });
  }
  function afterGex() { renderGexWidget(); requestOverlays(); updateLegend(); }

  // ============================================================== UI render
  let uiQueued = false, lastSlowUi = 0;
  function scheduleUI() {
    if (uiQueued) return;
    uiQueued = true;
    requestAnimationFrame(now => {
      uiQueued = false;
      if (destroyed) return;
      renderClock(); renderStrip(); renderQuickTrade();
      // the panels with lots of text update a few times a second while playing
      if (!st.playing || now - lastSlowUi > 120) {
        lastSlowUi = now;
        renderTicket(); renderAccount(); updateLegend(); renderScrollBtn(); renderEvalBadge();
        if (st.tab === 'positions') renderPositionsPanel();
        if (st.selected) updateDrawActions();
        if (S.layout.widget === 'eval') renderEvalWidget();
      }
    });
  }
  function renderEverything() {
    renderHeader(); renderTransport(); renderClock(); renderStrip(); renderStripMarks(); renderTicket(); renderAccount(); renderCoach();
    renderPanels(); updateLegend(); renderQuickTrade(); renderEvalBadge(); renderGexWidget(); renderEvalWidget(); renderScaleBtns();
  }
  function renderHeader() {
    $('#symText').textContent = SYM[S.inst];
    $$('#tfGroup [data-tf]').forEach(x => x.setAttribute('aria-pressed', String(+x.dataset.tf === S.tf)));
    const more = $('#btnTfMore');
    const fav = [1, 5, 15, 60].includes(S.tf);
    more.innerHTML = fav ? '<svg viewBox="0 0 10 10" aria-hidden="true" class="caret"><path d="M2 3.5 5 6.5 8 3.5"/></svg>' : `${tfText(S.tf)}<svg viewBox="0 0 10 10" aria-hidden="true" class="caret"><path d="M2 3.5 5 6.5 8 3.5"/></svg>`;
    more.style.width = fav ? '' : 'auto';
    more.style.padding = fav ? '' : '0 6px';
    more.setAttribute('aria-pressed', String(!fav));
    $('#btnChartType').innerHTML = ICONS[S.chartType] || ICONS.candles;
    $('#replayLabel').textContent = !st.rep ? 'Replay' : isBlind() ? 'Hidden day' : shortDay(st.rep.date);
  }
  const tfText = tf => (tf >= 60 ? tf / 60 + 'h' : tf + 'm');
  function renderDataChip() {
    const kind = st.ds && st.ds.kind;
    const ticks = kind === 'real' && S.ticks.real ? ' · 1s' : '';
    $('#dataLabel').textContent = kind === 'csv' ? st.ds.label : kind === 'real' ? 'CME data' + ticks : 'Practice data';
    $('#dataDot').classList.toggle('real', kind === 'csv' || kind === 'real');
    updateLegend();
  }
  function renderSessionControls() {
    const blind = isBlind();
    const di = $('#dayInput');
    di.hidden = blind;
    $('#hiddenDay').hidden = !blind;
    if (!blind && st.rep) di.value = st.rep.date;
    $('#chkBlind').checked = S.blind;
    $('#startSel').value = String(S.start);
    renderHeader();
  }
  function renderTransport() {
    const playing = st.playing, can = !!st.rep && !st.ended;
    const pb = $('#btnPlay');
    pb.classList.toggle('on', playing);
    pb.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    pb.dataset.tip = playing ? 'Pause · Space' : 'Play · Space';
    pb.disabled = !can;
    $('#btnStep').disabled = !can;
    $('#btnEnd').disabled = !can;
    $('#btnJump').disabled = !can;
    $('#speedText').textContent = S.speedX + 'x';
  }
  function renderClock() {
    if (!st.rep) return;
    $('#clockTime').textContent = etHMS(st.clockT);
    const dateTxt = isBlind() ? 'Hidden day' : shortDay(st.rep.date);
    $('#clockDate').textContent = (st.ended ? 'Ended · ' : '') + dateTxt + ' · New York';
  }
  const SEGS = [
    { a: 0, b: 540, name: 'Asia' }, { a: 540, b: 870, name: 'London' }, { a: 870, b: 930, name: 'Pre-market' },
    { a: 930, b: 1080, name: 'NY AM', rth: true }, { a: 1080, b: 1170, name: 'Lunch', rth: true },
    { a: 1170, b: 1320, name: 'NY PM', rth: true }, { a: 1320, b: 1380, name: 'After the close' }
  ];
  function renderStripStatic() {
    $('#stripTrack').innerHTML = SEGS.map(s => `<div class="strip-seg${s.rth ? ' rth' : ''}" style="width:${(s.b - s.a) / 13.8}%" title="${esc(s.name)}"></div>`).join('');
  }
  function stripFrac() {
    if (!st.rep || st.cursor < st.rep.sessionStart) return 0;
    return clamp((st.clockT - sessionOpen()) / 82800, 0, 1);
  }
  function renderStrip() {
    const f = stripFrac();
    $('#stripFill').style.width = (f * 100) + '%';
    $('#stripCursor').style.left = (f * 100) + '%';
    $('#strip').setAttribute('aria-valuenow', String(Math.round(f * 1380)));
    $('#strip').setAttribute('aria-valuetext', st.rep ? etHM(st.clockT) + ' New York time' : '');
  }
  function renderStripMarks() {
    const el = $('#stripMarks'), b = st.broker;
    if (!b || !st.rep) { el.innerHTML = ''; return; }
    const t0 = sessionOpen();
    el.innerHTML = b.fills.filter(f => f.time >= t0).map(f =>
      `<span class="strip-mark" style="left:${clamp((f.time - t0) / 828, 0, 100)}%;background:${f.side === 1 ? C.blue : C.down}"></span>`).join('');
  }

  // order panel
  function lastPrice() { return st.broker && st.broker.last ? st.broker.last.price : null; }
  function quote() { return st.broker && st.broker.last ? E.bQuote(st.broker) : null; }
  function renderTicket() {
    const spec = E.INSTRUMENTS[S.inst], q = quote(), active = !!st.broker && !st.ended;
    $('#ticketSym').textContent = SYM[S.inst];
    $('#instSpec').textContent = `${S.inst === 'NQ' ? 'E-mini' : 'Micro E-mini'} Nasdaq-100 · $${spec.pointValue}/pt`;
    $('#tkBid').textContent = q ? fmtPx(q.bid) : '—';
    $('#tkAsk').textContent = q ? fmtPx(q.ask) : '—';
    $('#tkSpread').textContent = q ? (q.ask - q.bid).toFixed(2) : '—';
    $$('#sideTabs [data-side]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.side === S.side)));
    $$('#typeGroup [data-type]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.type === S.type)));
    const priced = S.type !== 'market';
    $('#priceCtl').hidden = !priced;
    if (priced && st.ticketPrice == null && q) st.ticketPrice = S.side === 1 ? q.bid : q.ask;
    const qIn = $('#qtyIn'), pIn = $('#priceIn'), sIn = $('#slIn'), tIn = $('#tpIn');
    if (document.activeElement !== qIn) qIn.value = S.qty;
    if (document.activeElement !== pIn) pIn.value = st.ticketPrice != null ? fmtPx(st.ticketPrice) : '';
    if (document.activeElement !== sIn) sIn.value = S.sl;
    if (document.activeElement !== tIn) tIn.value = S.tp;
    $('#slOn').checked = S.slOn; $('#tpOn').checked = S.tpOn;
    sIn.disabled = !S.slOn; tIn.disabled = !S.tpOn;
    const pv = spec.pointValue * S.qty;
    $('#slUsd').textContent = S.slOn ? fmtUsdPlain(S.sl * pv) : 'pts';
    $('#tpUsd').textContent = S.tpOn ? fmtUsdPlain(S.tp * pv) : 'pts';
    const parts = [];
    parts.push(S.slOn ? `<span>Risk <b class="neg-txt">${fmtUsdPlain(S.sl * pv)}</b></span>` : '<span class="muted">No stop loss</span>');
    if (S.tpOn) parts.push(`<span>Reward <b class="pos-txt">${fmtUsdPlain(S.tp * pv)}</b></span>`);
    if (S.slOn && S.tpOn && S.sl > 0) parts.push(`<span>R:R <b>${(S.tp / S.sl).toFixed(2)}</b></span>`);
    $('#riskLine').innerHTML = parts.join('');
    const word = S.type === 'limit' ? 'LMT' : S.type === 'stop' ? 'STP' : 'MKT';
    const btn = $('#btnSubmit');
    btn.className = 'submit ' + (S.side === 1 ? 'buy' : 'sell');
    $('#submitMain').textContent = `${S.side === 1 ? 'Buy' : 'Sell'} ${S.qty} ${SYM[S.inst]} ${word}`;
    $('#submitSub').textContent = S.type === 'market' ? (q ? `at the ${S.side === 1 ? 'ask' : 'bid'} ≈ ${fmtPx(S.side === 1 ? q.ask : q.bid)}` : '') : `@ ${fmtPx(st.ticketPrice)}`;
    btn.disabled = !active || !!st.locked;
    const fill = { queue: 'queue position', touch: 'any touch', through: 'trade-through' }[S.fillMode];
    $('#orderInfo').innerHTML = `<span>Tick value</span><b>$${(spec.tick * spec.pointValue).toFixed(2)}</b><span>Commission per side</span><b>$${S.commission[S.inst].toFixed(2)}</b><span>Limit fills</span><b>${fill}</b>` +
      (ruled() ? `<span>Max size</span><b>${acct.rules.maxContracts[S.inst]} ${S.inst}</b>` : '');
    renderPosBox();
  }
  function renderPosBox() {
    const b = st.broker, box = $('#posBox'), spec = E.INSTRUMENTS[S.inst];
    if (!b || !b.pos) {
      const n = b ? b.orders.length : 0;
      box.innerHTML = `<div class="pos-head"><span class="pill flat">Flat</span><span class="muted" style="font-size:12px">${n ? n + ' working order' + (n > 1 ? 's' : '') : 'No position'}</span></div>`;
      return;
    }
    const p = b.pos, unreal = E.unrealized(b), pts = (b.last.price - p.avg) * p.side, riskPts = p.riskUsd != null ? p.riskUsd / (spec.pointValue * p.qty) : null;
    const rNow = riskPts ? pts / riskPts : null;
    box.innerHTML =
      `<div class="pos-head"><span class="pill ${p.side === 1 ? 'long' : 'short'}">${p.side === 1 ? 'Long' : 'Short'} ${p.qty}</span><span>@ ${fmtPrice(p.avg)}</span></div>` +
      `<dl class="kv-grid"><dt>Open P&amp;L</dt><dd class="${signCls(unreal)}">${fmtUsd(unreal)} · ${fmtPts(pts)}${rNow != null ? ' · ' + fmtR(rNow) : ''}</dd>` +
      `<dt>Stop loss</dt><dd>${p.sl != null ? fmtPrice(p.sl) : '<span class="muted">none</span>'}</dd>` +
      `<dt>Take profit</dt><dd>${p.tp != null ? fmtPrice(p.tp) : '<span class="muted">none</span>'}</dd></dl>` +
      `<div class="pos-actions"><button type="button" class="tbtn" data-pos="flatten">Close (F)</button><button type="button" class="tbtn" data-pos="reverse">Reverse</button>` +
      (p.sl == null ? `<button type="button" class="tbtn" data-pos="addsl">Add SL</button>` : '') +
      (p.tp == null ? `<button type="button" class="tbtn" data-pos="addtp">Add TP</button>` : '') + `</div>`;
  }
  function setPickPrice(on) {
    st.pickPrice = on;
    $('#btnPickPrice').setAttribute('aria-pressed', String(on));
    if (on) toast('Click the chart to set the order price.');
  }
  /** Send an order. type/price default to the order panel's. */
  function send(side, type, price, qtyOverride) {
    const b = st.broker;
    if (!b) return toast('Load a session first.', 'warn');
    if (st.ended) return toast('This session has ended. Restart it or pick another day.', 'warn');
    const qty = qtyOverride || S.qty;
    const ok = canSend(side, qty);
    if (!ok.ok) { toast(ok.error, 'bad'); return; }
    const req = { side, type, qty, price: type === 'market' ? null : price, sl: S.slOn ? S.sl : 0, tp: S.tpOn ? S.tp : 0 };
    const r = E.bPlace(b, req);
    if (!r.ok) { toast(r.error, 'bad'); return; }
    if (r.fill) onFills([r.fill]);
    else {
      toast(`Working: ${side === 1 ? 'buy' : 'sell'} ${type} ${qty} @ ${fmtPx(r.order.price)}${r.order.queue ? ` · about ${Math.round(r.order.queue)} contracts ahead of you` : ''}`);
      if (S.sound) clickSound('good');
      afterBrokerChange();
    }
  }
  const submit = () => send(S.side, S.type, st.ticketPrice);
  const submitMarket = side => send(side, 'market', null);
  function placeAt(side, type, price) { send(side, type, price); }
  function flatten() {
    const b = st.broker;
    if (!b || !b.pos || st.ended) return;
    const f = E.bFlatten(b, 'Manual');
    if (f) onFills([f]);
  }
  function posAction(act) {
    const b = st.broker;
    if (!b || !b.pos || st.ended) return;
    const p = b.pos, last = b.last.price;
    if (act === 'flatten') return flatten();
    if (act === 'reverse') {
      const ok = canSend(-p.side, p.qty * 2);
      if (!ok.ok) { toast(ok.error, 'bad'); return; }
      const f = E.bReverse(b); if (f) onFills([f]); return;
    }
    if (act === 'addsl') {
      let sl = snapTick(p.avg - p.side * S.sl);
      if ((last - sl) * p.side <= 0) sl = snapTick(last - p.side * S.sl);
      const r = E.bSetBrackets(b, sl, undefined); if (!r.ok) toast(r.error, 'bad');
    }
    if (act === 'addtp') {
      let tp = snapTick(p.avg + p.side * S.tp);
      if ((tp - last) * p.side <= 0) tp = snapTick(last + p.side * S.tp);
      const r = E.bSetBrackets(b, undefined, tp); if (!r.ok) toast(r.error, 'bad');
    }
    afterBrokerChange();
  }
  function renderQuickTrade() {
    const el = $('#quickTrade');
    const show = !!st.rep && S.quick && !st.ended;
    el.hidden = !show;
    if (!show) return;
    const q = quote(), inp = $('#qtQty');
    $('#qtBid').textContent = q ? fmtPx(q.bid) : '—';
    $('#qtAsk').textContent = q ? fmtPx(q.ask) : '—';
    $('#qtSpread').textContent = q ? (q.ask - q.bid).toFixed(2) : '';
    if (document.activeElement !== inp) inp.value = String(S.qty);
  }
  function renderScaleBtns() {
    if (!chart) return;
    const o = chart.priceScale('right').options();
    $$('#scaleBtns [data-scale]').forEach(b => {
      const k = b.dataset.scale;
      b.setAttribute('aria-pressed', String(k === 'auto' ? !!o.autoScale : k === 'log' ? o.mode === LWC.PriceScaleMode.Logarithmic : o.mode === LWC.PriceScaleMode.Percentage));
    });
  }
  function renderScrollBtn() {
    if (!chart || !st.agg) return;
    const sp = chart.timeScale().scrollPosition();
    $('#btnScrollRt').hidden = !(sp < -3);
    renderScaleBtns();
  }

  // account manager
  function renderAccount() {
    const b = st.broker;
    const realized = b ? b.realized : 0, unreal = b ? E.unrealized(b) : 0;
    const bal = dayStart() + realized, eq = bal + unreal;
    const kv = (k, v, cls) => `<div class="kv"><span>${k}</span><b class="${cls || ''}">${v}</b></div>`;
    let html = kv('Account balance', fmtUsdPlain(bal)) + kv('Equity', fmtUsdPlain(eq)) +
      kv('Realized P&amp;L', fmtUsd(realized), signCls(realized)) + kv('Unrealized P&amp;L', fmtUsd(unreal), signCls(unreal)) +
      kv('Commission', fmtUsdPlain(b ? b.commission : 0));
    if (ruled()) {
      const s = P.summary(acct, eq);
      if (s.targetLeft != null) html += kv('To target', fmtUsdPlain(s.targetLeft), s.targetLeft === 0 ? 'pos-txt' : '');
      html += kv('To drawdown limit', fmtUsdPlain(s.toFloor), s.toFloor < s.maxLoss * 0.25 ? 'neg-txt' : '');
      if (s.dailyLeft != null) html += kv('Daily loss left', fmtUsdPlain(s.dailyLeft), s.dailyLeft < s.dailyLoss * 0.25 ? 'neg-txt' : '');
    } else html += kv('Since start', fmtUsd(eq - acct.start), signCls(eq - acct.start));
    $('#acctSummary').innerHTML = html;
    $('#acctName').textContent = ruled() ? acct.rules.name.replace(' · ', ' — ') : `Paper trading · ${fmtUsdPlain(acct.start).replace('.00', '')}`;
  }
  function renderEvalBadge() {
    const el = $('#evalBadge');
    if (!ruled()) { el.hidden = true; return; }
    el.hidden = false;
    const s = P.summary(acct, st.broker && !st.ended ? equityNow() : acct.balance);
    el.dataset.state = s.status;
    if (s.status === 'failed') { el.innerHTML = `<b>Evaluation failed</b>`; return; }
    if (s.status === 'passed') { el.innerHTML = `<b>Evaluation passed</b>`; return; }
    el.innerHTML = `<b>Eval</b><span class="wide">Day ${s.days + (acct.day ? 1 : 0)}</span>` +
      (s.targetLeft != null ? `<span class="ok">${fmtUsdPlain(s.targetLeft).replace('.00', '')} to go</span>` : '') +
      `<span class="${s.toFloor < s.maxLoss * 0.3 ? 'bad' : 'warn'}">${fmtUsdPlain(s.toFloor).replace('.00', '')} drawdown left</span>`;
  }

  // bottom panels
  function renderPanels() {
    const b = st.broker;
    $('#cntPos').textContent = b && b.pos ? 1 : 0;
    $('#cntOrders').textContent = b ? b.orders.length : 0;
    $('#cntTrades').textContent = b ? b.trades.length : 0;
    if (st.tab === 'positions') renderPositionsPanel();
    else if (st.tab === 'orders') renderOrdersPanel();
    else if (st.tab === 'trades') renderTradesPanel();
    else if (st.tab === 'eval') renderEvalPanel();
    else if (st.tab === 'stats') renderStatsPanel();
    else renderJournal();
  }
  function setTab(tab) {
    st.tab = tab;
    $$('#tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    for (const k of ['positions', 'orders', 'trades', 'eval', 'stats', 'journal']) $('#panel-' + k).hidden = k !== tab;
    renderPanels();
  }
  const emptyHtml = html => `<div class="empty">${html}</div>`;
  const X_BTN = attrs => `<button type="button" class="tbtn x" ${attrs} aria-label="Close">${ICONS.close}</button>`;
  let posHtml = '';
  function renderPositionsPanel() {
    const el = $('#panel-positions'), b = st.broker;
    let html;
    if (!b || !b.pos) html = emptyHtml('<b>No open position.</b> Buy at the ask or sell at the bid with the buttons on the chart, the order panel, or B and S on the keyboard.');
    else {
      const p = b.pos, pv = b.inst.pointValue, last = b.last.price, u = E.unrealized(b);
      html = `<table class="tvt"><thead><tr><th>Symbol</th><th>Side</th><th class="n">Qty</th><th class="n">Avg fill price</th><th class="n">Take profit</th><th class="n">Stop loss</th><th class="n">Last price</th><th class="n">Unrealized P&amp;L</th><th class="n">P&amp;L, points</th><th class="n">Trade value</th><th></th></tr></thead><tbody>` +
        `<tr><td>${SYM[S.inst]}</td><td class="${p.side === 1 ? 'side-b' : 'side-s'}">${p.side === 1 ? 'Long' : 'Short'}</td><td class="n">${p.qty}</td><td class="n">${fmtPrice(p.avg)}</td>` +
        `<td class="n">${p.tp != null ? fmtPrice(p.tp) : '—'}</td><td class="n">${p.sl != null ? fmtPrice(p.sl) : '—'}</td><td class="n">${fmtPrice(last)}</td>` +
        `<td class="n ${signCls(u)}">${fmtUsd(u)}</td><td class="n ${signCls(u)}">${fmtPts((last - p.avg) * p.side)}</td><td class="n">${fmtUsdPlain(last * pv * p.qty)}</td>` +
        `<td class="n"><button type="button" class="tbtn" data-pos="reverse">Reverse</button> ${X_BTN('data-pos="flatten"')}</td></tr></tbody></table>`;
    }
    if (html !== posHtml) { el.innerHTML = html; posHtml = html; }
  }
  function renderOrdersPanel() {
    const el = $('#panel-orders'), b = st.broker;
    if (!b) { el.innerHTML = emptyHtml('Load a session to start trading.'); return; }
    let html = '';
    if (b.orders.length) {
      html += `<table class="tvt"><thead><tr><th>Symbol</th><th>Side</th><th>Type</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Take profit</th><th class="n">Stop loss</th><th class="n">Queue ahead</th><th>Status</th><th>Placed</th><th></th></tr></thead><tbody>` +
        b.orders.map(o => `<tr><td>${SYM[S.inst]}</td><td class="${o.side === 1 ? 'side-b' : 'side-s'}">${o.side === 1 ? 'Buy' : 'Sell'}</td><td>${o.type === 'limit' ? 'Limit' : 'Stop'}</td><td class="n">${o.qty}</td><td class="n">${fmtPrice(o.price)}</td>` +
          `<td class="n">${o.tp ? fmtPrice(o.price + o.side * o.tp) : '—'}</td><td class="n">${o.sl ? fmtPrice(o.price - o.side * o.sl) : '—'}</td>` +
          `<td class="n">${o.type === 'limit' && S.fillMode === 'queue' ? (o.queue > 0 ? '≈ ' + Math.ceil(o.queue) : 'front') : '—'}</td><td>Working</td><td>${etHMS(o.time)}</td><td class="n">${X_BTN(`data-cancel="${o.id}"`)}</td></tr>`).join('') +
        `</tbody></table>`;
    } else html += emptyHtml('<b>No working orders.</b> Pick Limit or Stop in the order panel, right-click the chart at a price, or drag a long or short planner onto the chart and place it from there.');
    if (b.fills.length) {
      html += `<table class="tvt" style="margin-top:6px"><thead><tr><th>Filled</th><th>Side</th><th class="n">Qty</th><th class="n">Fill price</th><th>How</th><th class="n">Slippage</th></tr></thead><tbody>` +
        b.fills.slice().reverse().map(f => `<tr><td>${etHMS(f.time)}</td><td class="${f.side === 1 ? 'side-b' : 'side-s'}">${f.side === 1 ? 'Buy' : 'Sell'}</td><td class="n">${f.qty}</td><td class="n">${fmtPrice(f.price)}</td><td>${f.reason}</td><td class="n">${f.slip > 0.5 ? f.slip.toFixed(0) + ' ticks' : '—'}</td></tr>`).join('') +
        `</tbody></table>`;
    }
    el.innerHTML = html;
  }
  function renderTradesPanel() {
    const el = $('#panel-trades'), b = st.broker;
    if (!b || !b.trades.length) { el.innerHTML = emptyHtml('<b>No closed trades yet.</b> Each round trip, from flat to flat, shows here with its excursions, R multiple, slippage and coaching notes.'); return; }
    const rows = b.trades.map((t, k) => {
      const open = st.openRows.has(t.id), notes = (t.notes || []).concat(t.after ? [t.after] : []);
      return `<tr class="trade-row" data-trade="${t.id}" aria-expanded="${open}"><td class="n">${k + 1}</td><td class="${t.side === 1 ? 'side-b' : 'side-s'}">${t.side === 1 ? 'Long' : 'Short'}</td><td class="n">${t.qty}</td>` +
        `<td>${etHMS(t.entryTime)}</td><td class="n">${fmtPrice(t.entry)}</td><td>${etHMS(t.exitTime)}</td><td class="n">${fmtPrice(t.exit)}</td>` +
        `<td class="n ${signCls(t.points)}">${fmtPts(t.points)}</td><td class="n ${signCls(t.net)}">${fmtUsd(t.net)}</td><td class="n">${fmtR(t.r)}</td>` +
        `<td class="n">${t.mae.toFixed(2)}</td><td class="n">${t.mfe.toFixed(2)}</td><td class="n">${t.slippage ? t.slippage.toFixed(0) : '0'}</td><td>${t.reason}</td><td class="n">${(open ? '▾' : '▸') + ' ' + notes.length}${t.ai ? ' · AI' : ''}</td></tr>` +
        (open ? `<tr class="note-row"><td></td><td colspan="14">${notes.length ? notesHtml(notes) : '<span class="muted">No notes on this trade.</span>'}${aiBlock(t)}</td></tr>` : '');
    }).join('');
    el.innerHTML = `<table class="tvt"><thead><tr><th class="n">#</th><th>Side</th><th class="n">Qty</th><th>Entry time</th><th class="n">Entry</th><th>Exit time</th><th class="n">Exit</th><th class="n">Points</th><th class="n">Net P&amp;L</th><th class="n">R</th><th class="n" title="Maximum adverse excursion, points">MAE</th><th class="n" title="Maximum favourable excursion, points">MFE</th><th class="n" title="Ticks lost to the spread and slippage">Slip</th><th>Exit</th><th class="n">Notes</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  function renderEvalPanel() {
    const el = $('#panel-eval');
    const r = acct.rules;
    if (!acct.days.length) {
      el.innerHTML = emptyHtml(ruled()
        ? `<b>${esc(r.name)}.</b> Each replay session you trade counts as one trading day. Pass by reaching the profit target without touching the drawdown limit${r.dailyLoss ? ' or the daily loss limit' : ''}.`
        : '<b>Paper account.</b> Your balance carries over from session to session. Switch to an evaluation account from the account menu to practise under prop firm rules.');
      return;
    }
    el.innerHTML = `<table class="tvt"><thead><tr><th class="n">Day</th><th>Session</th><th class="n">P&amp;L</th><th class="n">Balance</th><th class="n">Equity high</th><th class="n">Equity low</th><th>Note</th></tr></thead><tbody>` +
      acct.days.map((d, k) => `<tr><td class="n">${k + 1}</td><td>${esc(dayLabel(d.date))}</td><td class="n ${signCls(d.pnl)}">${fmtUsd(d.pnl)}</td><td class="n">${fmtUsdPlain(d.balance)}</td><td class="n">${fmtUsdPlain(d.peakEquity)}</td><td class="n">${fmtUsdPlain(d.lowEquity)}</td><td>${d.breach === 'fail' ? '<span class="neg-txt">Account limit</span>' : d.breach === 'daily' ? '<span class="neg-txt">Daily limit</span>' : ''}</td></tr>`).join('') +
      `</tbody></table>`;
  }
  function tile(label, value, cls, sub) { return `<div class="tile"><span class="l">${label}</span><span class="v ${cls || ''}">${value}</span>${sub ? `<span class="s">${sub}</span>` : ''}</div>`; }
  function statTiles(s) {
    return tile('Net P&amp;L', fmtUsd(s.net), signCls(s.net), `${fmtUsdPlain(s.commission)} commission`) +
      tile('Trades', s.n, '', `${s.wins} won · ${s.losses} lost`) +
      tile('Win rate', fmtPct(s.winRate)) +
      tile('Profit factor', fmtPF(s.profitFactor)) +
      tile('Expectancy', s.expectancy == null ? '—' : fmtUsd(s.expectancy), signCls(s.expectancy || 0), s.expectancyR != null ? `${fmtR(s.expectancyR)} per trade` : 'per trade') +
      tile('Avg win / loss', `${s.avgWin != null ? fmtUsdPlain(s.avgWin) : '—'}`, '', s.avgLoss != null ? `vs ${fmtUsdPlain(s.avgLoss)}` : '') +
      tile('Max drawdown', s.maxDrawdown ? MINUS + '$' + money(s.maxDrawdown) : '$0.00') +
      tile('Avg MAE / MFE', s.avgMae == null ? '—' : `${s.avgMae.toFixed(1)} / ${s.avgMfe.toFixed(1)}`, '', 'points against / for you') +
      tile('Long / short', `${s.long.n} / ${s.short.n}`, '', `${fmtUsd(s.long.net)} / ${fmtUsd(s.short.net)}`) +
      tile('Avg hold', s.avgMinutes == null ? '—' : s.avgMinutes.toFixed(1) + ' min');
  }
  function renderStatsPanel() {
    const el = $('#panel-stats'), b = st.broker;
    if (!b || !b.trades.length) { el.innerHTML = emptyHtml('<b>Session statistics appear after your first closed trade:</b> win rate, profit factor, expectancy in dollars and R, drawdown, excursions, and P&amp;L by hour of the day.'); return; }
    const s = E.computeStats(b.trades);
    el.innerHTML = `<div class="stats-layout"><div class="tiles">${statTiles(s)}</div><div class="mini-charts"><div class="mini" id="eqSession"><h3>Equity, closed trades</h3></div><div class="mini" id="hrSession"><h3>Net P&amp;L by hour (New York)</h3></div></div></div>`;
    lineChart($('#eqSession'), s.equity, i => i === 0 ? 'Start' : `After trade ${i}`);
    hourBars($('#hrSession'), s.byHour);
  }

  // widgets: GEX, account, coach
  function renderGexWidget() {
    const body = $('#gexBody'), g = st.gex;
    if (!body) return;
    const sub = $('#gexSub');
    const toggles = `<div class="w-sec"><label class="chk"><input type="checkbox" data-gex="on" ${S.gex.on ? 'checked' : ''}> Show on the chart</label>` +
      `<label class="chk"><input type="checkbox" data-gex="profile" ${S.gex.profile ? 'checked' : ''}> Gamma profile by strike</label>` +
      `<label class="chk"><input type="checkbox" data-gex="minor" ${S.gex.minor ? 'checked' : ''}> Largest positive and negative strikes</label>` +
      `<label class="chk"><input type="checkbox" data-gex="labels" ${S.gex.labels ? 'checked' : ''}> Labels</label></div>`;
    if (!g || !st.rep) { sub.textContent = ''; body.innerHTML = '<p class="w-note">Load a session to see its GEX levels.</p>' + toggles; return; }
    const realDay = st.rep.kind === 'real';
    if (g.status === 'loading') { sub.textContent = 'calculating…'; body.innerHTML = `<p class="w-note">${realDay ? 'Calculating from every NQ option’s open interest and settlement on the previous session. This takes a few seconds the first time; after that the day is saved in this browser.' : 'Working out the levels…'}</p>` + toggles; return; }
    if (g.status === 'idle') { sub.textContent = 'off'; body.innerHTML = '<p class="w-note">Turn the levels on to calculate them for this day.</p>' + toggles; return; }
    if (g.status === 'off' || g.status === 'error') { sub.textContent = g.status === 'off' ? 'not available' : 'error'; body.innerHTML = `<p class="w-note ${g.status === 'error' ? 'err' : ''}">${esc(g.error || '')}</p>` + (g.status === 'error' ? '<button type="button" class="btn small" data-gex-retry="1">Try again</button>' : '') + toggles; return; }
    const d = g.data, last = lastPrice();
    sub.textContent = (d.source === 'sample' ? 'generated chain' : 'CME options') + ' · as of the prior close';
    const regime = d.net >= 0
      ? 'Positive gamma: dealers are expected to buy dips and sell rips, which tends to damp moves and pin price near big strikes.'
      : 'Negative gamma: dealers are expected to sell into drops and buy into rallies, which tends to make moves faster and bigger.';
    const rel = x => (last == null || x == null ? '' : `${x >= last ? '+' : MINUS}${Math.abs(x - last).toFixed(2)}`);
    const row = (kind, name, price, val) => `<span class="sw" style="background:${gexColor(kind)}"></span><span>${name}</span><span class="px">${fmtPrice(price)}<br><span class="gv">${rel(price)}${val ? ' · ' + fmtBig(val) : ''}</span></span>`;
    let list = '';
    if (d.callWall != null) list += row('call', 'Call wall', d.callWall, (d.levels.find(l => l.kind === 'call') || {}).gex);
    if (d.zeroGamma != null) list += row('zero', 'Zero gamma', d.zeroGamma, 0);
    if (d.putWall != null) list += row('put', 'Put wall', d.putWall, (d.levels.find(l => l.kind === 'put') || {}).gex);
    for (const L of d.levels.filter(l => l.kind === 'pos' || l.kind === 'neg').sort((a, b) => b.price - a.price)) list += row(L.kind, L.kind === 'pos' ? 'Positive strike' : 'Negative strike', L.price, L.gex);
    // a small profile around the price
    let bars = '';
    if (d.profile.length && last != null) {
      const near = d.profile.filter(([k]) => Math.abs(k - last) <= last * 0.015);
      const max = Math.max(1, ...near.map(([, c, p]) => Math.abs(c + p)));
      const ref = near.reduce((best, r) => (best == null || Math.abs(r[0] - last) < Math.abs(best[0] - last) ? r : best), null);
      bars = near.slice().reverse().map(r => {
        const net = r[1] + r[2], w = Math.abs(net) / max * 50;
        return `<div class="gex-row${r === ref ? ' ref' : ''}"><span>${fmtPx(r[0])}</span><span class="bar"><i style="left:${net >= 0 ? 50 : 50 - w}%;width:${w}%;background:${net >= 0 ? rgba(C.up, 0.7) : rgba(C.down, 0.7)}"></i></span></div>`;
      }).join('');
    }
    body.innerHTML =
      `<div class="gex-net"><span>Net GEX</span><b class="${d.net >= 0 ? 'pos-txt' : 'neg-txt'}">${fmtBig(d.net)}</b></div><p class="gex-regime">${regime} Dollar gamma per 1% move.</p>` +
      `<div class="gex-list">${list}</div>` +
      (bars ? `<div class="w-sec"><h4>Profile near the price</h4><div class="gex-bars">${bars}</div></div>` : '') +
      toggles +
      `<p class="w-note">${d.source === 'sample'
        ? 'Practice days use a generated options chain: plausible open interest and skew, not real positions.'
        : `From ${d.options.toLocaleString('en-US')} NQ options across ${d.expiries} expiries (open interest ${Math.round(d.oi).toLocaleString('en-US')} contracts) at the ${esc(d.prevDate || '')} settlement. Gamma from Black-76 with each option's implied volatility; calls count positive, puts negative.${d.shifted ? ` Shifted ${fmtPts(d.shifted)} to the chart's contract.` : ''}`}</p>`;
  }
  function renderEvalWidget() {
    const body = $('#evalBody');
    if (!body) return;
    const eq = st.broker && !st.ended ? equityNow() : acct.balance;
    const s = P.summary(acct, eq), r = acct.rules;
    $('#evalSub').textContent = r.name;
    const chip = s.status === 'failed' ? '<span class="status-chip failed">Failed</span>' : s.status === 'passed' ? '<span class="status-chip passed">Passed</span>' : s.locked ? '<span class="status-chip locked">Closed for today</span>' : `<span class="status-chip active">${ruled() ? 'Active' : 'Practice'}</span>`;
    const meter = (pct, cls) => `<div class="meter ${cls}"><i style="width:${Math.round(clamp(pct, 0, 1) * 100)}%"></i></div>`;
    let html = `<div class="pos-head">${chip}<span class="muted">Day ${s.days + (acct.day && st.broker && st.broker.fills.length ? 1 : 0)}${s.minDays ? ' · min ' + s.minDays : ''}</span></div>` +
      `<dl class="kv-grid"><dt>Start</dt><dd>${fmtUsdPlain(s.start)}</dd><dt>Balance</dt><dd>${fmtUsdPlain(acct.day ? dayStart() + (st.broker ? st.broker.realized : 0) : acct.balance)}</dd><dt>Equity</dt><dd class="${signCls(eq - s.start)}">${fmtUsdPlain(eq)}</dd></dl>`;
    if (ruled()) {
      if (s.target) html += `<div class="rule"><div class="top"><span>Profit target ${fmtUsdPlain(s.target)}</span><b>${fmtUsd(s.profit)}</b></div>${meter(s.targetPct, 'good')}<small>${s.targetLeft ? fmtUsdPlain(s.targetLeft) + ' to go' : 'Reached'}${s.minDays ? ` · at least ${s.minDays} trading days` : ''}</small></div>`;
      const ddName = r.trail === 'eod' ? 'trailing, end of day' : r.trail === 'intraday' ? 'trailing, intraday' : 'static';
      html += `<div class="rule"><div class="top"><span>Max loss ${fmtUsdPlain(s.maxLoss)} (${ddName})</span><b>${fmtUsdPlain(s.toFloor)} left</b></div>${meter(s.drawdownUsedPct, s.drawdownUsedPct > 0.7 ? 'bad' : 'warn')}<small>Liquidation at ${fmtUsdPlain(s.floor)}${r.lockAtStart ? ' · stops trailing at the starting balance' : ''}</small></div>`;
      if (s.dailyLoss) html += `<div class="rule"><div class="top"><span>Daily loss limit ${fmtUsdPlain(s.dailyLoss)}</span><b>${fmtUsdPlain(s.dailyLeft)} left</b></div>${meter(s.dailyUsedPct, s.dailyUsedPct > 0.7 ? 'bad' : 'warn')}<small>${r.dailyAction === 'fail' ? 'Breaking it fails the account' : 'Breaking it closes trading for the day'}</small></div>`;
      html += `<dl class="kv-grid"><dt>Max size</dt><dd>${r.maxContracts.NQ} NQ or ${r.maxContracts.MNQ} MNQ</dd></dl>`;
      if (s.failReason) html += `<p class="w-note err">${esc(s.failReason)}</p>`;
    } else html += '<p class="w-note">A paper account with no rules. Its balance carries over between sessions.</p>';
    html += `<button type="button" class="btn small" data-acct="open">Change account…</button>` +
      `<p class="w-note">The evaluation presets are generic examples of common prop firm rules, not any firm's current terms. Check your firm's rules before you trade with real money.</p>`;
    body.innerHTML = html;
  }
  const TONE_WORD = { good: 'Good', warn: 'Watch', info: 'Note' };
  const notesHtml = list => `<ul class="notes">${list.map(n => `<li class="${n.tone}">${ICONS[n.tone]}<span><span class="sr">${TONE_WORD[n.tone]}: </span>${esc(n.text)}</span></li>`).join('')}</ul>`;
  function renderCoach() {
    const el = $('#coachBody'), b = st.broker;
    const t = b && b.trades.length ? b.trades[b.trades.length - 1] : null;
    if (!t) {
      el.innerHTML = '<p class="w-note" style="font-size:13px">After each trade you get notes on stop size against volatility, trend direction, chasing, timing, slippage and exits. What price did after your exit is reviewed when the session ends.</p>';
      return;
    }
    const list = (t.notes || []).concat(t.after ? [t.after] : []);
    el.innerHTML = `<div class="coach-head"><span>Trade ${b.trades.length} · ${t.side === 1 ? 'Long' : 'Short'} ${t.qty} · ${t.reason}</span><b class="${signCls(t.net)}">${fmtUsd(t.net)}${t.r != null ? ' · ' + fmtR(t.r) : ''}</b></div>` +
      (list.length ? notesHtml(list) : '<p class="w-note">Nothing stood out on this trade.</p>') + aiBlock(t);
  }

  // ============================================================= journal
  const journal = { enabled: !!opts.journal, kind: opts.journal ? opts.journal.kind : 'none', loading: true, sessions: [], confirm: null, error: null };
  let saveChain = Promise.resolve();
  async function initJournal() {
    if (!opts.journal) { journal.loading = false; renderJournalIfVisible(); return; }
    try { journal.sessions = await opts.journal.list(); }
    catch (e) { journal.error = (e && e.message) || 'Could not open your journal.'; }
    if (destroyed) return;
    journal.loading = false;
    renderJournalIfVisible();
  }
  function refreshJournal() {
    if (!opts.journal) return;
    opts.journal.list().then(ss => { if (destroyed) return; journal.sessions = ss; journal.error = null; renderJournalIfVisible(); }).catch(() => {});
  }
  function renderJournalIfVisible() {
    if (destroyed) return;
    $('#cntJournal').textContent = journal.enabled && !journal.loading ? journal.sessions.length : '';
    if (st.tab === 'journal') renderJournal();
  }
  const r2 = x => x == null || !isFinite(x) ? null : Math.round(x * 100) / 100;
  function sessionDoc(final) {
    const b = st.broker;
    return {
      id: st.sessionId, kind: 'session', v: 1, startedAt: st.startedAt, updatedAt: Date.now(), ended: !!final,
      date: st.rep.date, blind: st.blindActive, dataset: st.ds.kind === 'sample' ? 'Sample data' : String(st.ds.label).slice(0, 80),
      instrument: S.inst, startEt: S.start,
      trades: b.trades.slice(0, 200).map(t => ({
        side: t.side, qty: t.qty, entryTime: t.entryTime, exitTime: t.exitTime, entry: r2(t.entry), exit: r2(t.exit),
        points: r2(t.points), gross: r2(t.gross), commission: r2(t.commission), net: r2(t.net), r: t.r == null ? null : Math.round(t.r * 1000) / 1000,
        mfe: r2(t.mfe), mae: r2(t.mae), riskPts: r2(t.riskPts), reason: t.reason,
        notes: (t.notes || []).concat(t.after ? [t.after] : []).map(n => ({ key: n.key || '', tone: n.tone, text: n.text })),
        ai: t.ai || null
      }))
    };
  }
  function saveJournal(final) {
    if (!opts.journal || !st.broker || !st.broker.trades.length || !st.rep) return;
    const doc = sessionDoc(final);
    saveChain = saveChain.then(() => opts.journal.save(doc)).then(() => { journal.saveError = null; refreshJournal(); }).catch(err => {
      journal.saveError = (err && err.message) || 'Could not save to the journal.';
      toast('Journal not saved: ' + journal.saveError, 'bad');
    });
  }
  function renderJournal() {
    const el = $('#panel-journal');
    if (journal.loading) { el.innerHTML = emptyHtml('Opening your journal…'); return; }
    if (!journal.enabled) { el.innerHTML = emptyHtml('The journal is not available here.'); return; }
    const where = journal.kind === 'cloud' ? 'Saved to your account' : 'Saved in this browser. <a href="/login">Sign in</a> to keep it across devices.';
    const ss = journal.sessions;
    if (journal.error && !ss.length) { el.innerHTML = emptyHtml(`<b>Could not open the journal.</b> ${esc(journal.error)}`); return; }
    if (!ss.length) { el.innerHTML = emptyHtml(`<b>No saved sessions yet.</b> Close a trade and the session is saved here automatically, with its coaching notes. ${where}.`); return; }
    const all = [];
    ss.slice().sort((a, b) => a.startedAt - b.startedAt).forEach(s => (s.trades || []).forEach(t => all.push(t)));
    const s = E.computeStats(all);
    const rows = ss.slice(0, 50).map(x => {
      const xs = E.computeStats(x.trades || []);
      const conf = journal.confirm === x.id;
      return `<tr><td>${dayLabel(x.date)}${x.blind ? ' <span class="muted">(blind)</span>' : ''}</td><td>${esc(x.dataset || '')}</td><td>${esc(x.instrument || '')}</td>` +
        `<td class="n">${xs.n}</td><td class="n">${fmtPct(xs.winRate)}</td><td class="n ${signCls(xs.net)}">${fmtUsd(xs.net)}</td><td class="n">${fmtR(xs.expectancyR)}</td>` +
        `<td>${new Date(x.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</td>` +
        `<td class="n">${conf ? `<span class="confirm-inline"><button type="button" class="tbtn" data-jdel="${esc(x.id)}" data-yes="1">Delete for good</button><button type="button" class="tbtn" data-jcancel="1">Keep</button></span>` : `<button type="button" class="tbtn" data-jdel="${esc(x.id)}">Delete</button>`}</td></tr>`;
    }).join('');
    el.innerHTML = `<div class="journal-head"><span class="status-dot"><i class="on"></i>${ss.length} saved session${ss.length > 1 ? 's' : ''} · ${where}</span><a class="btn small" href="/stats">Open full stats</a></div>` +
      `<div class="stats-layout"><div class="tiles">${statTiles(s)}</div><div class="mini-charts"><div class="mini" id="eqAll"><h3>Equity across all sessions</h3></div><div class="mini" id="hrAll"><h3>Net P&amp;L by hour (New York)</h3></div></div></div>` +
      `<table class="tvt"><thead><tr><th>Session</th><th>Data</th><th>Contract</th><th class="n">Trades</th><th class="n">Win rate</th><th class="n">Net</th><th class="n">Avg R</th><th>Traded</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
    lineChart($('#eqAll'), s.equity, i => i === 0 ? 'Start' : `After trade ${i}`);
    hourBars($('#hrAll'), s.byHour);
  }
  async function deleteJournal(id) {
    if (!opts.journal) return;
    try { await opts.journal.remove(id); toast('Session deleted from your journal.'); }
    catch (e) { toast('Could not delete that session. Try again in a moment.', 'bad'); }
    journal.confirm = null;
    refreshJournal();
  }

  // ============================================================== AI coach
  const aiBusy = new Set();
  const aiOn = () => !!(opts.coach && opts.coach.enabled);
  function aiBlock(t) {
    if (!aiOn()) return '';
    if (t.ai) return `<div class="ai-review"><div class="ai-head">AI coach</div>${t.ai.split(/\n+/).filter(Boolean).map(p => `<p>${esc(p.replace(/\*\*/g, ''))}</p>`).join('')}</div>`;
    const busy = aiBusy.has(t.id);
    return `<div class="ai-row"><button type="button" class="btn small" data-ai="${t.id}" ${busy ? 'disabled' : ''}>${busy ? 'Reviewing the trade…' : 'Ask the AI coach'}</button>${t.aiError ? `<span class="err">${esc(t.aiError)}</span>` : ''}</div>`;
  }
  function coachPayload(t) {
    const B = st.rep.bars, base = st.rep.baseSec, tf = Math.max(300, base);
    const endIdx = st.ended ? Math.min(st.rep.sessionEnd - 1, t.exitIdx + Math.round(1800 / base)) : Math.min(st.cursor - (st.part ? 1 : 0), t.exitIdx);
    const fromIdx = Math.max(0, t.entryIdx - Math.round(7200 / base));
    const a = E.aggregate(B, fromIdx, endIdx, tf);
    const c = t.ctx || {};
    const r = x => x == null || !isFinite(x) ? null : Math.round(x * 100) / 100;
    const g = gexShown();
    return {
      instrument: S.inst, pointValue: E.INSTRUMENTS[S.inst].pointValue, date: isBlind() ? null : st.rep.date,
      dataset: st.ds.kind === 'sample' ? 'generated sample session' : st.ds.kind === 'real' ? 'real CME Nasdaq-100 futures data' : 'imported market data',
      trade: {
        side: t.side === 1 ? 'long' : 'short', contracts: t.qty, entryTime: etHMS(t.entryTime), entry: r(t.entry), exitTime: etHMS(t.exitTime), exit: r(t.exit),
        points: r(t.points), netUsd: r(t.net), rMultiple: t.r == null ? null : Math.round(t.r * 100) / 100, riskPts: r(t.riskPts),
        plannedRR: t.plannedRR == null ? null : Math.round(t.plannedRR * 100) / 100, stopAtEntry: r(t.slAtEntry), targetAtEntry: r(t.tpAtEntry),
        mfePts: r(t.mfe), maePts: r(t.mae), exitReason: t.reason
      },
      context: {
        ema20_5m: r(c.ema20h), ema50_5m: r(c.ema50h), atr5m: r(c.atrh), positionInTodaysRange: c.rthPos == null ? null : Math.round(c.rthPos * 100) / 100,
        levels: (c.levels || []).map(l => ({ name: l.name.replace(/^the /, ''), price: r(l.price) }))
          .concat(g ? g.levels.filter(L => L.kind === 'call' || L.kind === 'put' || L.kind === 'zero').map(L => ({ name: 'GEX ' + GEX_NAME[L.kind], price: r(L.price) })) : []),
        fairValueGaps: (c.gaps || []).map(gp => ({ type: (gp.inverted ? 'inverted ' : '') + (gp.eff === 1 ? 'bullish' : 'bearish'), from: r(gp.bottom), to: r(gp.top), filled: !!gp.filled }))
      },
      ruleNotes: (t.notes || []).concat(t.after ? [t.after] : []).map(n => n.text),
      candles5m: a.time.map((x, i) => [etHM(a.utc[i]), r(a.o[i]), r(a.h[i]), r(a.l[i]), r(a.c[i])]).slice(-72),
      includesAfterExit: !!st.ended
    };
  }
  async function requestAiReview(id) {
    const b = st.broker, t = b && b.trades.find(x => x.id === id);
    if (!t || !aiOn() || aiBusy.has(id)) return;
    aiBusy.add(id); t.aiError = null;
    renderCoach(); if (st.tab === 'trades') renderTradesPanel();
    try {
      const res = await opts.coach.request(coachPayload(t));
      if (destroyed) return;
      t.ai = String(res && res.text || '').trim() || 'The coach had nothing to add on this trade.';
      saveJournal(st.ended);
    } catch (e) {
      t.aiError = (e && e.message) || 'The AI coach could not answer. Try again in a moment.';
    }
    aiBusy.delete(id);
    if (destroyed) return;
    renderCoach(); if (st.tab === 'trades') renderTradesPanel();
  }

  // ======================================================= session review
  const THEMES = E.THEMES;
  function showSummary(rec) {
    const b = st.broker, s = E.computeStats(b.trades);
    const tally = new Map();
    for (const t of b.trades) for (const n of (t.notes || []).concat(t.after ? [t.after] : [])) if (n.tone === 'warn' && THEMES[n.key]) tally.set(n.key, (tally.get(n.key) || 0) + 1);
    const themes = Array.from(tally.entries()).sort((a, c) => c[1] - a[1]).slice(0, 3);
    const goods = b.trades.reduce((a, t) => a + (t.notes || []).filter(n => n.tone === 'good').length, 0);
    const dateTxt = dayLabel(st.rep.date) + (st.ds.kind === 'sample' ? ' · generated practice session' : '');
    let acctLine = '';
    if (rec && ruled()) {
      const sm = P.summary(acct, acct.balance);
      acctLine = sm.status === 'passed'
        ? `<p class="pos-txt" style="margin:0;font-weight:600">You passed the ${esc(acct.rules.name)}. Balance ${fmtUsdPlain(acct.balance)} after ${acct.days.length} trading days.</p>`
        : sm.status === 'failed' ? `<p class="neg-txt" style="margin:0;font-weight:600">${esc(sm.failReason || 'The evaluation failed.')}</p>`
          : `<p style="margin:0">Evaluation day ${acct.days.length}: balance ${fmtUsdPlain(acct.balance)}${sm.targetLeft != null ? `, ${fmtUsdPlain(sm.targetLeft)} to the target` : ''}, ${fmtUsdPlain(sm.toFloor)} above the drawdown limit.</p>`;
    }
    const body = !b.trades.length
      ? `<p class="hint" style="font-size:13.5px;margin:0">No trades this session. Watching a full day is useful too: the chart now shows the rest of the day for review.</p>`
      : `<div class="big-net ${signCls(s.net)}">${fmtUsd(s.net)}</div>` +
        `<div class="tiles">${tile('Trades', s.n, '', `${s.wins} won · ${s.losses} lost`)}${tile('Win rate', fmtPct(s.winRate))}${tile('Avg R', fmtR(s.expectancyR))}${tile('Profit factor', fmtPF(s.profitFactor))}</div>` +
        (themes.length
          ? `<div><h3 style="margin:0 0 6px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--tv-muted)">What to work on</h3><ul class="notes">${themes.map(([k, n]) => `<li class="warn">${ICONS.warn}<span>${THEMES[k]} <span class="muted">· ${n} trade${n > 1 ? 's' : ''}</span></span></li>`).join('')}</ul></div>`
          : `<ul class="notes"><li class="good">${ICONS.good}<span>No recurring problems flagged${goods ? `, and ${goods} positive note${goods > 1 ? 's' : ''}` : ''}. Open the History tab for trade-by-trade notes.</span></li></ul>`);
    const passed = rec && ruled() && acct.status === 'passed';
    openModal(`<h2 id="mTitle">Session review</h2><div class="sub">${dateTxt}${st.blindActive ? ' · the date was hidden while you traded' : ''}</div>${acctLine}${body}` +
      `<div class="actions"><button type="button" class="btn" data-m="same">Replay this day</button><button type="button" class="btn" data-m="random">Next random day</button><button type="button" class="btn primary" data-m="close">Review the chart</button></div>`, passed ? 'win' : '');
  }
  function openModal(html, cls) {
    const box = $('#modalRoot');
    box.innerHTML = `<div class="modal-back" data-m="back"><div class="modal ${cls || ''}" role="dialog" aria-modal="true" aria-labelledby="mTitle">${html}</div></div>`;
    const btn = box.querySelector('.btn.primary') || box.querySelector('button');
    if (btn) btn.focus();
  }
  function closeModal() { $('#modalRoot').innerHTML = ''; }

  // ============================================================= popovers
  let openPop = null;
  function closePopovers() {
    if (!openPop) return;
    openPop.pop.hidden = true;
    openPop.btn.setAttribute('aria-expanded', 'false');
    openPop = null;
  }
  function togglePopover(popId, btn, render, place) {
    const pop = $(popId);
    if (openPop && openPop.pop === pop) { closePopovers(); return; }
    closePopovers();
    hideTip();
    if (render) render(pop);
    pop.hidden = false;
    const r = btn.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left = place === 'above' ? r.left + r.width / 2 - pw / 2 : place === 'left' ? r.left - pw - 6 : r.left;
    let top = place === 'above' ? r.top - ph - 8 : place === 'left' ? r.top : r.bottom + 4;
    left = clamp(left, 8, window.innerWidth - pw - 8);
    if (top + ph > window.innerHeight - 8) top = Math.max(8, window.innerHeight - ph - 8);
    if (top < 8) top = 8;
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
    btn.setAttribute('aria-expanded', 'true');
    openPop = { pop, btn };
    const f = pop.querySelector('[aria-checked="true"], input, select, button, a');
    if (f) f.focus({ preventScroll: true });
  }
  const mi = (attrs, text, checked, k) => `<button type="button" class="mi" role="menuitemradio" ${attrs} aria-checked="${!!checked}">${text}${k ? `<span class="k">${k}</span>` : ''}</button>`;
  function renderMenuPop(pop) {
    const theme = S.theme;
    pop.innerHTML = `<a class="mi" href="/">Home</a><a class="mi" href="/learn">Lessons</a><a class="mi" href="/stats">Progress stats</a><a class="mi" href="/account">Account</a>` +
      `<div class="msep"></div><div class="mhead">Theme</div>` +
      mi('data-theme="auto"', 'Follow the site', theme === 'auto') + mi('data-theme="dark"', 'Dark', theme === 'dark') + mi('data-theme="classic"', 'Dark blue', theme === 'classic') + mi('data-theme="light"', 'Light', theme === 'light') +
      `<div class="msep"></div>` + mi('data-menu="help"', 'Keyboard shortcuts', false);
  }
  function renderSymbolPop(pop) {
    const row = (code, desc, pv) => `<button type="button" class="sym-row" data-inst="${code}" aria-checked="${S.inst === code}"><b>${SYM[code]}</b><span>${desc}</span><small>$${pv}/pt · CME</small></button>`;
    pop.innerHTML = `<h3>Symbol</h3>` + row('MNQ', 'Micro E-mini Nasdaq-100 Futures', 2) + row('NQ', 'E-mini Nasdaq-100 Futures', 20) +
      `<p class="hint">Both follow the same Nasdaq-100 futures prices. NQ is ten times the size of MNQ. More markets are coming.</p>`;
  }
  function renderTfPop(pop) {
    pop.innerHTML = `<div class="mhead">Minutes</div>` + TFS.filter(t => t < 60).map(t => mi(`data-tf="${t}"`, `${t} minute${t > 1 ? 's' : ''}`, S.tf === t)).join('') +
      `<div class="mhead">Hours</div>` + TFS.filter(t => t >= 60).map(t => mi(`data-tf="${t}"`, `${t / 60} hour${t > 60 ? 's' : ''}`, S.tf === t)).join('');
  }
  function renderChartTypePop(pop) {
    const types = [['bars', 'Bars'], ['candles', 'Candles'], ['hollow', 'Hollow candles'], ['line', 'Line'], ['area', 'Area'], ['heikin', 'Heikin Ashi']];
    pop.innerHTML = types.map(([k, n]) => mi(`data-ctype="${k}"`, `${ICONS[k]}${n}`, S.chartType === k)).join('');
  }
  function renderSpeedPop(pop) {
    pop.innerHTML = `<div class="mhead">Speed (market time)</div>` + SPEEDS.map(x => mi(`data-speed="${x}"`, x === 1 ? '1x · real time' : x === 60 ? '60x · a minute per second' : x === 600 ? '600x · 10 minutes per second' : `${x}x`, S.speedX === x)).join('');
  }
  function renderJumpPop(pop) {
    const opts2 = [[1200, '20:00 Asia'], [180, '03:00 London open'], [480, '08:00'], [510, '08:30 data'], [570, '09:30 cash open'], [600, '10:00'], [720, '12:00'], [840, '14:00'], [930, '15:30'], [960, '16:00 cash close']];
    const now = st.rep ? sessionMinute(st.clockT) : 0;
    pop.innerHTML = `<div class="mhead">Jump forward to</div>` + opts2.map(([m, n]) => {
      const sm = m >= 1080 ? m - 1080 : m + 360;
      return `<button type="button" class="mi" data-jump="${m}" ${sm <= now ? 'disabled' : ''}>${n}</button>`;
    }).join('') + `<div class="msep"></div><button type="button" class="mi" data-jump="end">End of the session</button>`;
  }
  function renderIndicatorsPop(pop) {
    const I = S.ind, sw = c => `<span class="sw" style="background:${c}"></span>`;
    const num = (path, v, min, max, step) => `<input type="number" class="field small" data-ind="${path}" value="${v}" min="${min}" max="${max}" step="${step || 1}" aria-label="${path}">`;
    pop.innerHTML = `<h3>Indicators</h3><div class="grid">` +
      I.ema.map((e, k) => `<label class="chk"><input type="checkbox" data-ind="ema.${k}.on" ${e.on ? 'checked' : ''}> EMA</label>${num(`ema.${k}.len`, e.len, 2, 400)}${sw(C.ema[k])}`).join('') +
      `<label class="chk"><input type="checkbox" data-ind="vwap.on" ${I.vwap.on ? 'checked' : ''}> VWAP</label><select class="field small" style="width:auto" data-ind="vwap.anchor" aria-label="VWAP start"><option value="eth" ${I.vwap.anchor === 'eth' ? 'selected' : ''}>From 18:00</option><option value="rth" ${I.vwap.anchor === 'rth' ? 'selected' : ''}>From 09:30</option></select>${sw(C.vwap)}` +
      `<label class="chk"><input type="checkbox" data-ind="bb.on" ${I.bb.on ? 'checked' : ''}> Bollinger Bands</label><span style="display:flex;gap:4px">${num('bb.len', I.bb.len, 5, 200)}${num('bb.mult', I.bb.mult, 0.5, 5, 0.5)}</span>${sw(C.bbBand)}` +
      `<label class="chk"><input type="checkbox" data-ind="vol.on" ${I.vol.on ? 'checked' : ''}> Volume</label><span></span>${sw(C.upVol)}` +
      `<label class="chk"><input type="checkbox" data-ind="rsi.on" ${I.rsi.on ? 'checked' : ''}> RSI</label>${num('rsi.len', I.rsi.len, 2, 100)}${sw(C.rsi)}` +
      `<label class="chk"><input type="checkbox" data-ind="macd.on" ${I.macd.on ? 'checked' : ''}> MACD</label><span style="display:flex;gap:4px">${num('macd.fast', I.macd.fast, 2, 100)}${num('macd.slow', I.macd.slow, 3, 200)}${num('macd.signal', I.macd.signal, 2, 100)}</span>${sw(C.macd)}` +
      `<label class="chk"><input type="checkbox" data-gex="on" ${S.gex.on ? 'checked' : ''}> GEX levels</label><span class="hint">from options open interest</span>${sw(C.up)}` +
      `</div><p>Indicators use only the price action revealed so far, on whichever timeframe you are viewing. The forming candle moves them in real time.</p>` +
      ictSettingsHtml();
  }
  function ictSettingsHtml() {
    const Tt = S.ict;
    const chk = (k, label) => `<label class="chk"><input type="checkbox" data-ict="${k}" ${Tt[k] ? 'checked' : ''}> ${label}</label>`;
    const sel = (k, o, label) => `<label class="ict-row"><span>${label}</span><select class="field small" data-ict="${k}">${o.map(([v, l]) => `<option value="${v}" ${Tt[k] === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
    return `<div class="ict-set"><h3>ICT Levels Helper</h3>` +
      `<label class="chk" style="font-weight:600"><input type="checkbox" data-ict="on" ${Tt.on ? 'checked' : ''}> FVGs, IFVGs, rejection blocks, sessions and bias</label>` +
      `<div class="ict-body" ${Tt.on ? '' : 'hidden'}>` +
      `<div class="ict-checks">${chk('fvg', 'Fair value gaps')}${chk('ifvg', 'Inverse FVGs')}${chk('rb', 'Rejection blocks')}${chk('fvgCE', 'CE midlines')}` +
      `${chk('asia', 'Asia high/low')}${chk('london', 'London high/low')}${chk('ny', 'New York high/low')}${chk('nwog', 'New week opening gap')}` +
      `${chk('pd', 'Previous day high/low')}${chk('mo', '00:00 true day open')}${chk('bias', 'Daily bias panel')}${chk('biasLock', 'Lock bias at 09:30')}</div>` +
      `<label class="ict-row"><span>Minimum gap</span><span class="ict-num"><input type="number" class="field small" data-ict="fvgMinAtr" value="${Tt.fvgMinAtr}" min="0" max="3" step="0.05" aria-label="Minimum gap size in ATR"> × ATR(14)</span></label>` +
      sel('mit', [['touch', 'First touch'], ['ce', '50% (CE)'], ['full', 'Full fill']], 'Mitigated at') +
      sel('inv', [['body', 'Body close through'], ['wick', 'Wick through']], 'Invalidated by') +
      sel('biasPos', [['tr', 'Top right'], ['br', 'Bottom right'], ['tl', 'Top left'], ['bl', 'Bottom left']], 'Bias panel') +
      `<div class="ict-checks">${chk('biasLevels', 'Levels in the bias panel')}${chk('fvgDisp', 'Only gaps from a displacement candle')}${chk('rbSweep', 'Blocks need a liquidity sweep')}${chk('dedup', 'Collapse overlapping zones')}</div>` +
      `</div><p>Your TradingView indicator (v5.0), worked out on closed candles only.</p></div>`;
  }
  function onIctChange(t) {
    const k = t.dataset.ict, Tt = S.ict;
    if (t.type === 'checkbox') Tt[k] = t.checked;
    else if (t.tagName === 'SELECT') {
      Tt[k] = t.value;
      if (k === 'mit') Tt.rbMit = t.value;
      if (k === 'inv') Tt.rbInv = t.value;
    } else {
      const v = parseFloat(t.value);
      if (!isFinite(v)) return;
      Tt[k] = clamp(v, 0, 3);
    }
    saveSettings();
    if (k === 'on') { const b = $('#popIndicators .ict-body'); if (b) b.hidden = !Tt.on; }
    if (k === 'biasPos' || k === 'biasLevels' || k === 'bias') { uiPos.key = ''; renderIctPanel(); requestOverlays(); return; }
    ictState.s = null;
    if (st.agg) { syncIct(); requestOverlays(); renderIctPanel(); }
  }
  function onGexToggle(t) {
    S.gex[t.dataset.gex] = t.checked;
    saveSettings();
    if (t.dataset.gex === 'on' && t.checked && (!st.gex || st.gex.status === 'idle' || st.gex.status === 'error')) loadGex();
    requestOverlays(); renderGexWidget(); updateLegend();
  }
  function onIndicatorChange(e) {
    const t = e.target;
    if (t.dataset.ict) { onIctChange(t); return; }
    if (t.dataset.gex) { onGexToggle(t); return; }
    const path = t.dataset.ind;
    if (!path) return;
    const keys = path.split('.');
    let o = S.ind;
    for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
    const k = keys[keys.length - 1];
    if (t.type === 'checkbox') o[k] = t.checked;
    else if (t.tagName === 'SELECT') o[k] = t.value;
    else {
      const v = parseFloat(t.value);
      if (!isFinite(v)) return;
      o[k] = k === 'mult' ? clamp(v, 0.5, 5) : Math.round(clamp(v, 2, 400));
    }
    if (S.ind.macd.fast >= S.ind.macd.slow) S.ind.macd.slow = S.ind.macd.fast + 1;
    saveSettings();
    if (chart) { buildIndicatorSeries(); renderAll(); }
  }
  function renderDataPop(pop) {
    const csv = st.csv, active = st.ds && st.ds.kind;
    const info = csv ? `${esc(csv.ds.label)} · ${csv.ds.days.length} sessions · ${csv.ds.days[0]} to ${csv.ds.days[csv.ds.days.length - 1]} · ${csv.ds.baseSec / 60}-minute bars` : 'Import a CSV of bars to replay your own data.';
    const key = dbnKey.get(), realOk = realAvailable();
    const realInfo = REAL.owner
      ? `Actual CME Nasdaq-100 futures (front month), any day from June 2010 to the last finished session, through this site's Databento account.`
      : key ? `Actual CME Nasdaq-100 futures (front month), any day from June 2010 to the last finished session, with your Databento key.`
        : `Actual CME Nasdaq-100 futures, any day since June 2010. Add your Databento API key below to use it.`;
    const keyBlock = REAL.owner ? '' : `<div class="key-block">` +
      (key
        ? `<div class="key-row"><span class="key-saved">Your key <code>${esc(key.slice(0, 5))}…${esc(key.slice(-4))}</code> is saved in this browser.</span><button type="button" class="btn small" id="dbnForget">Remove</button></div>`
        : `<label class="key-label" for="dbnKey">Your Databento API key</label><div class="key-row"><input class="field" id="dbnKey" type="password" autocomplete="off" spellcheck="false" placeholder="db-…"><button type="button" class="btn primary small" id="dbnSave">Save</button></div>`) +
      `<p class="hint">Get a key at <a href="https://databento.com" target="_blank" rel="noopener noreferrer">databento.com</a>. Each day you open uses a little of the account's credit. Your key stays in this browser and is only sent to load data.</p></div>`;
    const tickNote = active === 'real' ? (st.realMinutes ? `${st.realMinutes} minutes played from real 1-second data so far.` : '') : '';
    pop.innerHTML = `<h3>Market data</h3>` +
      `<div class="opt" role="radio" tabindex="0" data-ds="sample" aria-checked="${active === 'sample'}"><span><b>Practice sessions</b><small>Generated Nasdaq-100 futures days with a quiet overnight, the London pick-up, 08:30 data spikes, a fast cash open and a lunch lull. Not real history.</small></span></div>` +
      `<div class="opt" role="radio" tabindex="0" data-ds="real" aria-checked="${active === 'real'}" ${realOk ? '' : 'aria-disabled="true"'}><span><b>Real CME futures</b><small>${realInfo}</small></span></div>` +
      keyBlock +
      `<div class="opt" role="radio" tabindex="${csv ? 0 : -1}" data-ds="csv" aria-checked="${active === 'csv'}" ${csv ? '' : 'aria-disabled="true"'}><span><b>Your CSV</b><small>${info}</small></span></div>` +
      `<h4>Tick-by-tick replay</h4>` +
      `<label class="chk"><input type="checkbox" id="setTicks" ${S.ticks.real ? 'checked' : ''}> Use real 1-second data on real days</label>` +
      `<p>Every minute plays out second by second. Real days use Databento's 1-second bars, fetched two hours at a time. Without them, and on practice days, each minute is filled in with a path that hits its exact open, high, low and close. ${tickNote}</p>` +
      `<h4>Import</h4>` +
      `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="btn primary small file-btn">Choose CSV file<input type="file" accept=".csv,.txt,text/csv" id="csvFile" aria-label="Choose CSV file"></span>` +
      `<label class="chk" style="font-size:12.5px">Times without a zone are <select class="field small" style="width:auto" id="csvTz"><option value="utc">UTC</option><option value="ny">New York</option><option value="cet">Stockholm</option></select></label></div>` +
      `<p id="csvStatus" class="hint">You can also drop a file onto the chart. Columns: <code>time, open, high, low, close, volume</code>.</p>`;
    $('#csvTz', pop).value = S.csvTz;
  }
  async function importFile(file) {
    const status = $('#csvStatus');
    const say = (msg, cls) => { if (status) { status.textContent = msg; status.className = cls || 'hint'; } };
    if (!file) return;
    if (file.size > 150e6) { say('That file is over 150 MB. Split it into smaller date ranges.', 'err'); toast('That file is too large to import here.', 'bad'); return; }
    say(`Reading ${file.name}…`);
    try {
      const text = await file.text();
      const res = E.parseBarsCSV(text, S.csvTz);
      if (res.error) { say(res.error, 'err'); toast(res.error, 'bad'); return; }
      const ds = E.CsvDataset(file.name, res.bars);
      if (!ds.days.length) { say('No full sessions were found in that file.', 'err'); return; }
      st.csv = { ds };
      IDB.put('csv', { name: file.name, bars: res.bars });
      setDataset('csv');
      loadSession(ds.days.length - 1, false);
      say(`Imported ${ds.days.length} sessions${res.skipped ? `, skipped ${res.skipped} unreadable rows` : ''}.`);
      toast(`Imported ${ds.days.length} sessions from ${file.name}.`, 'good');
      if (openPop && openPop.pop.id === 'popData') renderDataPop($('#popData'));
    } catch (e) {
      say('Could not read that file. Check that it is a plain-text CSV.', 'err');
    }
  }
  function renderSettingsPop(pop) {
    const seg = (key, opts2) => `<span class="seg">${opts2.map(([v, l]) => `<button type="button" data-seg="${key}" data-v="${v}" aria-pressed="${String(S[key]) === String(v)}">${l}</button>`).join('')}</span>`;
    pop.innerHTML = `<h3>Settings</h3><h4>Fills</h4>` +
      `<div class="set-grid"><label>Limit orders fill</label>${seg('fillMode', [['queue', 'Queue'], ['touch', 'Touch'], ['through', 'Through']])}` +
      `<label for="setXs">Extra slippage on market and stop orders (ticks)</label><input class="field small" type="number" id="setXs" data-set="extraSlip" min="0" max="20" step="1" value="${S.extraSlip}">` +
      `<label for="setCm">Commission per side, MNQ ($)</label><input class="field small" type="number" id="setCm" data-set="commission.MNQ" min="0" max="20" step="0.01" value="${S.commission.MNQ}">` +
      `<label for="setCn">Commission per side, NQ ($)</label><input class="field small" type="number" id="setCn" data-set="commission.NQ" min="0" max="50" step="0.01" value="${S.commission.NQ}"></div>` +
      `<p>Market orders buy the ask and sell the bid. Stops become market orders when price trades at them, so they can slip in fast moves. <b>Queue</b> limit fills wait for the volume ahead of you at your price to trade first (or for price to trade through it); <b>Touch</b> fills on the first trade at your price; <b>Through</b> needs a trade beyond it.</p>` +
      `<h4>Replay</h4>` +
      `<label class="chk"><input type="checkbox" data-set="pauseFill" ${S.pauseFill ? 'checked' : ''}> Pause when an order fills</label>` +
      `<label class="chk"><input type="checkbox" data-set="sound" ${S.sound ? 'checked' : ''}> Sound on fills</label>` +
      `<h4>Chart</h4>` +
      `<label class="chk"><input type="checkbox" data-set="quick" ${S.quick ? 'checked' : ''}> Buy and sell buttons on the chart</label>` +
      `<label class="chk"><input type="checkbox" data-set="bidAsk" ${S.bidAsk ? 'checked' : ''}> Bid and ask lines</label>` +
      `<div class="set-grid"><label>Theme</label>${seg('theme', [['auto', 'Site'], ['dark', 'Dark'], ['classic', 'Blue'], ['light', 'Light']])}</div>`;
  }
  function onSettingChange(e) {
    const t = e.target, path = t.dataset.set;
    if (t.id === 'setTicks') { S.ticks.real = t.checked; saveSettings(); renderDataChip(); return; }
    if (!path) return;
    if (t.type === 'checkbox') S[path] = t.checked;
    else {
      const v = parseFloat(t.value);
      if (!isFinite(v) || v < 0) return;
      if (path.startsWith('commission.')) S.commission[path.split('.')[1]] = v;
      else if (path === 'extraSlip') S.extraSlip = Math.round(clamp(v, 0, 20));
    }
    saveSettings();
    if (st.broker) {
      st.broker.inst.commission = S.commission[S.inst];
      st.broker.opts.extraSlip = S.extraSlip;
    }
    renderTicket(); renderAccount(); renderQuickTrade(); requestOverlays();
  }
  function onSeg(btn) {
    const key = btn.dataset.seg, v = btn.dataset.v;
    S[key] = v;
    saveSettings();
    $$(`[data-seg="${key}"]`).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
    if (key === 'fillMode' && st.broker) { st.broker.opts.fillMode = v; renderTicket(); }
    if (key === 'theme') applyTheme();
  }
  function renderAccountPop(pop) {
    const cur = S.acct.preset;
    const rows = Object.entries(P.PROP_PRESETS).map(([k, r]) => {
      const desc = r.rules ? `${fmtUsdPlain(r.balance).replace('.00', '')} · ${r.target ? 'target ' + fmtUsdPlain(r.target).replace('.00', '') + ' · ' : ''}max loss ${fmtUsdPlain(r.maxLoss).replace('.00', '')} ${r.trail === 'eod' ? 'trailing (end of day)' : r.trail === 'intraday' ? 'trailing (intraday)' : 'static'}${r.dailyLoss ? ' · daily ' + fmtUsdPlain(r.dailyLoss).replace('.00', '') : ''} · max ${r.maxContracts.NQ} NQ / ${r.maxContracts.MNQ} MNQ`
        : 'No rules. The balance carries over between sessions.';
      return `<div class="opt" role="radio" tabindex="0" data-preset="${k}" aria-checked="${k === cur}"><span><b>${esc(r.name)}</b><small>${desc}</small></span></div>`;
    }).join('');
    pop.innerHTML = `<h3>Account</h3>${rows}` +
      `<div class="frow"><label for="acctBal">Paper balance</label><input class="field" type="number" id="acctBal" min="1000" max="10000000" step="1000" value="${S.acct.balance}"><span></span></div>` +
      `<p>Starting a new account resets the balance and the evaluation's days. Your journal and stats are kept.${st.rep && !st.ended && st.broker && st.broker.fills.length ? ' The current session is booked on the old account and the day restarts.' : ''}</p>` +
      `<div class="pop-actions"><button type="button" class="btn" data-acct="close">Cancel</button><button type="button" class="btn primary" data-acct="new">Start new account</button></div>`;
    pop.dataset.pick = cur;
  }

  // ============================================================== toasts, tooltips
  function toast(msg, tone) {
    const box = $('#toasts'), el = document.createElement('div');
    el.className = 'toast ' + (tone || '');
    el.textContent = msg;
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), tone === 'bad' ? 5200 : 3400);
  }
  let tipFor = null, tipTimer = 0;
  function showTip(el) {
    const tip = $('#tip'), text = el.dataset.tip;
    if (!text || (openPop && openPop.btn === el)) return;
    tip.textContent = text;
    tip.hidden = false;
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const side = el.dataset.tipSide || (el.closest('#tools') ? 'right' : el.closest('#replayBar') ? 'above' : 'below');
    let x, y;
    if (side === 'right') { x = r.right + 8; y = r.top + r.height / 2 - h / 2; }
    else if (side === 'left') { x = r.left - w - 8; y = r.top + r.height / 2 - h / 2; }
    else if (side === 'above') { x = r.left + r.width / 2 - w / 2; y = r.top - h - 8; }
    else { x = r.left + r.width / 2 - w / 2; y = r.bottom + 6; }
    tip.style.left = clamp(x, 4, window.innerWidth - w - 4) + 'px';
    tip.style.top = clamp(y, 4, window.innerHeight - h - 4) + 'px';
  }
  function hideTip() { clearTimeout(tipTimer); tipFor = null; const t = $('#tip'); if (t) t.hidden = true; }

  // ============================================================= wiring
  async function pickDay(value) {
    const ds = st.ds;
    if (!ds || !value) return false;
    let i = ds.days.findIndex(d => d >= value);
    if (i < 0) i = ds.days.length - 1;
    const r = await openDay(i, false);
    if (r === true && ds.days[i] !== value) toast(`No session on ${dayLabel(value)}. Loaded ${dayLabel(ds.days[i])} instead.`);
    return r;
  }
  async function randomDay() {
    const n = st.ds.days.length, lo = Math.min(n - 1, CONTEXT_DAYS);
    for (let tries = 0; tries < 3; tries++) {
      let i = lo + Math.floor(Math.random() * (n - lo));
      if (n > lo + 1 && i === st.dayIdx) i = lo + ((i - lo + 1) % (n - lo));
      const r = await openDay(i, S.blind, tries < 2);
      if (r !== null) return r;
    }
    return null;
  }
  async function switchDataset(kind) {
    const prev = st.ds ? st.ds.kind : 'sample';
    setDataset(kind);
    const r = await openLatest();
    if (r === 'stale') return r;
    if (!r && st.ds.kind !== prev) {
      setDataset(prev);
      if (!st.rep) loadSession(st.ds.days.length - 1, false);
    }
    if (openPop && openPop.pop.id === 'popData') renderDataPop($('#popData'));
    return r;
  }
  function saveDbnKey() {
    const input = $('#dbnKey');
    const k = ((input && input.value) || '').trim();
    if (!KEY_RE.test(k)) { toast("That doesn't look like a Databento API key. Keys start with db-.", 'bad'); if (input) input.focus(); return; }
    dbnKey.set(k);
    toast('Key saved in this browser. Loading real data…', 'good');
    switchDataset('real');
  }
  function forgetDbnKey() {
    dbnKey.set('');
    toast('Key removed from this browser.');
    if (st.ds && st.ds.kind === 'real' && !REAL.owner) switchDataset('sample');
    else renderDataPop($('#popData'));
  }
  function stepperClick(kind, dir) {
    const tk = tick();
    if (kind === 'qty') S.qty = clamp(S.qty + dir, 1, 1000);
    else if (kind === 'price') { if (st.ticketPrice == null) st.ticketPrice = lastPrice(); if (st.ticketPrice != null) st.ticketPrice = E.roundTo(st.ticketPrice + dir, tk); }
    else if (kind === 'sl') S.sl = Math.max(tk, E.roundTo(S.sl + dir, tk));
    else if (kind === 'tp') S.tp = Math.max(tk, E.roundTo(S.tp + dir, tk));
    saveSettings();
    renderTicket(); renderQuickTrade();
  }
  function setInst(code) {
    if (code === S.inst) return;
    if (st.broker && !st.ended && (st.broker.pos || st.broker.orders.length)) { toast('Close your position and cancel working orders before switching contracts.', 'warn'); return; }
    S.inst = code; saveSettings();
    if (st.broker) {
      const fresh = !st.broker.fills.length;
      st.broker.inst = instSpec();
      if (fresh) st.broker.inst.commission = S.commission[S.inst];
    }
    renderHeader(); updateLegend(); renderTicket(); renderAccount(); requestOverlays();
  }
  function setTf(tf) {
    if (st.rep && tf * 60 < st.rep.baseSec) { toast(`This data has ${st.rep.baseSec / 60}-minute bars, so ${tfText(tf)} is not available.`, 'warn'); return; }
    S.tf = tf; saveSettings();
    renderHeader();
    if (st.rep) { rebuildAgg(); renderAll(); fitRecent(); updateDrawActions(); }
  }
  function setChartType(t) {
    S.chartType = t; saveSettings();
    if (chart) { buildMain(); buildIndicatorSeries(); if (st.agg) renderAll(); }
    renderHeader();
  }
  function setWidget(w) {
    S.layout.widget = S.layout.widget === w ? '' : w;
    saveSettings();
    applyLayout();
  }
  function wire() {
    $('#btnMenu').addEventListener('click', e => togglePopover('#popMenu', e.currentTarget, renderMenuPop));
    $('#btnSymbol').addEventListener('click', e => togglePopover('#popSymbol', e.currentTarget, renderSymbolPop));
    $('#btnTfMore').addEventListener('click', e => togglePopover('#popTf', e.currentTarget, renderTfPop));
    $('#btnChartType').addEventListener('click', e => togglePopover('#popChartType', e.currentTarget, renderChartTypePop));
    $('#btnIndicators').addEventListener('click', e => togglePopover('#popIndicators', e.currentTarget, renderIndicatorsPop));
    $('#btnReplay').addEventListener('click', e => togglePopover('#popReplay', e.currentTarget, renderSessionControls));
    $('#btnData').addEventListener('click', e => togglePopover('#popData', e.currentTarget, renderDataPop));
    $('#btnSettings').addEventListener('click', e => togglePopover('#popSettings', e.currentTarget, renderSettingsPop));
    $('#btnHelp').addEventListener('click', e => togglePopover('#popHelp', e.currentTarget, null, 'left'));
    $('#btnSpeed').addEventListener('click', e => togglePopover('#popSpeed', e.currentTarget, renderSpeedPop, 'above'));
    $('#btnJump').addEventListener('click', e => togglePopover('#popJump', e.currentTarget, renderJumpPop, 'above'));
    $('#acctName').addEventListener('click', e => togglePopover('#popAccount', e.currentTarget, renderAccountPop, 'above'));
    $('#evalBadge').addEventListener('click', () => setWidget('eval'));
    $('#btnTrade').addEventListener('click', () => setWidget('order'));
    $('#rail').addEventListener('click', e => { const b = e.target.closest('[data-panel]'); if (b) setWidget(b.dataset.panel); });
    $('#sidePanel').addEventListener('click', e => {
      if (e.target.closest('[data-close]')) { S.layout.widget = ''; saveSettings(); applyLayout(); return; }
      const g = e.target.closest('[data-gex-retry]');
      if (g) { IDB.put('gex:' + (st.rep && st.rep.date), null); loadGex(); return; }
      const a = e.target.closest('[data-acct]');
      if (a) togglePopover('#popAccount', $('#acctName'), renderAccountPop, 'above');
    });
    $('#sidePanel').addEventListener('change', e => { if (e.target.dataset.gex) onGexToggle(e.target); });

    $('#popMenu').addEventListener('click', e => {
      const b = e.target.closest('[data-theme], [data-menu]');
      if (!b) return;
      if (b.dataset.theme) { S.theme = b.dataset.theme; saveSettings(); closePopovers(); applyTheme(); return; }
      if (b.dataset.menu === 'help') { closePopovers(); togglePopover('#popHelp', $('#btnHelp'), null, 'left'); }
    });
    $('#popSymbol').addEventListener('click', e => { const b = e.target.closest('[data-inst]'); if (b) { setInst(b.dataset.inst); closePopovers(); } });
    $('#tfGroup').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b) setTf(+b.dataset.tf); });
    $('#popTf').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b) { setTf(+b.dataset.tf); closePopovers(); } });
    $('#popChartType').addEventListener('click', e => { const b = e.target.closest('[data-ctype]'); if (b) { setChartType(b.dataset.ctype); closePopovers(); } });
    $('#popSpeed').addEventListener('click', e => { const b = e.target.closest('[data-speed]'); if (b) { S.speedX = +b.dataset.speed; saveSettings(); renderTransport(); closePopovers(); } });
    $('#popJump').addEventListener('click', e => {
      const b = e.target.closest('[data-jump]');
      if (!b || b.disabled) return;
      closePopovers();
      if (b.dataset.jump === 'end') endSession(); else skipTo(+b.dataset.jump);
    });
    $('#popAccount').addEventListener('click', e => {
      const o = e.target.closest('[data-preset]');
      if (o) { $('#popAccount').dataset.pick = o.dataset.preset; $$('#popAccount [data-preset]').forEach(x => x.setAttribute('aria-checked', String(x === o))); return; }
      const a = e.target.closest('[data-acct]');
      if (!a) return;
      if (a.dataset.acct === 'close') { closePopovers(); return; }
      const bal = parseFloat($('#acctBal').value);
      closePopovers();
      newAccount($('#popAccount').dataset.pick, isFinite(bal) ? bal : null);
    });
    $('#popIndicators').addEventListener('change', onIndicatorChange);
    $('#popSettings').addEventListener('change', onSettingChange);
    $('#popSettings').addEventListener('click', e => { const b = e.target.closest('[data-seg]'); if (b) onSeg(b); });
    $('#popData').addEventListener('change', e => {
      if (e.target.id === 'csvFile') importFile(e.target.files[0]);
      if (e.target.id === 'csvTz') { S.csvTz = e.target.value; saveSettings(); }
      if (e.target.id === 'setTicks') onSettingChange(e);
    });
    const pickDs = el => {
      const opt = el.closest('[data-ds]');
      if (!opt) return;
      if (opt.dataset.ds === 'real' && !realAvailable()) { const k = $('#dbnKey'); if (k) k.focus(); return; }
      if (opt.getAttribute('aria-disabled') === 'true') return;
      if (opt.dataset.ds === (st.ds && st.ds.kind)) return;
      switchDataset(opt.dataset.ds);
    };
    $('#popData').addEventListener('click', e => {
      if (e.target.id === 'dbnSave') saveDbnKey();
      else if (e.target.id === 'dbnForget') forgetDbnKey();
      else pickDs(e.target);
    });
    $('#popData').addEventListener('keydown', e => {
      if (e.target.id === 'dbnKey' && e.key === 'Enter') { e.preventDefault(); saveDbnKey(); return; }
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-ds]')) { e.preventDefault(); pickDs(e.target); }
    });
    on(document, 'mousedown', e => {
      if (openPop && !openPop.pop.contains(e.target) && !openPop.btn.contains(e.target)) closePopovers();
      if (!e.target.closest('#ctxMenu')) hideCtx();
      if (!e.target.closest('#textEdit')) finishText(true);
    });

    $('#dayInput').addEventListener('change', e => { closePopovers(); pickDay(e.target.value); });
    $('#btnRandom').addEventListener('click', randomDay);
    $('#btnRandom2').addEventListener('click', () => { closePopovers(); randomDay(); });
    $('#btnReload').addEventListener('click', () => { closePopovers(); const v = $('#dayInput').value; if (v && !isBlind()) pickDay(v); else if (st.rep) openDay(st.dayIdx, st.blindActive); });
    $('#chkBlind').addEventListener('change', e => { S.blind = e.target.checked; saveSettings(); });
    $('#startSel').addEventListener('change', e => {
      S.start = +e.target.value; saveSettings();
      if (st.rep && st.broker && !st.broker.fills.length) { closePopovers(); openDay(st.dayIdx, st.blindActive && !st.ended); }
      else toast('The new start time applies when you restart or load another day.');
    });
    $('#btnRestart').addEventListener('click', () => { if (st.rep) openDay(st.dayIdx, st.blindActive); });
    $('#btnPlay').addEventListener('click', togglePlay);
    $('#btnStep').addEventListener('click', stepBar);
    $('#btnEnd').addEventListener('click', endSession);

    const strip = $('#strip'), hover = $('#stripHover');
    const stripMin = ev => { const r = strip.getBoundingClientRect(); return clamp((ev.clientX - r.left) / r.width, 0, 1) * 1380; };
    strip.addEventListener('pointermove', ev => {
      const sm = stripMin(ev), et = (Math.round(sm) + 1080) % 1440;
      hover.hidden = false;
      hover.textContent = pad2(Math.floor(et / 60)) + ':' + pad2(et % 60);
      hover.style.left = (sm / 13.8) + '%';
    });
    strip.addEventListener('pointerleave', () => { hover.hidden = true; });
    strip.addEventListener('click', ev => {
      if (!st.rep || st.ended) return;
      const sm = Math.round(stripMin(ev));
      if (sm <= stripFrac() * 1380) { toast('You can only skip forward. Use Restart to go back.'); return; }
      skipTo((sm + 1080) % 1440);
    });

    $('#sideTabs').addEventListener('click', e => {
      const b = e.target.closest('[data-side]');
      if (!b) return;
      S.side = +b.dataset.side; saveSettings();
      if (S.type !== 'market') { const q = quote(); if (q) st.ticketPrice = S.side === 1 ? q.bid : q.ask; }
      renderTicket();
    });
    $('#typeGroup').addEventListener('click', e => {
      const b = e.target.closest('[data-type]');
      if (!b) return;
      S.type = b.dataset.type; saveSettings();
      const q = quote();
      if (S.type !== 'market' && q) st.ticketPrice = S.type === 'limit' ? (S.side === 1 ? q.bid : q.ask) : (S.side === 1 ? q.ask + 4 * tick() : q.bid - 4 * tick());
      if (S.type === 'market') setPickPrice(false);
      renderTicket();
    });
    $('#ticketCard').addEventListener('click', e => {
      const s = e.target.closest('[data-step]');
      if (s) { const [k, d] = s.dataset.step.split(':'); stepperClick(k, +d); }
      const p = e.target.closest('[data-pos]');
      if (p) posAction(p.dataset.pos);
    });
    $('#qtyIn').addEventListener('change', e => { const v = parseInt(e.target.value, 10); S.qty = isFinite(v) ? clamp(v, 1, 1000) : S.qty; saveSettings(); renderTicket(); renderQuickTrade(); });
    $('#priceIn').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(/,/g, '')); if (isFinite(v) && v > 0) st.ticketPrice = snapTick(v); renderTicket(); });
    $('#slIn').addEventListener('change', e => { const v = parseFloat(e.target.value); if (isFinite(v) && v > 0) S.sl = snapTick(v); saveSettings(); renderTicket(); });
    $('#tpIn').addEventListener('change', e => { const v = parseFloat(e.target.value); if (isFinite(v) && v > 0) S.tp = snapTick(v); saveSettings(); renderTicket(); });
    $('#slOn').addEventListener('change', e => { S.slOn = e.target.checked; saveSettings(); renderTicket(); });
    $('#tpOn').addEventListener('change', e => { S.tpOn = e.target.checked; saveSettings(); renderTicket(); });
    $('#btnPickPrice').addEventListener('click', () => setPickPrice(!st.pickPrice));
    $('#btnSubmit').addEventListener('click', submit);
    $('#quickTrade').addEventListener('click', e => {
      const b = e.target.closest('[data-qt]');
      if (!b) return;
      submitMarket(b.dataset.qt === 'buy' ? 1 : -1);
    });
    $('#qtQty').addEventListener('change', e => { const v = parseInt(e.target.value, 10); S.qty = isFinite(v) ? clamp(v, 1, 1000) : S.qty; saveSettings(); renderTicket(); renderQuickTrade(); });
    $('#qtQty').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

    $('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; if (S.layout.bottomMin) setBottomMin(false); setTab(b.dataset.tab); });
    $('#tabs').addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = $$('#tabs [data-tab]'), i = tabs.findIndex(t => t.dataset.tab === st.tab);
      const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      setTab(n.dataset.tab); n.focus();
    });
    $('#panel-positions').addEventListener('click', e => { const b = e.target.closest('[data-pos]'); if (b) posAction(b.dataset.pos); });
    $('#panel-orders').addEventListener('click', e => { const b = e.target.closest('[data-cancel]'); if (b && st.broker && !st.ended) { E.bCancel(st.broker, +b.dataset.cancel); afterBrokerChange(); } });
    $('#panel-trades').addEventListener('click', e => {
      const r = e.target.closest('[data-trade]');
      if (!r) return;
      const id = +r.dataset.trade;
      if (st.openRows.has(id)) st.openRows.delete(id); else st.openRows.add(id);
      renderTradesPanel();
    });
    $('#panel-journal').addEventListener('click', e => {
      const d = e.target.closest('[data-jdel]'), c = e.target.closest('[data-jcancel]');
      if (c) { journal.confirm = null; renderJournal(); return; }
      if (!d) return;
      if (d.dataset.yes) deleteJournal(d.dataset.jdel);
      else { journal.confirm = d.dataset.jdel; renderJournal(); }
    });
    $('#drawActions').addEventListener('click', e => {
      const c = e.target.closest('[data-color]');
      const d = st.drawings.find(x => x.id === st.selected);
      if (!d) return;
      if (c) { pushUndo(); d.color = c.dataset.color; palOpen = false; requestOverlays(); updateDrawActions(); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'delete') deleteSelected();
      else if (act === 'order') placeFromPlanner(d);
      else if (act === 'color') { palOpen = !palOpen; updateDrawActions(); }
      else if (act === 'width') { pushUndo(); d.width = (d.width || 1) % 4 + 1; requestOverlays(); updateDrawActions(); }
      else if (act === 'edit') editText(d);
    });
    $('#textInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finishText(true); }
      if (e.key === 'Escape') { e.preventDefault(); finishText(false); }
    });
    $('#ctxMenu').addEventListener('click', onCtx);
    $('#legend').addEventListener('click', e => {
      const x = e.target.closest('[data-lx]');
      if (x) {
        const k = x.dataset.lx;
        if (k === 'gex') { S.gex.on = false; requestOverlays(); renderGexWidget(); }
        else if (k.startsWith('ema.')) S.ind.ema[+k.split('.')[1]].on = false;
        else S.ind[k].on = false;
        saveSettings();
        if (k !== 'gex') { buildIndicatorSeries(); renderAll(); } else updateLegend();
        return;
      }
      const it = e.target.closest('[data-li]');
      if (it) { if (it.dataset.li === 'gex') setWidget('gex'); else togglePopover('#popIndicators', $('#btnIndicators'), renderIndicatorsPop); }
    });
    $('#scaleBtns').addEventListener('click', e => {
      const b = e.target.closest('[data-scale]');
      if (!b || !chart) return;
      const ps = chart.priceScale('right'), o = ps.options(), k = b.dataset.scale;
      if (k === 'auto') ps.applyOptions({ autoScale: !o.autoScale });
      else if (k === 'log') ps.applyOptions({ mode: o.mode === LWC.PriceScaleMode.Logarithmic ? LWC.PriceScaleMode.Normal : LWC.PriceScaleMode.Logarithmic });
      else ps.applyOptions({ mode: o.mode === LWC.PriceScaleMode.Percentage ? LWC.PriceScaleMode.Normal : LWC.PriceScaleMode.Percentage });
      renderScaleBtns();
    });
    $('#btnScrollRt').addEventListener('click', () => { if (chart) chart.timeScale().scrollToRealTime(); renderScrollBtn(); });
    $('#modalRoot').addEventListener('click', e => {
      const t = e.target.closest('[data-m]');
      if (!t) return;
      const m = t.dataset.m;
      if (m === 'back' && e.target !== t) return;
      closeModal();
      if (m === 'same') openDay(st.dayIdx, false);
      if (m === 'random') randomDay();
      if (m === 'acct') { S.layout.widget = 'eval'; saveSettings(); applyLayout(); }
    });

    const wrap = $('#chartWrap');
    wrap.addEventListener('mousedown', onChartDown, true);
    wrap.addEventListener('touchstart', onChartDown, { capture: true, passive: false });
    wrap.addEventListener('mousemove', onChartHover);
    wrap.addEventListener('contextmenu', e => { if (!e.target.closest(UI_SEL)) showCtx(e); });
    wrap.addEventListener('dblclick', e => {
      if (e.target.closest(UI_SEL)) return;
      const d = st.drawings.find(x => x.id === st.selected);
      if (d && d.type === 'text') editText(d);
    });
    on(window, 'mousemove', onWindowMove);
    on(window, 'touchmove', onWindowMove, { passive: false });
    on(window, 'mouseup', onWindowUp);
    on(window, 'touchend', onWindowUp);
    wrap.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); $('#dropHint').hidden = false; } });
    wrap.addEventListener('dragleave', e => { if (!wrap.contains(e.relatedTarget)) $('#dropHint').hidden = true; });
    wrap.addEventListener('drop', e => { e.preventDefault(); $('#dropHint').hidden = true; const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) importFile(f); });

    // tooltips
    on(root, 'mouseover', e => {
      const el = e.target.closest('[data-tip]');
      if (!el || el === tipFor) return;
      hideTip();
      tipFor = el;
      tipTimer = setTimeout(() => { if (tipFor === el) showTip(el); }, 450);
    });
    on(root, 'mouseout', e => { const el = e.target.closest('[data-tip]'); if (el && !el.contains(e.relatedTarget)) hideTip(); });
    on(root, 'mousedown', hideTip, true);

    on(document, 'keydown', onKey);
    on(root, 'click', e => { const b = e.target.closest('[data-ai]'); if (b) { e.stopPropagation(); requestAiReview(+b.dataset.ai); } }, true);
  }
  function placeFromPlanner(d) {
    const b = st.broker;
    if (!b || st.ended) { toast('Load a session first.', 'warn'); return; }
    const side = d.type === 'long' ? 1 : -1, q = E.bQuote(b);
    const sl = Math.abs(d.entry - d.stop), tp = Math.abs(d.target - d.entry);
    let type;
    if ((side === 1 && d.entry >= q.ask) || (side === -1 && d.entry <= q.bid)) type = Math.abs(d.entry - (side === 1 ? q.ask : q.bid)) < tick() / 2 ? 'market' : 'stop';
    else type = 'limit';
    const ok = canSend(side, S.qty);
    if (!ok.ok) { toast(ok.error, 'bad'); return; }
    const r = E.bPlace(b, { side, type, qty: S.qty, price: d.entry, sl, tp });
    if (!r.ok) { toast(r.error, 'bad'); return; }
    if (r.fill) onFills([r.fill]);
    else { toast(`Working: ${side === 1 ? 'buy' : 'sell'} ${type} ${S.qty} @ ${fmtPx(d.entry)}, stop ${sl.toFixed(2)} pts, target ${tp.toFixed(2)} pts`); afterBrokerChange(); }
    pushUndo();
    st.drawings = st.drawings.filter(x => x.id !== d.id);
    select(null);
  }
  function onKey(e) {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = (tag === 'input' && !/^(checkbox|radio|button|range)$/.test(e.target.type)) || tag === 'select' || tag === 'textarea';
    if (e.key === 'Escape') {
      if ($('#modalRoot').firstChild) { closeModal(); return; }
      if (openPop) { const b = openPop.btn; closePopovers(); b.focus(); return; }
      if (!$('#ctxMenu').hidden) { hideCtx(); return; }
      if (st.creating || st.tool !== 'cursor') { setTool('cursor'); st.measureTemp = false; return; }
      if (st.pickPrice) { setPickPrice(false); return; }
      if (st.selected) { select(null); return; }
      if (isFull() && !document.fullscreenElement) setFull(false);
      return;
    }
    if (typing || $('#modalRoot').firstChild) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undoDraw(); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const k = (e.code || '').replace('Key', '').toLowerCase();
      if (k === 'r' && e.shiftKey) { e.preventDefault(); setTool('rect'); return; }
      if (k === 'r') { e.preventDefault(); resetView(); return; }
      const map = { t: 'trend', j: 'ray', h: 'hline', v: 'vline', f: 'fib', l: 'long', s: 'short' };
      if (map[k]) { e.preventDefault(); setTool(map[k]); }
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); setFull(!isFull()); return; }
    if (e.shiftKey && (e.key === 'T' || e.key === 't')) { e.preventDefault(); setWidget('order'); return; }
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
      togglePlay();
    } else if (e.key === 'ArrowRight' && !e.target.closest('#tabs')) { e.preventDefault(); stepBar(); }
    else if (e.key === 'b' || e.key === 'B') submitMarket(1);
    else if (e.key === 's' || e.key === 'S') submitMarket(-1);
    else if (e.key === 'f' || e.key === 'F') flatten();
    else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selected) { e.preventDefault(); deleteSelected(); }
  }

  // ============================================================== theme
  function applyTheme() {
    TV.setAttribute('data-tv', resolvedTheme());
    if (!chart) return;
    readColors();
    chart.applyOptions(chartOptions());
    buildMain();
    buildIndicatorSeries();
    if (st.agg) renderAll();
    if (st.tab === 'stats' || st.tab === 'journal') renderPanels();
    renderGexWidget();
  }

  // ------------------------------------------------------------ layout
  const isPhone = () => window.matchMedia('(max-width: 760px)').matches;
  const isFull = () => root.classList.contains('tt-full');
  function applyLayout() {
    const L = S.layout;
    if (L.bottomH > 0) TV.style.setProperty('--bottom-h', Math.round(L.bottomH) + 'px');
    else TV.style.removeProperty('--bottom-h');
    TV.classList.toggle('bottom-min', !!L.bottomMin);
    const bb = $('#btnBottom');
    bb.setAttribute('aria-expanded', String(!L.bottomMin));
    bb.setAttribute('aria-label', L.bottomMin ? 'Show the account manager' : 'Collapse the account manager');
    bb.dataset.tip = L.bottomMin ? 'Expand' : 'Collapse';
    const w = L.widget;
    $('#sidePanel').hidden = !w;
    for (const el of $$('#sidePanel .widget')) el.hidden = el.dataset.w !== w;
    $$('#rail [data-panel]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.panel === w)));
    $('#btnTrade').setAttribute('aria-pressed', String(w === 'order'));
    if (w === 'gex') renderGexWidget();
    if (w === 'eval') renderEvalWidget();
    if (w === 'coach') renderCoach();
    $('#btnFull').setAttribute('aria-pressed', String(isFull()));
    $('#btnFull').dataset.tip = isFull() ? 'Exit fullscreen · Shift+F' : 'Fullscreen · Shift+F';
    uiPos.key = '';
  }
  function setBottomMin(min) {
    S.layout.bottomMin = min;
    saveSettings();
    applyLayout();
  }
  function setFull(onoff) {
    if (onoff === isFull()) return;
    root.classList.toggle('tt-full', onoff);
    if (onoff && root.requestFullscreen && !document.fullscreenElement) root.requestFullscreen().catch(() => { /* not allowed here: the full-window layout still applies */ });
    if (!onoff && document.fullscreenElement === root && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    applyLayout();
  }
  function wireLayout() {
    const sp = $('#splitBottom');
    let drag = null;
    sp.addEventListener('pointerdown', e => {
      e.preventDefault();
      sp.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, h: $('#bottom').getBoundingClientRect().height };
      if (S.layout.bottomMin) { S.layout.bottomMin = false; TV.classList.remove('bottom-min'); drag.h = 36; }
      sp.classList.add('drag');
    });
    sp.addEventListener('pointermove', e => {
      if (!drag) return;
      const max = TV.getBoundingClientRect().height * 0.62;
      const h = clamp(drag.h + (drag.y - e.clientY), 90, max);
      TV.style.setProperty('--bottom-h', Math.round(h) + 'px');
      S.layout.bottomH = h;
    });
    const end = () => { if (!drag) return; drag = null; sp.classList.remove('drag'); saveSettings(); applyLayout(); };
    sp.addEventListener('pointerup', end);
    sp.addEventListener('pointercancel', end);
    sp.addEventListener('dblclick', () => setBottomMin(!S.layout.bottomMin));
    sp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); setBottomMin(!S.layout.bottomMin); return; }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const cur = $('#bottom').getBoundingClientRect().height;
      S.layout.bottomMin = false;
      S.layout.bottomH = clamp(cur + (e.key === 'ArrowUp' ? 24 : -24), 90, TV.getBoundingClientRect().height * 0.62);
      saveSettings(); applyLayout();
    });
    $('#btnBottom').addEventListener('click', () => setBottomMin(!S.layout.bottomMin));
    $('#btnFull').addEventListener('click', () => setFull(!isFull()));
    on(document, 'fullscreenchange', () => { if (!document.fullscreenElement && isFull()) { root.classList.remove('tt-full'); applyLayout(); } });
  }

  // ================================================================ boot
  async function boot() {
    TV.setAttribute('data-tv', resolvedTheme());
    readColors();
    if (isPhone() && !store.get('layoutSeen', false)) { S.layout.widget = ''; S.layout.bottomMin = true; store.set('layoutSeen', true); }
    $('#btnMagnet').setAttribute('aria-pressed', String(S.magnet));
    wire();
    wireLayout();
    applyLayout();
    renderStripStatic();
    renderHeader();
    if (!LWC || !LWC.createChart) {
      $('#chartEmpty').textContent = 'The chart library did not load. Check your connection and reload the page.';
      renderEverything();
      return;
    }
    chart = LWC.createChart($('#chart'), chartOptions());
    ictPrim = new IctPrimitive();
    gexPrim = new GexPrimitive();
    drawPrim = new DrawingPrimitive();
    overlay = new OverlayPrimitive();
    axisPrim = new AxisPrimitive();
    buildMain();
    buildIndicatorSeries();
    chart.subscribeCrosshairMove(p => {
      const lg = p && p.logical != null && p.time != null ? Math.round(p.logical) : null;
      if (lg !== st.hoverIdx) { st.hoverIdx = lg; updateLegend(); }
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => { if (st.selected) updateDrawActions(); renderScrollBtn(); });
    $('#tools').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tool) setTool(st.tool === b.dataset.tool && b.dataset.tool !== 'cursor' ? 'cursor' : b.dataset.tool);
      else if (b.id === 'btnMagnet') { S.magnet = !S.magnet; saveSettings(); b.setAttribute('aria-pressed', String(S.magnet)); }
      else if (b.id === 'btnHideDraw') { st.hideDraw = !st.hideDraw; b.setAttribute('aria-pressed', String(st.hideDraw)); select(null); requestOverlays(); }
      else if (b.id === 'btnClearDraw') { if (!st.drawings.length) return; pushUndo(); st.drawings = []; select(null); toast('Drawings removed. Ctrl+Z brings them back.'); }
    });
    setTool('cursor');
    on(window.matchMedia('(prefers-color-scheme: light)'), 'change', applyTheme);
    const mo = new MutationObserver(applyTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    cleanups.push(() => mo.disconnect());
    // countdown and clock keep ticking while paused (the candle timer runs on market time)
    const iv = setInterval(() => { if (st.rep && !destroyed && axisPrim.req) axisPrim.req(); }, 1000);
    cleanups.push(() => clearInterval(iv));

    const lastDay = E.lastCompletedTradingDay(Date.now());
    st.sample = E.SampleDataset(lastDay);
    st.real = E.RealDataset(E.FIRST_REAL_DAY, lastDay);
    const wanted = S.dataset;
    setDataset(wanted === 'real' ? 'real' : 'sample');
    const Pm = opts.params || {};
    if (Pm.start != null && isFinite(+Pm.start) && STARTS.includes(+Pm.start)) S.start = +Pm.start;
    if (Pm.blind != null) S.blind = !!Pm.blind;
    if (Pm.tf != null && TFS.includes(+Pm.tf)) S.tf = +Pm.tf;
    if (Pm.speed != null && SPEEDS.includes(+Pm.speed)) S.speedX = +Pm.speed;
    renderHeader();
    if (opts.lesson) {
      const card = $('#lessonCard');
      card.innerHTML = `<h2>Practice: ${esc(opts.lesson.title)}</h2><p>${esc(opts.lesson.task)}</p><a class="btn small" href="/learn/${encodeURIComponent(opts.lesson.slug)}">Back to the lesson</a>`;
      card.hidden = false;
      S.layout.widget = 'order';
      applyLayout();
    }
    initJournal();
    if (Pm.random) await randomDay();
    else if (Pm.day) await pickDay(Pm.day);
    else await openLatest();
    if (destroyed) return;
    if (!st.rep && !st.loading) fallbackToSample(!!Pm.random);

    const saved = await IDB.get('csv');
    if (destroyed) return;
    if (saved && saved.bars && saved.bars.t && saved.bars.t.length) {
      try {
        st.csv = { ds: E.CsvDataset(saved.name || 'Imported CSV', saved.bars) };
        if (wanted === 'csv' && !Pm.random && !Pm.day && st.csv.ds.days.length && st.broker && !st.broker.fills.length && !st.playing) {
          setDataset('csv');
          loadSession(st.ds.days.length - 1, false);
        }
      } catch (e) { st.csv = null; }
    }
  }
  if (opts.debug) window.__tt = { st, get S() { return S; }, E, get acct() { return acct; }, get chart() { return chart; }, ict: () => ictState.s, journal, y: p => priceToY(p), x: i => chart.timeScale().logicalToCoordinate(i), advance: s => { afterJump(advanceTo(st.clockT + s, true, false)); } };
  boot();
  return {
    destroy() {
      destroyed = true;
      pause();
      closePopovers();
      if (document.fullscreenElement === root && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      root.classList.remove('tt-full');
      cleanups.forEach(f => { try { f(); } catch (e) { /* already removed */ } });
      try { if (chart) chart.remove(); } catch (e) { /* already removed */ }
      chart = null;
      if (opts.debug && window.__tt) delete window.__tt;
    }
  };
}
