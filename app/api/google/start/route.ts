import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { googleAuthUrl, googleRedirectUri } from '@/lib/google-auth';

export const dynamic = 'force-dynamic';

/** GET /api/google/start: send the operator to Google's sign-in, with a one-time state cookie against forged callbacks. */
export async function GET(req: Request) {
  const here = new URL(req.url);
  const callback = new URL(googleRedirectUri());
  // The state cookie must live on the same host Google sends the operator back to.
  if (here.host !== callback.host) return NextResponse.redirect(new URL('/api/google/start', callback.origin));
  let url: string;
  try {
    url = googleAuthUrl(randomBytes(24).toString('hex'));
  } catch (err) {
    return NextResponse.redirect(new URL(`/integrations?google=${encodeURIComponent(err instanceof Error ? err.message : 'error')}#google`, here.origin));
  }
  const state = new URL(url).searchParams.get('state')!;
  const res = NextResponse.redirect(url);
  res.cookies.set('zen_google_state', state, { httpOnly: true, sameSite: 'lax', path: '/api/google', maxAge: 600 });
  return res;
}
