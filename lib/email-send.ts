import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { GladosDb } from '@/lib/db';
import { parseInboxConfigs, type InboxConfig } from '@/lib/connectors/email';
import { runtimeEnv } from '@/lib/creds';
import { filmingMode } from '@/lib/paths';
import { googleAccount, googleClient } from '@/lib/google-auth';

/**
 * Sending an approved outbox email (lib/outbox.ts) through the connected Gmail
 * account: SMTP to smtp.gmail.com:465 with the same address and app password
 * that read the inbox (INBOX_n_USER / INBOX_n_PASS). Gmail files the sent
 * message in Sent itself. Only ever called from the Approve & send action.
 */

/** The slice of a nodemailer transport this module uses (tests pass their own). */
export type MailTransport = {
  sendMail(message: { from: string; to: string; cc?: string; subject: string; text: string; inReplyTo?: string; references?: string }): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[] }>;
  close?: () => void;
};
export type TransportFactory = (inbox: InboxConfig) => MailTransport;

export const smtpTransport: TransportFactory = (inbox) =>
  nodemailer.createTransport({
    host: inbox.smtpHost,
    port: inbox.smtpPort,
    secure: inbox.smtpPort === 465,
    // Signed in with Google: nodemailer fetches and renews the OAuth token itself.
    auth: inbox.oauth
      ? { type: 'OAuth2', user: inbox.user, clientId: googleClient().id, clientSecret: googleClient().secret, refreshToken: googleAccount().refreshToken }
      : { user: inbox.user, pass: inbox.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  }) as unknown as MailTransport;

/** The sending accounts, without secrets (for pickers and the outbox page). */
export function sendingAccounts(env: Record<string, string | undefined> = runtimeEnv()): { id: string; address: string; name: string }[] {
  return parseInboxConfigs(env).map((i) => ({ id: i.id, address: i.user, name: i.name }));
}

/** The account an email goes out from: the one it names (by id or address), else the first connected one. */
export function pickInbox(inboxes: InboxConfig[], account: string | null | undefined): InboxConfig | null {
  if (inboxes.length === 0) return null;
  if (account) {
    const hit = inboxes.find((i) => i.id === account || i.user.toLowerCase() === account.toLowerCase());
    if (hit) return hit;
  }
  return inboxes[0];
}

const Address = z.string().trim().email();

/** Comma-separated addresses, each valid; null when any is not. */
export function parseAddresses(list: string | null | undefined): string[] | null {
  if (!list || !list.trim()) return [];
  const parts = list.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.every((p) => Address.safeParse(p).success) ? parts : null;
}

export type SendResult =
  | { ok: true; id: string; from: string; messageId: string | null }
  | { ok: false; id: string; status: number; error: string };

/**
 * Approve and send one outbox email. Refuses in demo mode, without a connected
 * Gmail account, or when the email is not awaiting approval (or a failed retry).
 */
export async function approveAndSend(
  db: GladosDb,
  id: string,
  opts: { env?: Record<string, string | undefined>; transport?: TransportFactory } = {},
): Promise<SendResult> {
  if (filmingMode()) return { ok: false, id, status: 409, error: 'Demo mode is on, so nothing is sent. Turn demo mode off in Settings to send real email.' };
  const item = db.outbox.get(id);
  if (!item) return { ok: false, id, status: 404, error: 'No such email.' };
  if (item.status !== 'awaiting_approval' && item.status !== 'failed') return { ok: false, id, status: 409, error: `This email is ${item.status.replace('_', ' ')}, not awaiting approval.` };
  const to = parseAddresses(item.to);
  const cc = parseAddresses(item.cc);
  if (!to || to.length === 0 || cc === null) return { ok: false, id, status: 400, error: 'Check the recipient addresses.' };
  const inbox = pickInbox(parseInboxConfigs(opts.env ?? runtimeEnv()), item.accountId);
  if (!inbox) return { ok: false, id, status: 409, error: 'No email account is connected. Connect Gmail on the Connections page first.' };
  if (!db.outbox.claim(id)) return { ok: false, id, status: 409, error: 'This email was already approved.' };

  const from = inbox.name && inbox.name !== inbox.user ? `"${inbox.name.replace(/"/g, '')}" <${inbox.user}>` : inbox.user;
  const transport = (opts.transport ?? smtpTransport)(inbox);
  try {
    const info = await transport.sendMail({
      from,
      to: to.join(', '),
      ...(cc.length ? { cc: cc.join(', ') } : {}),
      subject: item.subject,
      text: item.body,
      ...(item.inReplyTo ? { inReplyTo: item.inReplyTo, references: item.inReplyTo } : {}),
    });
    db.outbox.markSent(id, { from: inbox.user, messageId: info.messageId ?? null });
    return { ok: true, id, from: inbox.user, messageId: info.messageId ?? null };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    // Gmail's usual refusal for a normal password or a revoked app password.
    const error = /535|Username and Password not accepted|BadCredentials/i.test(raw)
      ? 'Gmail refused the login. Use a Gmail app password (Google Account → Security → 2-Step Verification → App passwords), not your normal password.'
      : raw;
    db.outbox.markFailed(id, error, inbox.user);
    return { ok: false, id, status: 502, error };
  } finally {
    transport.close?.();
  }
}
