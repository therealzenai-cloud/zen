import { getDb } from '@/lib/data';
import { recordsQuery } from '../query';

export const dynamic = 'force-dynamic';

const cell = (v: unknown): string => {
  const s = v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** GET /api/records/export?dept=sales: the same filters as /records, as a CSV download (up to 5000 rows). */
export async function GET(req: Request) {
  const { query, department } = recordsQuery(new URL(req.url), 5000);
  const rows = getDb().activity.list(query);
  const header = ['id', 'at', 'department', 'source', 'action', 'record_id', 'summary', 'changed', 'data'];
  const lines = [header.join(',')];
  for (const r of rows) lines.push([r.id, r.at, r.departmentId, r.source, r.action, r.recordId, r.summary, r.changed.join(' '), r.data].map(cell).join(','));
  const name = `zen-records-${department ?? 'all'}-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(lines.join('\n') + '\n', {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` },
  });
}
