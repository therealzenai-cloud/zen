import Image from 'next/image';
import Link from 'next/link';
import { getDb, resolveDbPath } from '@/lib/data';
import { PageHeader } from '@/components/PageHeader';
import { Badge, SectionHead, type BadgeTone } from '@/components/terminal';
import { BRAND } from '@/lib/brand';
import { COMPANY_DEPARTMENT, UNLOGGED_TABLES, viewNameFor, type ActivityRecord } from '@/lib/activity';

export const dynamic = 'force-dynamic';

/**
 * Records (Zen): everything every department did, from the append-only
 * activity_log (lib/activity.ts). Each department is its own tab and its own
 * SQL view, so nothing is missed and nothing gets mixed up. Plain links and a
 * GET form drive every filter, so the page works without client JS.
 */

const PAGE = 100;
const ACTIONS = ['created', 'updated', 'deleted', 'event'] as const;
const ACTION_TONE: Record<string, BadgeTone> = { created: 'ok', updated: 'accent', deleted: 'err', event: 'warn' };
const ACTION_LABEL: Record<string, string> = { created: 'Created', updated: 'Changed', deleted: 'Deleted', event: 'Event' };

type Search = { dept?: string; action?: string; source?: string; q?: string; before?: string };

function sourceLabel(source: string): string {
  if (source.startsWith('app:')) return source.slice(4).replace(/-/g, ' ');
  return source.replace(/_/g, ' ');
}

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function hrefFor(base: Search, patch: Partial<Search>): string {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...base, ...patch })) if (v) next[k] = v;
  const qs = new URLSearchParams(next).toString();
  return qs ? `/records?${qs}` : '/records';
}

