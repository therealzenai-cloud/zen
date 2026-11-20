import { NextResponse } from 'next/server';
import { getDb } from '@/lib/data';

export const dynamic = 'force-dynamic';

/** POST /api/outbox/:id/discard: drop an email that is awaiting approval (or failed). It stays on record as discarded. */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const db = getDb();
  if (!db.outbox.discard(params.id)) return NextResponse.json({ ok: false, error: 'Only an email awaiting approval or a failed one can be discarded.' }, { status: 409 });
  return NextResponse.json({ ok: true, item: db.outbox.get(params.id) });
}
