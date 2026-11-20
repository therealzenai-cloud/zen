import Link from 'next/link';
import { getDb } from '@/lib/data';
import { PageHeader } from '@/components/PageHeader';
import { SectionHead } from '@/components/terminal';
import { OutboxCard, OutboxCompose } from '@/components/outbox/OutboxClient';
import { OUTBOX_STATUSES, type OutboxStatus } from '@/lib/outbox';
import { sendingAccounts } from '@/lib/email-send';
import { filmingMode } from '@/lib/paths';

export const dynamic = 'force-dynamic';

/**
 * Outbox (Zen): every email the company sends waits here for approval
 * (lib/outbox.ts). Replies from the Comms inbox and new emails written here
 * land as "Awaiting approval"; Approve & send sends through the connected
 * Gmail account (lib/email-send.ts). Each step is in the company records.
 */

const TABS: { status: OutboxStatus; label: string }[] = [
  { status: 'awaiting_approval', label: 'Awaiting approval' },
  { status: 'sent', label: 'Sent' },
  { status: 'failed', label: 'Failed' },
  { status: 'discarded', label: 'Discarded' },
];

export default function OutboxPage(props: { searchParams?: { status?: string; compose?: string } }) {
  // props can be absent when the page is called directly (tests/smoke.test.ts).
  const raw = props?.searchParams?.status;
  const status: OutboxStatus = OUTBOX_STATUSES.find((s) => s === raw) ?? 'awaiting_approval';
  const db = getDb();
  const counts = db.outbox.counts();
  const items = db.outbox.list(status);
  const accounts = sendingAccounts();
  const demo = filmingMode();
  const blockedReason = demo
    ? 'Demo mode is on, so nothing is sent. Turn it off in Settings to send real email.'
    : accounts.length === 0
      ? 'Connect Gmail on the Connections page to send.'
      : null;

  return (
    <div>
      <PageHeader
        eyebrow={`${counts.awaiting_approval} awaiting approval · ${counts.sent} sent`}
        title="Outbox"
      />

      <div className="mb-5">
        <OutboxCompose accounts={accounts} open={props?.searchParams?.compose === '1'} />
      </div>

      {blockedReason && (
        <div className="mb-5 rounded-[10px] border border-dashed border-os-border-strong px-4 py-3 text-[13px] text-os-muted">
          {blockedReason}{' '}
          {!demo && (
            <Link href="/integrations#gmail" className="text-os-text underline underline-offset-2">
              Open Connections
            </Link>
          )}
        </div>
      )}

      <nav aria-label="Outbox status" className="mb-5 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link
            key={t.status}
            href={t.status === 'awaiting_approval' ? '/outbox' : `/outbox?status=${t.status}`}
            className={`rounded-[8px] border px-3 py-1.5 text-[12.5px] transition-colors ${status === t.status ? 'border-[var(--accent-line)] bg-[var(--accent-soft)] text-os-text' : 'border-os-border text-os-muted hover:text-os-text'}`}
          >
            {t.label} · {counts[t.status]}
          </Link>
        ))}
      </nav>

      <SectionHead label={TABS.find((t) => t.status === status)!.label} count={items.length} />
      {items.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-os-border px-6 py-10 text-center text-[13px] text-os-muted">
          {status === 'awaiting_approval'
            ? 'Nothing is waiting. Replies you write in Comms and emails you write here wait in this list until you approve them.'
            : 'Nothing here yet.'}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <OutboxCard key={`${item.id}-${item.updatedAt}`} item={item} accounts={accounts} canSend={!blockedReason} blockedReason={blockedReason} />
          ))}
        </ul>
      )}
    </div>
  );
}
