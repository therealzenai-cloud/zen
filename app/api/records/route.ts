import { NextResponse } from 'next/server';
import { getDb } from '@/lib/data';
import { recordsQuery } from './query';

export const dynamic = 'force-dynamic';

/**
 * GET /api/records?dept=sales&action=updated&source=funnel_contacts&q=acme&before=123&limit=100
 * The Zen company records (lib/activity.ts), newest first, plus per-department totals.
 */
export async function GET(req: Request) {
  const { query, department } = recordsQuery(new URL(req.url), 100);
  const db = getDb();
  return NextResponse.json({ department, records: db.activity.list(query), tallies: db.activity.tallies() });
}
