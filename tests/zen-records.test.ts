import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openDb, type GladosDb } from '@/lib/db';
import { seedDatabase } from '@/lib/seed';
import { DEPT, TABLE_DEPARTMENT, UNLOGGED_TABLES, viewNameFor } from '@/lib/activity';

/**
 * Zen company records (lib/activity.ts): every write to a business table is
 * recorded by a trigger, filed under exactly one department, and can never be
 * edited or deleted.
 */
let dir: string;
let file: string;
let db: GladosDb;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-activity-'));
  file = path.join(dir, 'os.db');
  db = openDb(file);
  seedDatabase(db);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const raw = () => new Database(file);

describe('company records', () => {
  test('a fresh database starts with an empty log (seeding is not an action)', () => {
    expect(db.activity.count()).toBe(0);
  });

  test('creates, changes and deletes are each recorded once, under the owning department', () => {
    const r = raw();
    r.prepare("INSERT INTO metrics (id, key, label, value) VALUES ('m1', 'mrr', 'MRR', 100)").run();
    r.close();
    const metric = db.activity.list({ source: 'metrics' });
    expect(metric).toHaveLength(1);
    expect(metric[0]).toMatchObject({ action: 'created', recordId: 'm1', summary: 'MRR' });

    db.roadmap.insert({ id: 'rm1', title: 'Launch Zen', quarter: '2026-Q4', status: 'now', departmentId: 'dept-marketing-growth', description: '' });
    const [created] = db.activity.list({ source: 'roadmap_items' });
    // a row's own department_id wins over the table default
    expect(created).toMatchObject({ action: 'created', departmentId: DEPT.marketing, summary: 'Launch Zen' });

    const w = raw();
    w.prepare("UPDATE roadmap_items SET status = 'done' WHERE id = 'rm1'").run();
    w.prepare("UPDATE roadmap_items SET status = 'done' WHERE id = 'rm1'").run(); // no-op: not logged
    w.prepare("DELETE FROM roadmap_items WHERE id = 'rm1'").run();
    w.close();
    const actions = db.activity.list({ source: 'roadmap_items' }).map((r) => r.action).sort();
    expect(actions).toEqual(['created', 'deleted', 'updated']);
    expect(db.activity.list({ source: 'roadmap_items', action: 'updated' })[0].changed).toEqual(['status']);
  });

  test("an agent's work is filed under the agent's department", () => {
    const agent = db.agents.all().find((a) => a.departmentId === DEPT.sales)!;
    expect(agent).toBeTruthy();
    const now = new Date().toISOString();
    db.agentRuns.insert({ id: 'run-1', agentId: agent.id, startedAt: now, finishedAt: now, ok: true, summary: 'Scored the pipeline' });
    const [rec] = db.activity.list({ source: 'agent_runs' });
    expect(rec.departmentId).toBe(DEPT.sales);
  });

  test('departments never mix: each has its own SQL view', () => {
    db.activity.record({ department: DEPT.finance, source: 'app:test', summary: 'finance thing' });
    db.activity.record({ department: DEPT.sales, source: 'app:test', summary: 'sales thing' });
    const r = raw();
    const fin = r.prepare(`SELECT summary FROM ${viewNameFor(DEPT.finance)}`).all() as { summary: string }[];
    const sales = r.prepare(`SELECT summary FROM ${viewNameFor(DEPT.sales)}`).all() as { summary: string }[];
    r.close();
    expect(fin.map((x) => x.summary)).toEqual(['finance thing']);
    expect(sales.map((x) => x.summary)).toEqual(['sales thing']);
    expect(db.activity.list({ department: DEPT.finance }).every((x) => x.departmentId === DEPT.finance)).toBe(true);
  });

  test('records are permanent: no edits, no deletes', () => {
    db.activity.record({ department: DEPT.tech, source: 'app:test', summary: 'keep me' });
    const r = raw();
    expect(() => r.prepare("UPDATE activity_log SET summary = 'changed'").run()).toThrow(/permanent/);
    expect(() => r.prepare('DELETE FROM activity_log').run()).toThrow(/permanent/);
    r.close();
    expect(db.activity.count()).toBe(1);
  });

  test('search and paging', () => {
    for (let i = 0; i < 5; i++) db.activity.record({ department: DEPT.comms, source: 'app:test', summary: `note ${i}` });
    expect(db.activity.list({ q: 'note 3' })).toHaveLength(1);
    const first = db.activity.list({ department: DEPT.comms, limit: 2 });
    const next = db.activity.list({ department: DEPT.comms, limit: 2, beforeId: first[1].id });
    expect(next.every((r) => r.id < first[1].id)).toBe(true);
  });

  test('reopening is idempotent: no duplicate triggers, nothing re-logged', () => {
    db.activity.record({ department: DEPT.tech, source: 'app:test', summary: 'one' });
    db.close();
    db = openDb(file);
    expect(db.activity.count()).toBe(1);
    const r = raw();
    const triggers = (r.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'zen_activity_%'").get() as { n: number }).n;
    r.close();
    db.close();
    db = openDb(file);
    const r2 = raw();
    expect((r2.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'zen_activity_%'").get() as { n: number }).n).toBe(triggers);
    r2.close();
  });

  test('every table is either owned by a department or deliberately unlogged', () => {
    const r = raw();
    const tables = (r.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
    r.close();
    const unassigned = tables.filter((t) => t !== 'activity_log' && !(t in TABLE_DEPARTMENT) && !(t in UNLOGGED_TABLES) && !/_v0$/.test(t));
    expect(unassigned).toEqual([]);
  });
});

describe('GET /api/records/export', () => {
  test('serves the filtered records as a CSV download', async () => {
    const { getDb } = await import('@/lib/data');
    getDb().activity.record({ department: DEPT.sales, source: 'app:test', summary: 'Deal, "quoted" and closed' });
    getDb().activity.record({ department: DEPT.finance, source: 'app:test', summary: 'not in the sales export' });
    const { GET } = await import('@/app/api/records/export/route');
    const res = await GET(new Request('http://localhost/api/records/export?dept=sales'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/zen-records-sales-\d{4}-\d{2}-\d{2}\.csv/);
    const lines = (await res.text()).trim().split('\n');
    expect(lines[0]).toBe('id,at,department,source,action,record_id,summary,changed,data');
    expect(lines.some((l) => l.includes('"Deal, ""quoted"" and closed"'))).toBe(true);
    expect(lines.some((l) => l.includes('not in the sales export'))).toBe(false);
  });
});
