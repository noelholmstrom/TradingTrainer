import { NextResponse, type NextRequest } from 'next/server';
import { looksLikeDatabentoKey, upstreamError } from '@/lib/databento';
import { isDataOwner, ownerDataEnabled } from '@/lib/realData';
import { supabaseConfigured } from '@/lib/supabase/config';
import { getUser } from '@/lib/supabase/server';

// Shared by the routes that fetch from Databento. The key is either the trader's own (sent per
// request, never stored or logged) or the site's key, which only DATA_OWNER_EMAILS may use.

export const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

const hits = new Map<string, number[]>();
/** A simple per-IP limit, per route: true when this request is over it. */
export function overLimit(req: NextRequest, bucket: string, max: number, windowMs = 600_000): boolean {
  const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
  const key = bucket + ':' + ip, now = Date.now();
  const recent = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (recent.length >= max) return true;
  recent.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(key, recent);
  return false;
}

/** The Databento key to use for this request, or an error response. */
export async function dataKey(req: NextRequest): Promise<{ key: string } | { res: NextResponse }> {
  const own = (req.headers.get('x-databento-key') || '').trim();
  if (own) {
    if (!looksLikeDatabentoKey(own)) return { res: fail("That doesn't look like a Databento API key. Keys start with db-.", 400) };
    return { key: own };
  }
  const user = supabaseConfigured ? await getUser() : null;
  if (!ownerDataEnabled() || !isDataOwner(user?.email)) return { res: fail('Add your Databento API key under Data to load real days.', 401) };
  return { key: process.env.DATABENTO_API_KEY as string };
}

export const databentoBase = () => (process.env.DATABENTO_BASE_URL || 'https://hist.databento.com').replace(/\/+$/, '');

/** POST a timeseries request to Databento. */
export function databentoFetch(key: string, form: URLSearchParams, timeoutMs: number, accept = 'application/json') {
  return fetch(`${databentoBase()}/v0/timeseries.get_range`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: accept
    },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store'
  });
}

/** Databento's error detail, if the body has one. */
export async function upstreamDetail(res: Response): Promise<string> {
  try {
    const j = await res.json();
    if (j && typeof j.detail === 'string') return j.detail;
    if (j && j.detail && typeof j.detail.message === 'string') return j.detail.message;
  } catch { /* not JSON */ }
  return '';
}

/** An error response for a failed Databento call. */
export async function upstreamFail(res: Response) {
  const e = upstreamError(res.status, await upstreamDetail(res));
  return fail(e.error, e.status);
}
