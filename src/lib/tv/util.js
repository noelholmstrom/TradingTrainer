// Small helpers for the replay screen: number and time formatting, local storage, IndexedDB.
import E from '../engine.js';

export const MINUS = '−';
export const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const pad2 = n => String(n).padStart(2, '0');
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const money2 = x => Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = money2;
/** Prices as the chart shows them: two decimals, no thousands separators. */
export const fmtPx = x => (x == null || !isFinite(x) ? '—' : x.toFixed(2));
/** Prices in tables and panels: with thousands separators. */
export const fmtPrice = x => (x == null || !isFinite(x) ? '—' : x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export function fmtUsd(x) { if (x == null || !isFinite(x)) return '—'; return (x > 0.004 ? '+' : x < -0.004 ? MINUS : '') + '$' + money2(x); }
export function fmtUsdPlain(x) { return x == null || !isFinite(x) ? '—' : (x < -0.004 ? MINUS : '') + '$' + money2(x); }
export function fmtPts(x) { if (x == null || !isFinite(x)) return '—'; return (x > 0 ? '+' : x < 0 ? MINUS : '') + Math.abs(x).toFixed(2); }
export function fmtR(x) { if (x == null || !isFinite(x)) return '—'; return (x > 0.004 ? '+' : x < -0.004 ? MINUS : '') + Math.abs(x).toFixed(2) + 'R'; }
export function fmtPct(x) { return x == null || !isFinite(x) ? '—' : Math.round(x * 100) + '%'; }
export function fmtPF(x) { return x == null ? '—' : x === Infinity ? '∞' : x.toFixed(2); }
export function fmtNum(x, d) { return x == null || !isFinite(x) ? '—' : x.toFixed(d); }
/** Big dollar amounts the short way: $1.24B, $820M, $15.2K. */
export function fmtBig(x) {
  if (x == null || !isFinite(x)) return '—';
  const a = Math.abs(x), s = x < 0 ? MINUS : '+';
  if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B';
  if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M';
  if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'K';
  return s + '$' + a.toFixed(0);
}
export function fmtVol(v) {
  if (v == null || !isFinite(v)) return '—';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
}
export const signCls = x => (x > 0.004 ? 'pos-txt' : x < -0.004 ? 'neg-txt' : '');
export function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export function wallParts(t) { const d = new Date(t * 1000); return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }; }
export function etHM(utc) { const d = new Date(E.toET(utc) * 1000); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); }
export function etHMS(utc) { const d = new Date(E.toET(Math.floor(utc)) * 1000); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds()); }
export function dayLabel(d) { const dt = new Date(E.dateToMs(d)); return `${WD[dt.getUTCDay()]} ${dt.getUTCDate()} ${MON[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`; }
export function shortDay(d) { const dt = new Date(E.dateToMs(d)); return `${WD[dt.getUTCDay()]} ${dt.getUTCDate()} ${MON[dt.getUTCMonth()]} '${String(dt.getUTCFullYear()).slice(2)}`; }
export const sessionMinute = utc => { const m = E.etMinuteOfDay(utc); return m >= 1080 ? m - 1080 : m + 360; };
export function countdown(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${pad2(m)}:${pad2(r)}` : `${pad2(m)}:${pad2(r)}`;
}

export const store = {
  get(k, d) { try { const v = localStorage.getItem('tt.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('tt.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable here */ } },
  del(k) { try { localStorage.removeItem('tt.' + k); } catch (e) { /* storage unavailable here */ } }
};

export const IDB = {
  open() {
    return new Promise((res, rej) => {
      try {
        const r = indexedDB.open('tradingtrainer', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    });
  },
  timeout(p) { return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]); },
  async put(k, v) {
    try {
      const db = await this.timeout(this.open());
      await this.timeout(new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }));
      return true;
    } catch (e) { return false; }
  },
  async get(k) {
    try {
      const db = await this.timeout(this.open());
      return await this.timeout(new Promise((res, rej) => { const rq = db.transaction('kv').objectStore('kv').get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }));
    } catch (e) { return undefined; }
  }
};

/** A short click for fills, made with Web Audio so there is no file to load. */
let audioCtx = null;
export function clickSound(kind) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime, o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(kind === 'bad' ? 520 : 880, t);
    o.frequency.exponentialRampToValueAtTime(kind === 'bad' ? 330 : 1320, t + 0.08);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + 0.16);
  } catch (e) { /* no audio here */ }
}
