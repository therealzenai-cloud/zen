import { readEnvLocal, removeEnvLocal, resolveCred, upsertEnvLocal } from '@/lib/creds';

/**
 * Sign in with Google (Zen). One Google login covers Gmail (read over IMAP,
 * send over SMTP, both with OAuth), Calendar, Sheets and Drive — no app
 * password. The operator registers Zen once as their own Google Cloud app
 * (a "Web application" OAuth client) and pastes its Client ID and secret on
 * Connections; after that, connecting is Sign in with Google → Allow.
 *
 * Everything stays on this Mac, in .env.local (never committed):
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   the operator's OAuth client
 *   GOOGLE_REFRESH_TOKEN, GOOGLE_ACCOUNT_EMAIL   written by the sign-in
 * Short-lived access tokens are kept in memory only.
 */

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://mail.google.com/', // IMAP + SMTP over OAuth need the full Gmail scope
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly',
];

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

const cred = (name: string) => resolveCred(name, []);

/** A Client ID copied without its .apps.googleusercontent.com ending (an easy slip in Cloud Console) is completed. */
export function normalizeClientId(raw: string | undefined): string | undefined {
  const id = raw?.trim();
  if (!id) return undefined;
  return /^\d+-[a-z0-9]+$/i.test(id) ? `${id}.apps.googleusercontent.com` : id;
}

export const googleClient = () => ({ id: normalizeClientId(cred('GOOGLE_CLIENT_ID')), secret: cred('GOOGLE_CLIENT_SECRET')?.trim() });
export const googleAccount = () => ({ email: cred('GOOGLE_ACCOUNT_EMAIL'), refreshToken: cred('GOOGLE_REFRESH_TOKEN') });

/** Must match the redirect URI registered on the OAuth client exactly. */
export const googleRedirectUri = () => cred('GOOGLE_REDIRECT_URI') ?? `http://localhost:${process.env.PORT || '4100'}/api/google/callback`;

export type GoogleState = 'needs_client' | 'signed_out' | 'signed_in';
export function googleState(): GoogleState {
  const c = googleClient();
  if (!c.id || !c.secret) return 'needs_client';
  const a = googleAccount();
  return a.email && a.refreshToken ? 'signed_in' : 'signed_out';
}

export function googleAuthUrl(state: string): string {
  const { id } = googleClient();
  if (!id) throw new Error('Add your Google Client ID first.');
  const q = new URLSearchParams({
    client_id: id,
    redirect_uri: googleRedirectUri(),
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline', // a refresh token, so Zen stays signed in
    prompt: 'consent', // always return a refresh token, even on a second sign-in
    include_granted_scopes: 'true',
    state,
  });
  return `${AUTH_URL}?${q.toString()}`;
}

type TokenResponse = { access_token?: string; expires_in?: number; refresh_token?: string; error?: string; error_description?: string };

async function tokenRequest(params: Record<string, string>, fetchImpl: typeof fetch): Promise<TokenResponse> {
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(15_000) });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || body.error) throw new Error(body.error_description || body.error || `Google answered ${res.status}`);
  return body;
}

/** In-memory access token, shared across bundles like the swr cache. */
const g = globalThis as typeof globalThis & { __zenGoogleToken?: { token: string; exp: number; for: string } };

/** Finish the sign-in: trade the code for tokens, learn the account's address, and save both. */
export async function completeGoogleSignIn(code: string, fetchImpl: typeof fetch = fetch): Promise<{ email: string }> {
  const { id, secret } = googleClient();
  if (!id || !secret) throw new Error('Add your Google Client ID and secret first.');
  const t = await tokenRequest({ code, client_id: id, client_secret: secret, redirect_uri: googleRedirectUri(), grant_type: 'authorization_code' }, fetchImpl);
  if (!t.refresh_token) throw new Error('Google did not return a refresh token. Remove Zen at myaccount.google.com/permissions and sign in again.');
  const info = (await fetchImpl(USERINFO_URL, { headers: { authorization: `Bearer ${t.access_token}` } }).then((r) => r.json())) as { email?: string };
  if (!info.email) throw new Error('Google did not share the account address.');
  upsertEnvLocal({ GOOGLE_REFRESH_TOKEN: t.refresh_token, GOOGLE_ACCOUNT_EMAIL: info.email });
  g.__zenGoogleToken = { token: t.access_token!, exp: Date.now() + (t.expires_in ?? 3600) * 1000, for: t.refresh_token };
  return { email: info.email };
}

/** A fresh access token for the signed-in account (refreshed a minute before it expires). */
export async function googleAccessToken(fetchImpl: typeof fetch = fetch): Promise<string> {
  const { id, secret } = googleClient();
  const { refreshToken } = googleAccount();
  if (!id || !secret || !refreshToken) throw new Error('Not signed in with Google.');
  const cached = g.__zenGoogleToken;
  if (cached && cached.for === refreshToken && cached.exp - 60_000 > Date.now()) return cached.token;
  const t = await tokenRequest({ client_id: id, client_secret: secret, refresh_token: refreshToken, grant_type: 'refresh_token' }, fetchImpl);
  g.__zenGoogleToken = { token: t.access_token!, exp: Date.now() + (t.expires_in ?? 3600) * 1000, for: refreshToken };
  return t.access_token!;
}

/** Sign out: tell Google to forget Zen's access, then drop the saved login (the OAuth client stays). */
export async function googleSignOut(fetchImpl: typeof fetch = fetch): Promise<void> {
  const { refreshToken } = googleAccount();
  if (refreshToken) await fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(refreshToken)}`, { method: 'POST' }).catch(() => null);
  removeEnvLocal(['GOOGLE_REFRESH_TOKEN', 'GOOGLE_ACCOUNT_EMAIL']);
  g.__zenGoogleToken = undefined;
}

/** True when a saved password inbox is the same Gmail the Google sign-in covers (the sign-in wins). */
export function coveredByGoogle(user: string | undefined): boolean {
  const email = googleState() === 'signed_in' ? googleAccount().email : undefined;
  return Boolean(email && user && email.toLowerCase() === user.toLowerCase());
}

/** For tests and the status card: what is saved, without secrets. */
export function googleSummary() {
  const local = readEnvLocal();
  return { state: googleState(), email: googleAccount().email ?? null, clientIdSaved: Boolean(local.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID) };
}