export default function RecordsPage(props: { searchParams?: Search }) {
  // props can be absent when the page is called directly (tests/smoke.test.ts), as in /roadmap.
  const searchParams: Search = props?.searchParams ?? {};
  const db = getDb();
  const departments = [...db.departments.all().map((d) => ({ id: d.id, name: d.name, slug: d.slug })), COMPANY_DEPARTMENT];
  const bySlug = new Map(departments.map((d) => [d.slug, d]));
  const byId = new Map(departments.map((d) => [d.id, d]));
  const tallies = new Map(db.activity.tallies().map((t) => [t.departmentId, t]));
  const total = [...tallies.values()].reduce((n, t) => n + t.total, 0);

  const active = searchParams.dept ? bySlug.get(searchParams.dept) ?? null : null;
  const action = ACTIONS.find((a) => a === searchParams.action);
  const q = searchParams.q?.trim().slice(0, 120) || undefined;
  const beforeId = Number(searchParams.before) > 0 ? Number(searchParams.before) : undefined;
  const base: Search = { dept: active?.slug, action, source: searchParams.source, q };

  const records: ActivityRecord[] = db.activity.list({ department: active?.id, action, source: searchParams.source, q, beforeId, limit: PAGE });
  const sources = db.activity.sources(active?.id).slice(0, 14);
  const exportHref = `/api/records/export?${new URLSearchParams(Object.fromEntries(Object.entries({ dept: active?.slug ?? '', action: action ?? '', source: searchParams.source ?? '', q: q ?? '' }).filter(([, v]) => v))).toString()}`;
  const dbPath = resolveDbPath();

  return (
    <div>
      <PageHeader
        eyebrow={`${total.toLocaleString()} records · every department, kept forever`}
        title="Records"
        right={
          <div className="flex items-center gap-3">
            <a href={exportHref} className="rounded-[6px] border border-os-border-strong px-3 py-1.5 text-[12.5px] text-os-muted transition-colors hover:text-os-text">
              Export CSV
            </a>
            <Image src={BRAND.mark} alt={`${BRAND.name} mascot`} width={40} height={40} className="rounded-[8px] border border-os-border [image-rendering:pixelated]" />
          </div>
        }
      />

      {/* Departments: one tab each, never mixed */}
      <nav aria-label="Departments" className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        <Link
          href={hrefFor({ ...base, dept: undefined, source: undefined, before: undefined }, {})}
          className={`rounded-[8px] border px-3 py-2.5 transition-colors ${!active ? 'border-[var(--accent-line)] bg-[var(--accent-soft)]' : 'border-os-border bg-os-surface hover:border-os-border-strong'}`}
        >
          <div className="text-[12.5px] text-os-muted">All departments</div>
          <div className="mt-0.5 text-[17px] font-medium tabular-nums">{total.toLocaleString()}</div>
        </Link>
        {departments.map((d) => {
          const t = tallies.get(d.id);
          const on = active?.id === d.id;
          return (
            <Link
              key={d.id}
              href={hrefFor({ action, q }, { dept: d.slug })}
              className={`rounded-[8px] border px-3 py-2.5 transition-colors ${on ? 'border-[var(--accent-line)] bg-[var(--accent-soft)]' : 'border-os-border bg-os-surface hover:border-os-border-strong'}`}
            >
              <div className="truncate text-[12.5px] text-os-muted">{d.name}</div>
              <div className="mt-0.5 text-[17px] font-medium tabular-nums">{(t?.total ?? 0).toLocaleString()}</div>
            </Link>
          );
        })}
      </nav>

      {/* Filters */}
      <form method="get" action="/records" className="mb-4 flex flex-wrap items-center gap-2">
        {active && <input type="hidden" name="dept" value={active.slug} />}
        {action && <input type="hidden" name="action" value={action} />}
        {searchParams.source && <input type="hidden" name="source" value={searchParams.source} />}
        <input
          type="search"
          name="q"
          defaultValue={q ?? ''}
          placeholder={`Search ${active ? active.name : 'all'} records`}
          className="min-w-[220px] flex-1 rounded-[6px] border border-os-border bg-os-surface px-3 py-1.5 text-[13px] text-os-text placeholder:text-os-dim focus:border-os-border-strong focus:outline-none"
        />
        <button type="submit" className="rounded-[6px] border border-os-border-strong px-3 py-1.5 text-[12.5px] text-os-muted hover:text-os-text">
          Search
        </button>
        <span className="mx-1 h-4 w-px bg-[var(--hairline)]" />
        <Link href={hrefFor({ ...base, action: undefined }, {})} className={`text-[12.5px] ${!action ? 'text-os-text' : 'text-os-dim hover:text-os-text'}`}>
          All actions
        </Link>
        {ACTIONS.map((a) => (
          <Link key={a} href={hrefFor(base, { action: a })} className={`text-[12.5px] ${action === a ? 'text-os-text' : 'text-os-dim hover:text-os-text'}`}>
            {ACTION_LABEL[a]}
          </Link>
        ))}
      </form>

      {sources.length > 0 && (
        <div className="mb-5 flex flex-wrap gap-1.5">
          {searchParams.source && (
            <Link href={hrefFor({ ...base, source: undefined }, {})} className="c-chip">
              All sources ×
            </Link>
          )}
          {sources.map((s) => (
            <Link
              key={s.source}
              href={hrefFor(base, { source: s.source })}
              className={`rounded-[6px] border px-2 py-[3px] text-[11.5px] ${searchParams.source === s.source ? 'border-[var(--accent-line)] text-os-accent' : 'border-os-border text-os-dim hover:text-os-muted'}`}
            >
              {sourceLabel(s.source)} · {s.total.toLocaleString()}
            </Link>
          ))}
        </div>
      )}

      <SectionHead label={active ? `${active.name} records` : 'All records'} count={records.length === PAGE ? `${PAGE}+` : records.length} />

      {records.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-[10px] border border-dashed border-os-border px-6 py-12 text-center">
          <Image src={BRAND.mascot} alt="" width={96} height={96} className="rounded-[12px] [image-rendering:pixelated]" />
          <div className="text-[14px] font-medium">Nothing recorded here yet</div>
          <p className="max-w-md text-[13px] text-os-muted">
            Every create, change and delete in {active ? active.name : 'any department'} lands here automatically, the moment it happens. Connect a tool or put an agent to work to see it fill.
          </p>
        </div>
      ) : (
        <ol className="flex flex-col divide-y divide-[var(--hairline)] rounded-[10px] border border-os-border bg-os-surface">
          {records.map((r) => {
            const dept = byId.get(r.departmentId);
            return (
              <li key={r.id}>
                <details className="group">
                  <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 px-4 py-3 sm:grid-cols-[150px_84px_1fr_auto]">
                    <time dateTime={r.at} className="font-mono text-[11.5px] text-os-dim sm:order-none">
                      {when(r.at)}
                    </time>
                    <span className="justify-self-start">
                      <Badge tone={ACTION_TONE[r.action] ?? 'default'}>{ACTION_LABEL[r.action] ?? r.action}</Badge>
                    </span>
                    <span className="col-span-2 min-w-0 truncate text-[13px] sm:col-span-1">
                      {r.summary ?? <span className="text-os-dim">{r.recordId ?? 'record'}</span>}
                      {r.changed.length > 0 && <span className="ml-2 text-[12px] text-os-dim">({r.changed.slice(0, 4).join(', ')}{r.changed.length > 4 ? ', …' : ''})</span>}
                    </span>
                    <span className="col-span-2 truncate text-[12px] text-os-dim sm:col-span-1 sm:text-right">
                      {!active && dept ? `${dept.name} · ` : ''}
                      {sourceLabel(r.source)}
                    </span>
                  </summary>
                  <div className="border-t border-[var(--hairline)] px-4 py-3">
                    <div className="mb-2 text-[12px] text-os-dim">
                      Record #{r.id} · {dept?.name ?? r.departmentId} · {r.source}
                      {r.recordId ? ` · ${r.recordId}` : ''}
                    </div>
                    {r.data ? (
                      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[6px] bg-os-surface2 p-3 font-mono text-[11.5px] text-os-muted">{JSON.stringify(r.data, null, 2)}</pre>
                    ) : (
                      <div className="text-[12.5px] text-os-dim">No details stored for this record.</div>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      )}

      {records.length === PAGE && (
        <div className="mt-4 flex justify-center">
          <Link href={hrefFor(base, { before: String(records[records.length - 1].id) })} className="rounded-[6px] border border-os-border-strong px-4 py-1.5 text-[12.5px] text-os-muted hover:text-os-text">
            Older records →
          </Link>
        </div>
      )}

      {/* Where it lives */}
      <section className="mt-10">
        <SectionHead label="Where your records live" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-[10px] border border-os-border bg-os-surface px-4 py-3.5 text-[13px] text-os-muted">
            <p>
              Every record is in the <code className="font-mono text-os-text">activity_log</code> table of your {BRAND.name} database, on this machine:
            </p>
            <p className="mt-2 break-all font-mono text-[12px] text-os-text">{dbPath}</p>
            <p className="mt-2">
              Records cannot be edited or deleted. Open the file in any SQLite app (DB Browser for SQLite, TablePlus) to query it yourself; each department has its own view:
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {departments.map((d) => (
                <code key={d.id} className="rounded-[4px] border border-os-border px-1.5 py-0.5 font-mono text-[11.5px] text-os-muted">
                  {viewNameFor(d.id)}
                </code>
              ))}
            </div>
          </div>
          <details className="rounded-[10px] border border-os-border bg-os-surface px-4 py-3.5 text-[13px] text-os-muted">
            <summary className="cursor-pointer text-os-text">What is not logged, and why</summary>
            <p className="mt-2">
              Bulk data that machines measure or scrape (thousands of rows per sync) stays in the database but is not an action anyone took, so it is not logged here:
            </p>
            <ul className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
              {Object.entries(UNLOGGED_TABLES).map(([table, why]) => (
                <li key={table} className="text-[12px]">
                  <span className="font-mono text-os-text">{table}</span> · {why}
                </li>
              ))}
            </ul>
          </details>
        </div>
      </section>
    </div>
  );
}
