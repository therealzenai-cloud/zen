import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * The Zen outbox: every email the company sends waits here for the operator's
 * approval. Nothing leaves until a person presses Approve & send on /outbox;
 * then lib/email-send.ts sends it through the connected Gmail account over
 * SMTP (the same app password that reads the inbox).
 *
 *   awaiting_approval → sending → sent
 *                              ↘ failed → (approve again) sending …
 *   awaiting_approval | failed → discarded
 *
 * Rows are never deleted. Every create and status change also lands in the
 * company records (lib/activity.ts) under the row's department, Comms by default.
 */

type Sqlite = InstanceType<typeof Database>;

export const OUTBOX_STATUSES = ['awaiting_approval', 'sending', 'sent', 'failed', 'discarded'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const OUTBOX_DDL = `
CREATE TABLE IF NOT EXISTS email_outbox (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  department_id TEXT NOT NULL DEFAULT 'dept-comms',
  source TEXT NOT NULL DEFAULT 'compose',
  account_id TEXT,
  from_addr TEXT,
  to_addr TEXT NOT NULL,
  cc TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  in_reply_to TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_approval',
  approved_at TEXT,
  sent_at TEXT,
  message_id TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS email_outbox_status ON email_outbox (status, created_at DESC);
`;

export type OutboxItem = {
  id: string;
  createdAt: string;
  updatedAt: string;
  departmentId: string;
  source: string;
  accountId: string | null;
  from: string | null;
  to: string;
  cc: string | null;
  subject: string;
  body: string;
  inReplyTo: string | null;
  status: OutboxStatus;
  approvedAt: string | null;
  sentAt: string | null;
  messageId: string | null;
  error: string | null;
};

type Row = {
  id: string; created_at: string; updated_at: string; department_id: string; source: string; account_id: string | null;
  from_addr: string | null; to_addr: string; cc: string | null; subject: string; body: string; in_reply_to: string | null;
  status: OutboxStatus; approved_at: string | null; sent_at: string | null; message_id: string | null; error: string | null;
};

const toItem = (r: Row): OutboxItem => ({
  id: r.id, createdAt: r.created_at, updatedAt: r.updated_at, departmentId: r.department_id, source: r.source, accountId: r.account_id,
  from: r.from_addr, to: r.to_addr, cc: r.cc, subject: r.subject, body: r.body, inReplyTo: r.in_reply_to, status: r.status,
  approvedAt: r.approved_at, sentAt: r.sent_at, messageId: r.message_id, error: r.error,
});

/** One line, no header-breaking characters. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export type QueueInput = {
  to: string;
  cc?: string | null;
  subject: string;
  body: string;
  accountId?: string | null;
  source?: string;
  departmentId?: string;
  inReplyTo?: string | null;
};

export function outboxStore(db: Sqlite) {
  const now = () => new Date().toISOString();
  const get = (id: string): OutboxItem | null => {
    const r = db.prepare('SELECT * FROM email_outbox WHERE id = ?').get(id) as Row | undefined;
    return r ? toItem(r) : null;
  };
  return {
    get,
    list(status?: OutboxStatus, limit = 200): OutboxItem[] {
      const rows = status
        ? db.prepare('SELECT * FROM email_outbox WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
        : db.prepare('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT ?').all(limit);
      return (rows as Row[]).map(toItem);
    },
    counts(): Record<OutboxStatus, number> {
      const out = Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, 0])) as Record<OutboxStatus, number>;
      for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM email_outbox GROUP BY status').all() as { status: OutboxStatus; n: number }[]) out[r.status] = r.n;
      return out;
    },
    /** Queue an email for approval. Nothing is sent. */
    queue(input: QueueInput): OutboxItem {
      const id = `mail-${randomUUID().slice(0, 12)}`;
      const at = now();
      db.prepare(
        `INSERT INTO email_outbox (id, created_at, updated_at, department_id, source, account_id, to_addr, cc, subject, body, in_reply_to, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_approval')`,
      ).run(
        id, at, at, input.departmentId ?? 'dept-comms', input.source ?? 'compose', input.accountId ?? null,
        oneLine(input.to), input.cc ? oneLine(input.cc) : null, oneLine(input.subject) || '(no subject)', input.body, input.inReplyTo ?? null,
      );
      return get(id)!;
    },
    /** Edit a message still awaiting approval. False when it is no longer editable. */
    edit(id: string, patch: { to?: string; cc?: string | null; subject?: string; body?: string; accountId?: string | null }): boolean {
      const cur = get(id);
      if (!cur || cur.status !== 'awaiting_approval') return false;
      return (
        db.prepare("UPDATE email_outbox SET to_addr = ?, cc = ?, subject = ?, body = ?, account_id = ?, updated_at = ? WHERE id = ? AND status = 'awaiting_approval'").run(
          patch.to !== undefined ? oneLine(patch.to) : cur.to,
          patch.cc !== undefined ? (patch.cc ? oneLine(patch.cc) : null) : cur.cc,
          patch.subject !== undefined ? oneLine(patch.subject) || '(no subject)' : cur.subject,
          patch.body !== undefined ? patch.body : cur.body,
          patch.accountId !== undefined ? patch.accountId : cur.accountId,
          now(),
          id,
        ).changes > 0
      );
    },
    /** Approve: move to 'sending' exactly once (awaiting or a failed retry). False if someone else got there first. */
    claim(id: string): boolean {
      const at = now();
      return db.prepare("UPDATE email_outbox SET status = 'sending', approved_at = ?, updated_at = ?, error = NULL WHERE id = ? AND status IN ('awaiting_approval', 'failed')").run(at, at, id).changes > 0;
    },
    markSent(id: string, info: { from: string; messageId: string | null }): void {
      const at = now();
      db.prepare("UPDATE email_outbox SET status = 'sent', sent_at = ?, updated_at = ?, from_addr = ?, message_id = ? WHERE id = ? AND status = 'sending'").run(at, at, info.from, info.messageId, id);
    },
    markFailed(id: string, error: string, from?: string): void {
      db.prepare("UPDATE email_outbox SET status = 'failed', updated_at = ?, error = ?, from_addr = COALESCE(?, from_addr) WHERE id = ? AND status = 'sending'").run(now(), error.slice(0, 500), from ?? null, id);
    },
    discard(id: string): boolean {
      return db.prepare("UPDATE email_outbox SET status = 'discarded', updated_at = ? WHERE id = ? AND status IN ('awaiting_approval', 'failed')").run(now(), id).changes > 0;
    },
  };
}

export type OutboxStore = ReturnType<typeof outboxStore>;
