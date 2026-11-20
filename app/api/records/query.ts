import { getDb } from '@/lib/data';
import { COMPANY_DEPARTMENT, type ActivityQuery } from '@/lib/activity';

/** Shared by GET /api/records and /api/records/export: URL params → an activity query. */
export function recordsQuery(url: URL, limit: number): { query: ActivityQuery; department: string | null } {
  const db = getDb();
  const slug = url.searchParams.get('dept');
  const departments = [...db.departments.all(), COMPANY_DEPARTMENT];
  const dept = slug ? departments.find((d) => d.slug === slug || d.id === slug) ?? null : null;
  const action = url.searchParams.get('action');
  const before = Number(url.searchParams.get('before'));
  return {
    department: dept?.slug ?? null,
    query: {
      department: dept?.id,
      action: action && ['created', 'updated', 'deleted', 'event'].includes(action) ? action : undefined,
      source: url.searchParams.get('source') || undefined,
      q: url.searchParams.get('q')?.trim().slice(0, 120) || undefined,
      beforeId: before > 0 ? before : undefined,
      limit: Math.min(Math.max(Number(url.searchParams.get('limit')) || limit, 1), 5000),
    },
  };
}
