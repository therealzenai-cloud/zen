import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/data';
import { OUTBOX_STATUSES, type OutboxStatus } from '@/lib/outbox';
import { parseAddresses, sendingAccounts } from '@/lib/email-send';
import { filmingMode } from '@/lib/paths';

export const dynamic = 'force-dynamic';

/** GET /api/outbox?status=awaiting_approval: the Zen outbox, newest first, with counts and the sending accounts (no secrets). */
export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get('status');
  const status = OUTBOX_STATUSES.find((s) => s === raw) as OutboxStatus | undefined;
  const db = getDb();
  return NextResponse.json({ items: db.outbox.list(status), counts: db.outbox.counts(), accounts: sendingAccounts(), demo: filmingMode() });
}

const Compose = z.object({
  account: z.string().max(200).optional(),
  to: z.string().min(3).max(2000),
  cc: z.string().max(2000).optional(),
  subject: z.string().max(300),
  text: z.string().min(1).max(50_000),
});

/** POST /api/outbox: write a new email. It is queued for approval; nothing is sent. */
export async function POST(req: Request) {
  const parsed = Compose.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: 'Fill in a recipient and a message.' }, { status: 400 });
  if (!parseAddresses(parsed.data.to)?.length) return NextResponse.json({ ok: false, error: 'Check the To addresses (separate several with commas).' }, { status: 400 });
  if (parseAddresses(parsed.data.cc) === null) return NextResponse.json({ ok: false, error: 'Check the Cc addresses.' }, { status: 400 });
  const item = getDb().outbox.queue({ accountId: parsed.data.account ?? null, to: parsed.data.to, cc: parsed.data.cc ?? null, subject: parsed.data.subject, body: parsed.data.text, source: 'compose' });
  return NextResponse.json({ ok: true, item }, { status: 201 });
}
