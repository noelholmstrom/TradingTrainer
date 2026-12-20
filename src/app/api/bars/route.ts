import { NextResponse, type NextRequest } from 'next/server';
import E from '@/lib/engine';
import { CONTINUOUS, parseOhlcvJson, rangeForm } from '@/lib/databento';
import { DATE, dataKey, databentoFetch, fail, overLimit, upstreamFail } from '@/lib/dataAccess';

// Real 1-minute NQ/MNQ bars from Databento for a few Globex sessions.

export const runtime = 'nodejs';
export const maxDuration = 30;

const MAX_SPAN_DAYS = 14;

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const from = q.get('from') || '';
  const to = q.get('to') || '';
  const symbol = (q.get('symbol') || 'NQ').toUpperCase() as keyof typeof CONTINUOUS;
  if (!(symbol in CONTINUOUS)) return fail('Unknown symbol.', 400);
  if (!DATE.test(from) || !DATE.test(to) || from > to) return fail('Pick a valid date range.', 400);
  if (from < E.FIRST_REAL_DAY || to > E.msToDate(Date.now())) {
    return fail(`Real data covers ${E.FIRST_REAL_DAY} up to the last finished session.`, 400);
  }
  if ((E.dateToMs(to) - E.dateToMs(from)) / 86_400_000 > MAX_SPAN_DAYS) return fail(`Ask for at most ${MAX_SPAN_DAYS} days at a time.`, 400);
  if (overLimit(req, 'bars', 120)) return fail('Too many requests. Wait a few minutes and try again.', 429);

  const auth = await dataKey(req);
  if ('res' in auth) return auth.res;

  // Sessions run 18:00 ET the evening before to 17:00 ET.
  const start = new Date(E.etToUtc(E.addDays(from, -1), 18, 0) * 1000).toISOString();
  const end = new Date(E.etToUtc(to, 17, 0) * 1000).toISOString();

  let res: Response;
  try {
    res = await databentoFetch(auth.key, rangeForm({ symbol: CONTINUOUS[symbol], start, end }), 25_000);
  } catch {
    return fail('Databento did not answer in time. Try again.', 504);
  }
  if (!res.ok) return upstreamFail(res);

  const { bars, skipped } = parseOhlcvJson(await res.text());
  return NextResponse.json(
    { symbol, from, to, count: bars.t.length, skipped, bars },
    // Private: the data is licensed to whoever's key fetched it, so no shared caches.
    { headers: { 'Cache-Control': 'private, max-age=604800' } }
  );
}
