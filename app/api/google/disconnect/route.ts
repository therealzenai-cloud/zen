import { NextResponse } from 'next/server';
import { googleSignOut } from '@/lib/google-auth';
import { logEvent } from '@/lib/activity-events';
import { DEPT } from '@/lib/activity';

export const dynamic = 'force-dynamic';

/** POST /api/google/disconnect: revoke Zen's Google access and forget the login. */
export async function POST() {
  await googleSignOut();
  logEvent({ department: DEPT.comms, source: 'app:connections', summary: 'Signed out of Google', recordId: 'google' });
  return NextResponse.json({ ok: true });
}
