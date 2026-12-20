import { NextResponse, type NextRequest } from 'next/server';
import E from '@/lib/engine';
import { NQ_OPTION_GROUPS, createCsvReader, parentForm } from '@/lib/databento';
import { createGexCollector } from '@/lib/gexData';
import { DATE, dataKey, databentoFetch, fail, overLimit, upstreamDetail } from '@/lib/dataAccess';
import { upstreamError } from '@/lib/databento';

// GEX levels for a replay day, calculated from the CME options on NQ futures: definitions for
// every option family, then the previous session's settlement prices and open interest.
// Only the levels go back to the browser, never the raw records.

export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_BYTES = 600 * 1024 * 1024;
type Row = (v: string[], ix: Record<string, number>) => void;
type Pull = { ok: true } | { ok: false; status: number; detail: string };

function prevTradingDay(d: string) {
  let p = E.addDays(d, -1);
  for (let i = 0; i < 10 && !E.isTradingDay(p); i++) p = E.addDays(p, -1);
  return p;
}
const iso = (sec: number) => new Date(sec * 1000).toISOString();

async function pull(key: string, symbols: string[], schema: string, start: number, end: number, onRow: Row, deadline: number): Promise<Pull> {
  const left = deadline - Date.now();
  if (left < 3000) return { ok: false, status: 504, detail: 'out of time' };
  let res: Response;
  try {
    res = await databentoFetch(key, parentForm({ symbols, schema, start: iso(start), end: iso(end) }), left, 'text/csv');
  } catch {
    return { ok: false, status: 504, detail: 'timeout' };
  }
  if (!res.ok) return { ok: false, status: res.status, detail: await upstreamDetail(res) };
  const reader = createCsvReader(onRow);
  const dec = new TextDecoder();
  let bytes = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) return { ok: false, status: 413, detail: 'response too large' };
      reader.push(dec.decode(chunk, { stream: true }));
    }
  } catch {
    return { ok: false, status: 504, detail: 'connection dropped' };
  }
  reader.push(dec.decode());
  reader.end();
  return { ok: true };
}

/** One group of parent symbols; when Databento can't resolve the group, each symbol on its own. */
async function pullGroup(key: string, group: string[], schema: string, start: number, end: number, onRow: Row, deadline: number): Promise<Pull> {
  const r = await pull(key, group, schema, start, end, onRow, deadline);
  if (r.ok || r.status !== 422 || group.length === 1) return r;
  let any: Pull = r;
  for (const sym of group) {
    const one = await pull(key, [sym], schema, start, end, onRow, deadline);
    if (one.ok) any = one;
    else if (one.status !== 422) return one;
  }
  return any.ok ? any : { ok: true };
}

async function all<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); }
  }));
  return out;
}

export async function GET(req: NextRequest) {
  const date = req.nextUrl.searchParams.get('date') || '';
  if (!DATE.test(date) || !E.isTradingDay(date)) return fail('Pick a trading day.', 400);
  if (date <= E.FIRST_REAL_DAY || date > E.msToDate(Date.now() + 86_400_000)) return fail(`GEX levels cover ${E.FIRST_REAL_DAY} onwards.`, 400);
  if (overLimit(req, 'gex', 20)) return fail('Too many GEX requests. Wait a few minutes and try again.', 429);
  const auth = await dataKey(req);
  if ('res' in auth) return auth.res;

  const prevDate = prevTradingDay(date);
  const now = Math.floor(Date.now() / 1000) - 120;
  const asOf = E.etToUtc(date, 9, 30);
  const settleTime = E.etToUtc(prevDate, 16, 0);
  const defStart = E.dateToMs(prevDate) / 1000, defEnd = Math.min(defStart + 86400, now);
  // settlements come in the evening after the close; open interest the next morning
  const statStart = E.etToUtc(prevDate, 15, 0), statEnd = Math.min(E.etToUtc(date, 9, 0), now);
  if (statEnd <= statStart) return fail('The previous session has not settled yet.', 400);
  const deadline = Date.now() + 54_000;

  const g = createGexCollector({ date, prevDate, asOf, settleTime });
  const def: Row = (v, ix) => g.definition(v, ix);
  const st: Row = (v, ix) => g.statistic(v, ix);
  const jobs: (() => Promise<Pull>)[] = [];
  for (const grp of NQ_OPTION_GROUPS) {
    jobs.push(() => pullGroup(auth.key, grp, 'definition', defStart, defEnd, def, deadline));
    jobs.push(() => pullGroup(auth.key, grp, 'statistics', statStart, statEnd, st, deadline));
  }
  const results = await all(jobs, 6);
  const bad = results.find(r => !r.ok) as Extract<Pull, { ok: false }> | undefined;
  if (bad) {
    if (bad.status === 504) return fail('Databento took too long to send the options data. Try again in a moment.', 504);
    if (bad.status === 413) return fail('The options data for that day was larger than expected.', 502);
    const e = upstreamError(bad.status, bad.detail);
    return fail(e.error, e.status);
  }

  // definitions may only come with the start of a session; look back to the one before
  let cov = g.coverage();
  if (cov.options < 500) {
    const earlier = E.etToUtc(E.addDays(prevDate, -1), 12, 0);
    await all(NQ_OPTION_GROUPS.map(grp => () => pullGroup(auth.key, grp, 'definition', earlier, defStart, def, deadline)), 6);
    cov = g.coverage();
  }
  // open interest sometimes lands later in the morning; look again up to the close of the day
  if (cov.options > 0 && cov.withOi < cov.options * 0.2) {
    const lateStart = statEnd, lateEnd = Math.min(E.etToUtc(date, 20, 0), now);
    if (lateEnd > lateStart) {
      await all(NQ_OPTION_GROUPS.map(grp => () => pullGroup(auth.key, grp, 'statistics', lateStart, lateEnd, st, deadline)), 6);
      cov = g.coverage();
    }
  }
  if (!cov.options) return fail(`Databento has no NQ options definitions for ${prevDate}.`, 404);
  const out = g.finish();
  if ('error' in out) return fail(out.error as string, 404);
  return NextResponse.json(Object.assign(out, { coverage: cov }), {
    headers: { 'Cache-Control': 'private, max-age=2592000' }
  });
}
