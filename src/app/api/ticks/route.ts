import { NextResponse, type NextRequest } from 'next/server';
import E from '@/lib/engine';
import { CONTINUOUS, parseOhlcvJson, rangeForm } from '@/lib/databento';
import { encodeSeconds } from '@/lib/ticks';
import { DATE, dataKey, databentoFetch, fail, overLimit, upstreamFail } from '@/lib/dataAccess';

// Real 1-second NQ bars for one two-hour slice of a Globex session, for tick-by-tick replay.
// Slice 0 starts at 18:00 ET the evening before; slice 11 ends at the 17:00 ET close.

export const runtime = 'nodejs';
export const maxDuration = 30;

const PART_SEC = 7200;
const PARTS = 12;

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const date = q.get('date') || '';
  const part = Number(q.get('part'));
  const symbol = (q.get('symbol') || 'NQ').toUpperCase() as keyof typeof CONTINUOUS;
  if (!(symbol in CONTINUOUS)) return fail('Unknown symbol.', 400);
  if (!DATE.test(date) || !E.isTradingDay(date) || date < E.FIRST_REAL_DAY) return fail('Pick a trading day.', 400);
  if (!Number.isInteger(part) || part < 0 || part >= PARTS) return fail('Unknown part of the session.', 400);
  if (overLimit(req, 'ticks', 240)) return fail('Too many requests. Wait a few minutes and try again.', 429);

  const auth = await dataKey(req);
  if ('res' in auth) return auth.res;

  const open = E.etToUtc(E.addDays(date, -1), 18, 0), close = E.etToUtc(date, 17, 0);
  const startSec = open + part * PART_SEC;
  const endSec = Math.min(startSec + PART_SEC, close, Math.floor(Date.now() / 1000) - 60);
  if (endSec <= startSec) return fail('That part of the session has not traded yet.', 400);

  let res: Response;
  try {
    res = await databentoFetch(auth.key, rangeForm({
      symbol: CONTINUOUS[symbol], schema: 'ohlcv-1s',
      start: new Date(startSec * 1000).toISOString(), end: new Date(endSec * 1000).toISOString()
    }), 25_000);
  } catch {
    return fail('Databento did not answer in time. Try again.', 504);
  }
  if (!res.ok) return upstreamFail(res);

  const { bars } = parseOhlcvJson(await res.text());
  return NextResponse.json(
    { symbol, date, part, start: startSec, end: endSec, sec: encodeSeconds(bars, 0.25) },
    { headers: { 'Cache-Control': 'private, max-age=2592000' } }
  );
}
