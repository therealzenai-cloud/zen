import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { openDb, type GladosDb } from '@/lib/db';
import { seedDatabase } from '@/lib/seed';
import { approveAndSend, parseAddresses, pickInbox } from '@/lib/email-send';
import { parseInboxConfigs } from '@/lib/connectors/email';
import { invalidateModeCache } from '@/lib/paths';

/**
 * Zen outbox (lib/outbox.ts, lib/email-send.ts): email waits for approval,
 * and Approve & send delivers it over real SMTP. The SMTP server here is a
 * local sink on 127.0.0.1, so the real nodemailer transport is exercised end
 * to end without anything leaving this machine.
 */

type Received = { auth: string | null; from: string; to: string[]; data: string };

function smtpSink(password: string) {
  const received: Received[] = [];
  const server = net.createServer((socket) => {
    let buf = '';
    let inData = false;
    let pendingLoginUser: string | null = null;
    let step: 'none' | 'login-user' | 'login-pass' = 'none';
    let cur: Received = { auth: null, from: '', to: [], data: '' };
    const say = (s: string) => socket.write(`${s}\r\n`);
    say('220 sink.test ESMTP');
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          cur.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          received.push(cur);
          cur = { auth: cur.auth, from: '', to: [], data: '' };
          say('250 2.0.0 OK queued');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const decode = (b64: string) => Buffer.from(b64, 'base64').toString('utf8');
        if (step === 'login-user') {
          pendingLoginUser = decode(line);
          step = 'login-pass';
          say('334 UGFzc3dvcmQ6');
          continue;
        }
        if (step === 'login-pass') {
          step = 'none';
          if (decode(line) === password) {
            cur.auth = pendingLoginUser;
            say('235 2.7.0 Accepted');
          } else say('535 5.7.8 Username and Password not accepted. BadCredentials');
          continue;
        }
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) {
          socket.write('250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        } else if (cmd.startsWith('AUTH PLAIN')) {
          const parts = decode(line.split(' ')[2] ?? '').split('\u0000');
          if (parts[2] === password) {
            cur.auth = parts[1];
            say('235 2.7.0 Accepted');
          } else say('535 5.7.8 Username and Password not accepted. BadCredentials');
        } else if (cmd.startsWith('AUTH LOGIN')) {
          step = 'login-user';
          say('334 VXNlcm5hbWU6');
        } else if (cmd.startsWith('MAIL FROM:')) {
          cur.from = line.slice(10).replace(/[<>]/g, '').split(' ')[0];
          say('250 OK');
        } else if (cmd.startsWith('RCPT TO:')) {
          cur.to.push(line.slice(8).replace(/[<>]/g, '').trim());
          say('250 OK');
        } else if (cmd === 'DATA') {
          inData = true;
          say('354 End data with <CR><LF>.<CR><LF>');
        } else if (cmd === 'QUIT') {
          say('221 Bye');
          socket.end();
        } else if (cmd === 'RSET' || cmd === 'NOOP') {
          say('250 OK');
        } else say('502 Not implemented');
      }
    });
    socket.on('error', () => {});
  });
  return { server, received };
}

let sink: ReturnType<typeof smtpSink>;
let port = 0;
const PASS = 'test-app-password';
const env = (pass = PASS): Record<string, string> => ({
  INBOX_1_HOST: 'imap.gmail.com',
  INBOX_1_USER: 'owner@zen.test',
  INBOX_1_PASS: pass,
  INBOX_1_NAME: 'Zen Owner',
  INBOX_1_SMTP_HOST: '127.0.0.1',
  INBOX_1_SMTP_PORT: String(port),
});

