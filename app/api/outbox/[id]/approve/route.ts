import { NextResponse } from 'next/server';
import { getDb } from '@/lib/data';
import { approveAndSend } from '@/lib/email-send';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/outbox/:id/approve { confirm: true }: the operator's Approve & send.
 * The one place a Zen email leaves the building (lib/email-send.ts). Without
 * confirm it answers 409, so a stray POST never sends.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const body = (await req.json().catch(() => null)) as { confirm?: unknown } | null;
  if (body?.confirm !== true) return NextResponse.json({ ok: false, error: 'Sending needs { "confirm": true }.' }, { status: 409 });
  const db = getDb();
  const result = await approveAndSend(db, params.id);
  if (!result.ok) return NextResponse.json({ ...result, item: db.outbox.get(params.id) }, { status: result.status });
  return NextResponse.json({ ...result, item: db.outbox.get(params.id) });
}
