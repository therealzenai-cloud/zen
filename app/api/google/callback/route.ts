import { NextResponse } from 'next/server';
import { completeGoogleSignIn } from '@/lib/google-auth';
import { logEvent } from '@/lib/activity-events';
import { DEPT } from '@/lib/activity';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** GET /api/google/callback: Google sends the operator back here after Allow (or Cancel). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (msg: string) => {
    const res = NextResponse.redirect(new URL(`/integrations?google=${encodeURIComponent(msg)}#google`, url.origin));
    res.cookies.delete({ name: 'zen_google_state', path: '/api/google' });
    return res;
  };
  if (url.searchParams.get('error')) return back(url.searchParams.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : `Google said: ${url.searchParams.get('error')}`);
  const expected = req.headers.get('cookie')?.match(/(?:^|;\s*)zen_google_state=([^;]+)/)?.[1];
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!expected || !state || state !== expected || !code) return back('The sign-in link expired. Try again.');
  try {
    const { email } = await completeGoogleSignIn(code);
    logEvent({ department: DEPT.comms, source: 'app:connections', summary: 'Signed in with Google', recordId: 'google', data: { scopes: 'gmail, calendar, sheets, drive' } });
    return back(`connected:${email}`);
  } catch (err) {
    return back(err instanceof Error ? err.message : 'Sign-in failed.');
  }
}
