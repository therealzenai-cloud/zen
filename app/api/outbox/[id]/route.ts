import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/data';
import { parseAddresses } from '@/lib/email-send';

export const dynamic = 'force-dynamic';

const Edit = z.object({
  account: z.string().max(200).nullable().optional(),
  to: z.string().min(3).max(2000).optional(),
  cc: z.string().max(2000).nullable().optional(),
  subject: z.string().max(300).optional(),
  text: z.string().min(1).max(50_000).optional(),
});

/** PATCH /api/outbox/:id: edit an email that is still awaiting approval. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const parsed = Edit.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: 'Nothing valid to change.' }, { status: 400 });
  const p = parsed.data;
  if (p.to !== undefined && !parseAddresses(p.to)?.length) return NextResponse.json({ ok: false, error: 'Check the To addresses.' }, { status: 400 });
  if (p.cc !== undefined && parseAddresses(p.cc) === null) return NextResponse.json({ ok: false, error: 'Check the Cc addresses.' }, { status: 400 });
  const db = getDb();
  const ok = db.outbox.edit(params.id, { to: p.to, cc: p.cc, subject: p.subject, body: p.text, accountId: p.account });
  if (!ok) return NextResponse.json({ ok: false, error: 'Only an email awaiting approval can be edited.' }, { status: 409 });
  return NextResponse.json({ ok: true, item: db.outbox.get(params.id) });
}