beforeAll(async () => {
  sink = smtpSink(PASS);
  await new Promise<void>((resolve) => sink.server.listen(0, '127.0.0.1', () => resolve()));
  port = (sink.server.address() as net.AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => sink.server.close(() => resolve())));

let dir: string;
let db: GladosDb;
beforeEach(() => {
  sink.received.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-outbox-'));
  db = openDb(path.join(dir, 'os.db'));
  seedDatabase(db);
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.DEMO_MODE;
  invalidateModeCache();
});

describe('outbox: nothing leaves without approval', () => {
  test('queueing sends nothing and files the email under Comms in the records', () => {
    const item = db.outbox.queue({ to: 'client@example.com', subject: 'Proposal', body: 'Attached.' });
    expect(item.status).toBe('awaiting_approval');
    expect(sink.received).toHaveLength(0);
    const rec = db.activity.list({ source: 'email_outbox' });
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ action: 'created', departmentId: 'dept-comms', recordId: item.id });
  });

  test('Approve & send delivers over SMTP with the Gmail login, from the connected address', async () => {
    const item = db.outbox.queue({ to: 'client@example.com, partner@example.com', cc: 'cc@example.com', subject: 'Hello from Zen', body: 'First real email.\nSecond line.' });
    const r = await approveAndSend(db, item.id, { env: env() });
    expect(r).toMatchObject({ ok: true, from: 'owner@zen.test' });
    expect(sink.received).toHaveLength(1);
    const mail = sink.received[0];
    expect(mail.auth).toBe('owner@zen.test');
    expect(mail.from).toBe('owner@zen.test');
    expect(mail.to.sort()).toEqual(['cc@example.com', 'client@example.com', 'partner@example.com']);
    expect(mail.data).toMatch(/^Subject: Hello from Zen/m);
    expect(mail.data).toMatch(/^From: "?Zen Owner"? <owner@zen\.test>/m);
    expect(mail.data).toContain('First real email.');
    const sent = db.outbox.get(item.id)!;
    expect(sent.status).toBe('sent');
    expect(sent.sentAt).toBeTruthy();
    expect(sent.messageId).toMatch(/@/);
    // created, then two status changes (sending, sent), all under Comms
    const actions = db.activity.list({ source: 'email_outbox' }).map((x) => x.action);
    expect(actions.filter((a) => a === 'updated').length).toBeGreaterThanOrEqual(2);
  });

  test('a refused login fails with the app-password hint, and a retry with the right password sends', async () => {
    const item = db.outbox.queue({ to: 'client@example.com', subject: 'Retry', body: 'x' });
    const bad = await approveAndSend(db, item.id, { env: env('wrong-password') });
    expect(bad.ok).toBe(false);
    expect(db.outbox.get(item.id)).toMatchObject({ status: 'failed' });
    expect(db.outbox.get(item.id)!.error).toMatch(/app password/);
    expect(sink.received).toHaveLength(0);
    const good = await approveAndSend(db, item.id, { env: env() });
    expect(good.ok).toBe(true);
    expect(sink.received).toHaveLength(1);
  });

  test('an email is sent once: a second approve is refused', async () => {
    const item = db.outbox.queue({ to: 'client@example.com', subject: 'Once', body: 'x' });
    const [a, b] = await Promise.all([approveAndSend(db, item.id, { env: env() }), approveAndSend(db, item.id, { env: env() })]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(sink.received).toHaveLength(1);
    expect((await approveAndSend(db, item.id, { env: env() })).ok).toBe(false);
  });

  test('demo mode and a missing Gmail account refuse to send', async () => {
    const item = db.outbox.queue({ to: 'client@example.com', subject: 'Demo', body: 'x' });
    process.env.DEMO_MODE = '1';
    invalidateModeCache();
    const demo = await approveAndSend(db, item.id, { env: env() });
    expect(demo).toMatchObject({ ok: false, status: 409 });
    expect((demo as { error: string }).error).toMatch(/Demo mode/);
    delete process.env.DEMO_MODE;
    invalidateModeCache();
    const none = await approveAndSend(db, item.id, { env: {} });
    expect(none).toMatchObject({ ok: false, status: 409 });
    expect(db.outbox.get(item.id)!.status).toBe('awaiting_approval');
    expect(sink.received).toHaveLength(0);
  });

  test('edit only while waiting; discard keeps the email on record', async () => {
    const item = db.outbox.queue({ to: 'client@example.com', subject: 'Draft', body: 'v1' });
    expect(db.outbox.edit(item.id, { body: 'v2', subject: 'Draft\r\nBcc: evil@example.com' })).toBe(true);
    expect(db.outbox.get(item.id)).toMatchObject({ body: 'v2', subject: 'Draft Bcc: evil@example.com' });
    expect(db.outbox.discard(item.id)).toBe(true);
    expect(db.outbox.edit(item.id, { body: 'v3' })).toBe(false);
    expect((await approveAndSend(db, item.id, { env: env() })).ok).toBe(false);
    expect(db.outbox.get(item.id)!.status).toBe('discarded');
  });

  test('address and account helpers', () => {
    expect(parseAddresses('a@x.com, b@y.org')).toEqual(['a@x.com', 'b@y.org']);
    expect(parseAddresses('not-an-address')).toBeNull();
    expect(parseAddresses('')).toEqual([]);
    const inboxes = parseInboxConfigs({ ...env(), INBOX_2_HOST: 'imap.gmail.com', INBOX_2_USER: 'sales@zen.test', INBOX_2_PASS: 'p' });
    expect(pickInbox(inboxes, 'sales@zen.test')?.user).toBe('sales@zen.test');
    expect(pickInbox(inboxes, 'inbox-2')?.user).toBe('sales@zen.test');
    expect(pickInbox(inboxes, null)?.user).toBe('owner@zen.test');
    expect(inboxes[0].smtpHost).toBe('127.0.0.1');
    expect(parseInboxConfigs({ INBOX_1_HOST: 'imap.gmail.com', INBOX_1_USER: 'u', INBOX_1_PASS: 'p' })[0]).toMatchObject({ smtpHost: 'smtp.gmail.com', smtpPort: 465 });
  });
});

describe('routes', () => {
  test('an inbox email reply is queued, never sent', async () => {
    const { POST } = await import('@/app/api/comms/reply/route');
    const res = await POST(new Request('http://localhost/api/comms/reply', { method: 'POST', body: JSON.stringify({ source: 'email', to: 'client@example.com', subject: 'Re: hi', text: 'Thanks!' }) }));
    const body = (await res.json()) as { ok: boolean; queued: boolean; id: string };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, queued: true });
    const { getDb } = await import('@/lib/data');
    expect(getDb().outbox.get(body.id)).toMatchObject({ status: 'awaiting_approval', source: 'inbox-reply', to: 'client@example.com' });
    expect(sink.received).toHaveLength(0);
  });

  test('compose queues; approve without confirm is refused', async () => {
    const { POST } = await import('@/app/api/outbox/route');
    const res = await POST(new Request('http://localhost/api/outbox', { method: 'POST', body: JSON.stringify({ to: 'client@example.com', subject: 'New', text: 'Body' }) }));
    expect(res.status).toBe(201);
    const { item } = (await res.json()) as { item: { id: string } };
    const approve = await import('@/app/api/outbox/[id]/approve/route');
    const r = await approve.POST(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({}) }), { params: { id: item.id } });
    expect(r.status).toBe(409);
    const bad = await POST(new Request('http://localhost/api/outbox', { method: 'POST', body: JSON.stringify({ to: 'nope', subject: 'x', text: 'y' }) }));
    expect(bad.status).toBe(400);
  });
});
