import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sendSlackMessage } from '@/lib/connectors/slack';
import { getDb } from '@/lib/data';
import { parseAddresses } from '@/lib/email-send';
import { sendWhatsAppMessage } from '@/lib/connectors/whatsapp-send';

export const dynamic = 'force-dynamic';

/**
 * Replies the server can actually deliver. Slack sends via the bot token.
 * Email NEVER sends directly: it is queued in the Zen outbox (lib/outbox.ts)
 * and leaves only when the operator presses Approve & send on /outbox.
 * WhatsApp stays a client-side deep link (the local store is read-only).
 * A non-ok result is honest (502) so the UI can say why.
 */
const ReplySchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('slack'), channel: z.string().min(1), text: z.string().min(1).max(4000) }),
  z.object({ source: z.literal('whatsapp'), jid: z.string().min(1), text: z.string().min(1).max(4000) }),
  z.object({
    source: z.literal('email'),
    account: z.string().optional(),
    to: z.string().email(),
    subject: z.string().max(300).optional(),
    text: z.string().min(1).max(20000),
  }),
]);

export async function POST(request: Request) {
  const parsed = ReplySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  if (parsed.data.source === 'slack') {
    const result = await sendSlackMessage(parsed.data.channel, parsed.data.text);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  }

  if (parsed.data.source === 'whatsapp') {
    const result = await sendWhatsAppMessage(parsed.data.jid, parsed.data.text);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  }

  if (!parseAddresses(parsed.data.to)?.length) return NextResponse.json({ ok: false, error: 'no valid recipient address' }, { status: 400 });
  const item = getDb().outbox.queue({
    accountId: parsed.data.account ?? null,
    to: parsed.data.to,
    subject: parsed.data.subject ?? '(no subject)',
    body: parsed.data.text,
    source: 'inbox-reply',
  });
  return NextResponse.json({ ok: true, queued: true, id: item.id, detail: 'Queued in Outbox for your approval' });
}
