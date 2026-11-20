'use client';

/**
 * The Zen outbox (route /outbox): write an email, edit what is waiting, and
 * Approve & send. Nothing is sent without the two-step approval below; the
 * server refuses in demo mode and without a connected Gmail account.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { OutboxItem } from '@/lib/outbox';

type Account = { id: string; address: string; name: string };

const field =
  'w-full rounded-[6px] border border-os-border bg-os-surface2 px-3 py-2 text-[13px] text-os-text placeholder:text-os-dim focus:border-os-border-strong focus:outline-none';
const btn = 'rounded-[6px] border px-3 py-1.5 text-[12.5px] transition-colors disabled:opacity-50';
const quiet = `${btn} border-os-border-strong text-os-muted hover:text-os-text`;
const primary = `${btn} border-[var(--accent-line)] bg-[var(--accent-soft)] text-os-accent hover:brightness-110`;

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
  if (!res) return { ok: false, error: 'Zen could not be reached.' };
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: unknown };
  return { ok: res.ok && json.ok !== false, error: typeof json.error === 'string' ? json.error : res.ok ? undefined : `Failed (${res.status})` };
}

export function OutboxCompose({ accounts, open: startOpen = false }: { accounts: Account[]; open?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(startOpen);
  const [account, setAccount] = useState(accounts[0]?.id ?? '');
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!open) {
    return (
      <button type="button" className={primary} onClick={() => setOpen(true)}>
        Write an email
      </button>
    );
  }

  const save = async () => {
    setBusy(true);
    setMsg(null);
    const r = await call('/api/outbox', 'POST', { account: account || undefined, to, cc: cc || undefined, subject, text });
    setBusy(false);
    if (!r.ok) return setMsg(r.error ?? 'Could not save.');
    setTo('');
    setCc('');
    setSubject('');
    setText('');
    setOpen(false);
    router.refresh();
  };

  return (
    <div className="w-full rounded-[10px] border border-os-border bg-os-surface p-4" data-outbox-compose="">
      <div className="mb-3 text-[13px] font-medium">New email</div>
      <div className="grid gap-2">
        {accounts.length > 0 && (
          <label className="grid gap-1 text-[12px] text-os-dim">
            From
            <select className={field} value={account} onChange={(e) => setAccount(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name !== a.address ? `${a.name} <${a.address}>` : a.address}
                </option>
              ))}
            </select>
          </label>
        )}
        <input className={field} placeholder="To (separate several with commas)" value={to} onChange={(e) => setTo(e.target.value)} />
        <input className={field} placeholder="Cc (optional)" value={cc} onChange={(e) => setCc(e.target.value)} />
        <input className={field} placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
        <textarea className={`${field} min-h-[160px] resize-y`} placeholder="Message" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {msg && <p className="mt-2 text-[12.5px] text-os-err">{msg}</p>}
      <div className="mt-3 flex items-center justify-end gap-2">
        <button type="button" className={quiet} onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
        <button type="button" className={primary} onClick={save} disabled={busy || !to.trim() || !text.trim()}>
          {busy ? 'Saving…' : 'Queue for approval'}
        </button>
      </div>
      <p className="mt-2 text-right text-[11.5px] text-os-dim">Nothing is sent until you approve it below.</p>
    </div>
  );
}

export function OutboxCard({ item, accounts, canSend, blockedReason }: { item: OutboxItem; accounts: Account[]; canSend: boolean; blockedReason: string | null }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [to, setTo] = useState(item.to);
  const [cc, setCc] = useState(item.cc ?? '');
  const [subject, setSubject] = useState(item.subject);
  const [text, setText] = useState(item.body);

  const waiting = item.status === 'awaiting_approval';
  const retryable = item.status === 'failed';
  const fromLabel = item.from ?? accounts.find((a) => a.id === item.accountId)?.address ?? accounts[0]?.address ?? 'no account connected';

  const act = async (url: string, method: string, body?: unknown) => {
    setBusy(true);
    setMsg(null);
    const r = await call(url, method, body);
    setBusy(false);
    setConfirming(false);
    if (!r.ok) setMsg(r.error ?? 'Something went wrong.');
    else setEditing(false);
    router.refresh();
  };

  return (
    <li className="rounded-[10px] border border-os-border bg-os-surface px-4 py-3.5" data-outbox-item={item.status}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <div className="truncate text-[14px] font-medium">{item.subject}</div>
          <div className="mt-0.5 truncate text-[12.5px] text-os-muted">
            To {item.to}
            {item.cc ? ` · Cc ${item.cc}` : ''} · from {fromLabel}
          </div>
        </div>
        <div className="shrink-0 font-mono text-[11.5px] text-os-dim">
          {item.status === 'sent' && item.sentAt ? `Sent ${new Date(item.sentAt).toLocaleString()}` : `Written ${new Date(item.createdAt).toLocaleString()}`}
          {item.source === 'inbox-reply' ? ' · reply' : ''}
        </div>
      </div>

      {editing ? (
        <div className="mt-3 grid gap-2">
          <input className={field} value={to} onChange={(e) => setTo(e.target.value)} placeholder="To" />
          <input className={field} value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Cc (optional)" />
          <input className={field} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" />
          <textarea className={`${field} min-h-[160px] resize-y`} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      ) : (
        <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-os-muted">{item.body}</pre>
      )}

      {item.status === 'failed' && item.error && <p className="mt-2 text-[12.5px] text-os-err">Not sent: {item.error}</p>}
      {msg && <p className="mt-2 text-[12.5px] text-os-err">{msg}</p>}

      {(waiting || retryable) && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {editing ? (
            <>
              <button type="button" className={quiet} disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button type="button" className={primary} disabled={busy} onClick={() => act(`/api/outbox/${item.id}`, 'PATCH', { to, cc: cc || null, subject, text })}>
                Save changes
              </button>
            </>
          ) : confirming ? (
            <>
              <span className="mr-1 text-[12.5px] text-os-text">Send to {item.to} now?</span>
              <button type="button" className={quiet} disabled={busy} onClick={() => setConfirming(false)}>
                Not yet
              </button>
              <button type="button" className={primary} disabled={busy} onClick={() => act(`/api/outbox/${item.id}/approve`, 'POST', { confirm: true })}>
                {busy ? 'Sending…' : 'Yes, send it'}
              </button>
            </>
          ) : (
            <>
              <button type="button" className={quiet} disabled={busy} onClick={() => act(`/api/outbox/${item.id}/discard`, 'POST')}>
                Discard
              </button>
              {waiting && (
                <button type="button" className={quiet} disabled={busy} onClick={() => setEditing(true)}>
                  Edit
                </button>
              )}
              <button type="button" className={primary} disabled={busy || !canSend} title={blockedReason ?? undefined} onClick={() => setConfirming(true)}>
                {retryable ? 'Try sending again' : 'Approve & send'}
              </button>
            </>
          )}
        </div>
      )}
      {(waiting || retryable) && !canSend && blockedReason && <p className="mt-2 text-right text-[11.5px] text-os-dim">{blockedReason}</p>}
    </li>
  );
}
