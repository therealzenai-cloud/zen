import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { completeGoogleSignIn, googleAccessToken, googleAuthUrl, googleSignOut, googleState, GOOGLE_SCOPES } from '@/lib/google-auth';
import { parseInboxConfigs } from '@/lib/connectors/email';
import { caldavAccounts, fetchGoogleCalendar } from '@/lib/connectors/gcal';
import { smtpTransport } from '@/lib/email-send';

/**
 * Sign in with Google (lib/google-auth.ts): one login for Gmail, Calendar,
 * Sheets and Drive. Google's endpoints are faked; the settings file is a temp
 * file, never the operator's .env.local.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-google-'));
const envFile = path.join(dir, '.env.local');
const saved = process.env.GLADOS_ENV_LOCAL;
process.env.GLADOS_ENV_LOCAL = envFile;
afterAll(() => {
  process.env.GLADOS_ENV_LOCAL = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});

const calls: { url: string; body?: string; auth?: string }[] = [];
let tokenCount = 0;
const fakeFetch = (async (url: string, init: RequestInit = {}) => {
  const u = String(url);
  calls.push({ url: u, body: init.body ? String(init.body) : undefined, auth: (init.headers as Record<string, string> | undefined)?.authorization ?? (init.headers as Record<string, string> | undefined)?.Authorization });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://oauth2.googleapis.com/token')) {
    tokenCount++;
    const p = new URLSearchParams(String(init.body));
    if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'good-code' ? json(200, { access_token: 'access-1', expires_in: 3600, refresh_token: 'refresh-1' }) : json(400, { error: 'invalid_grant', error_description: 'Bad Request' });
    return json(200, { access_token: `access-${tokenCount}`, expires_in: 3600 });
  }
  if (u.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) return json(200, { email: 'owner@zen.test' });
  if (u.startsWith('https://oauth2.googleapis.com/revoke')) return json(200, {});
  return json(404, {});
}) as unknown as typeof fetch;

beforeEach(() => {
  fs.writeFileSync(envFile, 'GOOGLE_CLIENT_ID=client-1.apps.googleusercontent.com\nGOOGLE_CLIENT_SECRET=secret-1\n');
  calls.length = 0;
  (globalThis as { __zenGoogleToken?: unknown }).__zenGoogleToken = undefined;
});

describe('Sign in with Google', () => {
  test('states: needs a client, then signed out, then signed in', async () => {
    fs.writeFileSync(envFile, '');
    expect(googleState()).toBe('needs_client');
    fs.writeFileSync(envFile, 'GOOGLE_CLIENT_ID=c\nGOOGLE_CLIENT_SECRET=s\n');
    expect(googleState()).toBe('signed_out');
  });

  test('the sign-in link asks for offline access to Gmail, Calendar, Sheets and Drive', () => {
    const url = new URL(googleAuthUrl('state-1'));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4100/api/google/callback');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual(GOOGLE_SCOPES);
  });

  test('completing the sign-in saves the login locally; tokens are cached, then renewed', async () => {
    expect(await completeGoogleSignIn('good-code', fakeFetch)).toEqual({ email: 'owner@zen.test' });
    const file = fs.readFileSync(envFile, 'utf8');
    expect(file).toContain('GOOGLE_REFRESH_TOKEN=refresh-1');
    expect(file).toContain('GOOGLE_ACCOUNT_EMAIL=owner@zen.test');
    expect(googleState()).toBe('signed_in');
    expect(await googleAccessToken(fakeFetch)).toBe('access-1'); // cached from the sign-in
    (globalThis as { __zenGoogleToken?: unknown }).__zenGoogleToken = undefined;
    const renewed = await googleAccessToken(fakeFetch);
    expect(renewed).toMatch(/^access-/);
    expect(calls.at(-1)!.body).toContain('grant_type=refresh_token');
  });

  test('a bad code fails plainly and saves nothing', async () => {
    await expect(completeGoogleSignIn('bad-code', fakeFetch)).rejects.toThrow('Bad Request');
    expect(googleState()).toBe('signed_out');
  });

  test('signing out revokes the login and forgets it, keeping the client', async () => {
    await completeGoogleSignIn('good-code', fakeFetch);
    await googleSignOut(fakeFetch);
    expect(calls.some((c) => c.url.startsWith('https://oauth2.googleapis.com/revoke'))).toBe(true);
    expect(googleState()).toBe('signed_out');
    expect(fs.readFileSync(envFile, 'utf8')).toContain('GOOGLE_CLIENT_ID=');
  });
});

describe('what the Google login unlocks', () => {
  test('Gmail: the Google account comes first and replaces a password slot for the same address', async () => {
    await completeGoogleSignIn('good-code', fakeFetch);
    const inboxes = parseInboxConfigs({
      INBOX_1_HOST: 'imap.gmail.com', INBOX_1_USER: 'owner@zen.test', INBOX_1_PASS: 'old-password',
      INBOX_2_HOST: 'imap.gmail.com', INBOX_2_USER: 'sales@zen.test', INBOX_2_PASS: 'app-pass',
    });
    expect(inboxes.map((i) => [i.id, i.user, Boolean(i.oauth)])).toEqual([['google', 'owner@zen.test', true], ['inbox-2', 'sales@zen.test', false]]);
    const t = smtpTransport(inboxes[0]) as unknown as { options: { auth: Record<string, unknown> }; close: () => void };
    expect(t.options.auth).toMatchObject({ type: 'OAuth2', user: 'owner@zen.test', clientId: 'client-1.apps.googleusercontent.com', refreshToken: 'refresh-1' });
    t.close();
  });

  test('Calendar: the Google account reads events through the Calendar API', async () => {
    await completeGoogleSignIn('good-code', fakeFetch);
    const [acct] = caldavAccounts({});
    expect(acct).toMatchObject({ user: 'owner@zen.test', oauth: true });
    const calFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization });
      return new Response(JSON.stringify({ items: [
        { id: 'e1', summary: 'Client call', start: { dateTime: '2026-11-21T15:00:00Z' }, end: { dateTime: '2026-11-21T15:30:00Z' }, hangoutLink: 'https://meet.google.com/abc-defg-hij' },
        { id: 'e2', summary: 'Launch day', start: { date: '2026-11-22' }, end: { date: '2026-11-23' } },
        { id: 'e3', status: 'cancelled', start: { date: '2026-11-22' } },
      ] }), { status: 200 });
    }) as never;
    const events = await fetchGoogleCalendar(acct, '2026-11-20T00:00:00Z', '2026-12-04T00:00:00Z', calFetch);
    expect(calls.at(-1)!.url).toContain('/calendar/v3/calendars/primary/events?');
    expect(calls.at(-1)!.auth).toBe('Bearer access-1');
    expect(events.map((e) => [e.title, e.allDay, e.joinUrl])).toEqual([['Client call', false, 'https://meet.google.com/abc-defg-hij'], ['Launch day', true, null]]);
  });
});

describe('routes', () => {
  test('a callback without the matching state is refused', async () => {
    const { GET } = await import('@/app/api/google/callback/route');
    const res = await GET(new Request('http://localhost:4100/api/google/callback?code=good-code&state=forged', { headers: { cookie: 'zen_google_state=real' } }));
    expect(res.status).toBe(307);
    expect(decodeURIComponent(res.headers.get('location')!)).toContain('The sign-in link expired');
    expect(googleState()).toBe('signed_out');
  });

  test('start sends the operator to Google with a one-time state cookie', async () => {
    const { GET } = await import('@/app/api/google/start/route');
    const res = await GET(new Request('http://localhost:4100/api/google/start'));
    expect(res.headers.get('location')).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    const state = new URL(res.headers.get('location')!).searchParams.get('state');
    expect(res.headers.get('set-cookie')).toContain(`zen_google_state=${state}`);
    const other = await GET(new Request('http://127.0.0.1:4100/api/google/start'));
    expect(other.headers.get('location')).toBe('http://localhost:4100/api/google/start');
  });
});

describe('Client ID', () => {
  test('an ID copied without its ending is completed; a full one is left alone', async () => {
    const { normalizeClientId } = await import('@/lib/google-auth');
    expect(normalizeClientId('123456789012-abcdefghijklmnop0123456789abcdef')).toBe('123456789012-abcdefghijklmnop0123456789abcdef.apps.googleusercontent.com');
    expect(normalizeClientId(' 1-x.apps.googleusercontent.com ')).toBe('1-x.apps.googleusercontent.com');
    expect(normalizeClientId('')).toBeUndefined();
  });
});
