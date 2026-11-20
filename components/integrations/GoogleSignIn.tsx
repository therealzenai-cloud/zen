'use client';

/**
 * Sign in with Google (Zen), at the top of Connections. Three states:
 *   needs_client  paste the Client ID and secret of your own Google Cloud OAuth client (once)
 *   signed_out    one button: Sign in with Google
 *   signed_in     the account, what it unlocks, and Disconnect
 * Secrets go to .env.local through /api/keys and are never shown again.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { GoogleState } from '@/lib/google-auth';

const field =
  'w-full rounded-[6px] border border-os-border bg-os-surface2 px-3 py-2 font-mono text-[12.5px] text-os-text placeholder:text-os-dim focus:border-os-border-strong focus:outline-none';
const btn = 'inline-flex items-center gap-2 rounded-[6px] border px-3 py-1.5 text-[12.5px] transition-colors disabled:opacity-50';

function GoogleG() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function GoogleSignIn({ state, email, message }: { state: GoogleState; email: string | null; message: string | null }) {
  const router = useRouter();
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saveClient = async () => {
    setBusy(true);
    setError(null);
    for (const [envVar, value] of [['GOOGLE_CLIENT_ID', clientId.trim()], ['GOOGLE_CLIENT_SECRET', secret.trim()]] as const) {
      const res = await fetch('/api/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ envVar, value }) }).catch(() => null);
      if (!res?.ok) {
        setBusy(false);
        return setError('Could not save. Check both values and try again.');
      }
    }
    setBusy(false);
    router.refresh();
  };

  const disconnect = async () => {
    setBusy(true);
    await fetch('/api/google/disconnect', { method: 'POST' }).catch(() => null);
    setBusy(false);
    router.refresh();
  };

  const ok = message?.startsWith('connected:');
  return (
    <section id="google" className="mb-8 rounded-[10px] border border-os-border bg-os-surface px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[14px] font-medium">
            <GoogleG /> Google account
          </div>
          <p className="mt-1 text-[12.5px] text-os-muted">One sign-in for Gmail (read and send), Calendar, Sheets and Drive. No app password.</p>
        </div>
        {state === 'signed_in' && (
          <span className="inline-flex items-center gap-2 rounded-[6px] border border-[color-mix(in_oklab,var(--ok)_35%,transparent)] px-2 py-[3px] text-[11.5px] text-os-ok">
            Connected as {email}
          </span>
        )}
      </div>

      {message && <p className={`mt-3 text-[12.5px] ${ok ? 'text-os-ok' : 'text-os-err'}`}>{ok ? `Signed in as ${message.slice(10)}.` : message}</p>}
      {error && <p className="mt-3 text-[12.5px] text-os-err">{error}</p>}

      {state === 'needs_client' && (
        <div className="mt-4 grid gap-2 sm:max-w-xl">
          <p className="text-[12.5px] text-os-muted">
            First, paste the Client ID and Client secret of your Google Cloud OAuth client (type Web application, redirect URI{' '}
            <code className="font-mono text-os-text">http://localhost:4100/api/google/callback</code>). You only do this once.
          </p>
          <input className={field} placeholder="Client ID (ends in .apps.googleusercontent.com)" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
          <input className={field} type="password" placeholder="Client secret" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
          <div>
            <button type="button" className={`${btn} border-os-border-strong text-os-text hover:bg-os-surface2`} disabled={busy || !clientId.trim() || !secret.trim()} onClick={saveClient}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}

      {state === 'signed_out' && (
        <div className="mt-4">
          <a href="/api/google/start" className={`${btn} border-os-border-strong bg-os-surface2 text-os-text hover:bg-os-surface3`}>
            <GoogleG /> Sign in with Google
          </a>
          <p className="mt-2 text-[11.5px] text-os-dim">Google may say the app is unverified: it is your own app, so choose Advanced → Go to Zen.</p>
        </div>
      )}

      {state === 'signed_in' && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="text-[12.5px] text-os-muted">Gmail, Calendar, Sheets and Drive use this account.</span>
          <button type="button" className={`${btn} border-os-border text-os-dim hover:text-os-text`} disabled={busy} onClick={disconnect}>
            Disconnect
          </button>
        </div>
      )}
    </section>
  );
}
