import type Database from 'better-sqlite3';

/**
 * Company records (Zen). One permanent, append-only log of everything every
 * department does, kept inside the OS database (`activity_log`).
 *
 * Nothing has to remember to write here: SQLite triggers on every business
 * table record each create, change and delete as it happens, whichever code
 * path made it. Each record is filed under exactly one department, so the
 * departments never mix:
 *   - rows an agent wrote (an `agent_id` column) go to that agent's department;
 *   - rows that carry a `department_id` go to that department;
 *   - everything else goes to the department that owns the table (TABLE_DEPARTMENT),
 *     or to Company-wide when no single department owns it.
 * App events that are not table writes (an integration key saved, a bank
 * statement imported) are written with recordActivity().
 *
 * The log cannot be edited or deleted (BEFORE UPDATE/DELETE triggers abort),
 * and each department also gets its own SQL view (records_sales, ...) so the
 * file opens cleanly in any SQLite tool.
 */

type Sqlite = InstanceType<typeof Database>;

export const DEPT = {
  sales: 'dept-sales',
  marketing: 'dept-marketing-growth',
  tech: 'dept-tech',
  finance: 'dept-finance',
  comms: 'dept-comms',
  clients: 'dept-clients',
  company: 'company',
} as const;

/** Records no single department owns (plans, metrics, people). Not a row in `departments`. */
export const COMPANY_DEPARTMENT = { id: DEPT.company, name: 'Company-wide', slug: 'company' } as const;

/** Which department owns each table. Agent and department_id columns override this per row. */
export const TABLE_DEPARTMENT: Record<string, string> = {
  // Sales: the pipeline
  funnel_contacts: DEPT.sales,
  funnel_touches: DEPT.sales,
  contact_tags: DEPT.sales,
  brand_deal_overrides: DEPT.sales,
  // Marketing/Growth: audience, content and the content lab
  social_accounts: DEPT.marketing,
  social_posts: DEPT.marketing,
  social_dms: DEPT.marketing,
  social_dm_messages: DEPT.marketing,
  lead_magnets: DEPT.marketing,
  lab_brief: DEPT.marketing,
  lab_clusters: DEPT.marketing,
  lab_events: DEPT.marketing,
  lab_forecasts: DEPT.marketing,
  lab_ideas: DEPT.marketing,
  lab_outcomes: DEPT.marketing,
  lab_predictions: DEPT.marketing,
  lab_profiles: DEPT.marketing,
  lab_runs: DEPT.marketing,
  lab_script_versions: DEPT.marketing,
  lab_scripts: DEPT.marketing,
  lab_sources: DEPT.marketing,
  lab_spend: DEPT.marketing,
  lab_tests: DEPT.marketing,
  // Tech: the agents, their tools and the system itself
  agents: DEPT.tech,
  agent_crons: DEPT.tech,
  agent_messages: DEPT.tech,
  agent_runs: DEPT.tech,
  agent_tasks: DEPT.tech,
  cron_runs: DEPT.tech,
  skills: DEPT.tech,
  tools: DEPT.tech,
  workflows: DEPT.tech,
  workflow_versions: DEPT.tech,
  config_versions: DEPT.tech,
  setup_checks: DEPT.tech,
  // Finances
  trading_activity: DEPT.finance,
  trading_analysis: DEPT.finance,
  trading_limits: DEPT.finance,
  trading_orders: DEPT.finance,
  trading_positions: DEPT.finance,
  // Communications
  comms_digests: DEPT.comms,
  broadcasts: DEPT.comms,
  broadcast_replies: DEPT.comms,
  call_recordings: DEPT.comms,
  email_outbox: DEPT.comms,
  // Clients
  client_work: DEPT.clients,
  client_confirmations: DEPT.clients,
  deliverable_decisions: DEPT.clients,
  // Company-wide
  metrics: DEPT.company,
  phases: DEPT.company,
  roadmap_items: DEPT.company,
  people: DEPT.company,
  sop_tasks: DEPT.company,
};

/**
 * Tables that are not logged: machine-measured or scraped data (thousands of
 * rows per sync), caches and UI read marks. They are still in the database;
 * they are just not actions anyone took. Shown on the Records page so the
 * rule is visible.
 */
export const UNLOGGED_TABLES: Record<string, string> = {
  departments: 'the fixed department list',
  digest_reads: 'read marks',
  email_list_snapshots: 'measured counts',
  social_snapshots: 'measured counts',
  social_dm_snapshots: 'measured counts',
  trading_snapshots: 'measured prices',
  usage_readings: 'measured token use',
  lab_post_metrics: 'scraped metrics',
  lab_posts: 'scraped posts',
  lab_comments: 'scraped comments',
  lab_measures: 'scraped metrics',
  lab_dissections: 'derived analysis',
  lab_embeddings: 'derived vectors',
  lab_transcripts: 'derived transcripts',
  lab_post_topics: 'derived topics',
  lab_trend_items: 'scraped trends',
  lab_trend_snapshots: 'scraped trends',
  lab_creator_snapshots: 'scraped counts',
  lab_event_pings: 'internal pings',
  lab_event_coverage: 'internal coverage',
  lab_controls: 'derived controls',
  lab_priors: 'internal settings',
  lab_retention: 'derived curves',
  lab_evals: 'derived scores',
};

/** Tables whose inserts are not logged (re-seeded on every start); their changes and deletes still are. */
const SKIP_INSERT = new Set(['agents']);

const SUMMARY_COLUMNS = [
  'title', 'name', 'subject', 'label', 'summary', 'headline', 'caption', 'description',
  'contact_name', 'display_name', 'handle', 'body', 'text', 'message', 'content', 'prompt',
  'symbol', 'account', 'kind', 'status',
];
const TIME_COLUMNS = ['created_at', 'started_at', 'at', 'ts', 'sent_at', 'updated_at', 'finished_at'];
const TEXT_CAP = 2000;

export const ACTIVITY_DDL = `
CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  department_id TEXT NOT NULL,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  record_id TEXT,
  summary TEXT,
  changed TEXT,
  data_json TEXT
);
CREATE INDEX IF NOT EXISTS activity_log_dept_at ON activity_log (department_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS activity_log_source ON activity_log (source, at DESC);
CREATE TRIGGER IF NOT EXISTS activity_log_no_update BEFORE UPDATE ON activity_log
BEGIN SELECT RAISE(ABORT, 'activity_log: records are permanent'); END;
CREATE TRIGGER IF NOT EXISTS activity_log_no_delete BEFORE DELETE ON activity_log
BEGIN SELECT RAISE(ABORT, 'activity_log: records are permanent'); END;
`;

type Column = { name: string; pk: number };

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;
export const viewNameFor = (deptId: string) => `records_${deptId.replace(/^dept-/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`;

function columnsOf(db: Sqlite, table: string): Column[] {
  return db.prepare(`PRAGMA table_info(${ident(table)})`).all() as Column[];
}

/** Every table the triggers cover, with the columns they read. */
function loggedTables(db: Sqlite): { table: string; cols: Column[] }[] {
  const rows = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string; sql: string | null }[];
  return rows
    .filter((r) => r.name !== 'activity_log' && !(r.name in UNLOGGED_TABLES) && !/_v0$/.test(r.name) && !/^\s*CREATE\s+VIRTUAL/i.test(r.sql ?? ''))
    .map((r) => ({ table: r.name, cols: columnsOf(db, r.name) }))
    .filter((t) => t.cols.length > 0);
}

/** SQL expressions for one row (`row` is NEW, OLD or a table alias). */
function rowExprs(table: string, cols: Column[], row: string) {
  const has = (c: string) => cols.some((x) => x.name === c);
  const ref = (c: string) => `${row}.${ident(c)}`;
  const fallback = literal(TABLE_DEPARTMENT[table] ?? DEPT.company);
  let dept = fallback;
  if (has('agent_id')) dept = `COALESCE((SELECT department_id FROM agents WHERE id = ${ref('agent_id')}), ${fallback})`;
  else if (has('department_id')) dept = `COALESCE(NULLIF(${ref('department_id')}, ''), ${fallback})`;

  const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  const recordId = has('id')
    ? `CAST(${ref('id')} AS TEXT)`
    : pk.length
      ? pk.map((c) => `COALESCE(CAST(${ref(c.name)} AS TEXT), '')`).join(` || ':' || `)
      : `CAST(${row}.rowid AS TEXT)`;

  const summaryCols = SUMMARY_COLUMNS.filter(has).slice(0, 4);
  const summary = summaryCols.length
    ? `substr(COALESCE(${summaryCols.map((c) => `CASE WHEN typeof(${ref(c)}) IN ('text','integer','real') AND trim(${ref(c)}) <> '' THEN ${ref(c)} END`).join(', ')}, NULL), 1, 160)`
    : 'NULL';

  const data = `json_object(${cols
    .map((c) => `${literal(c.name)}, CASE typeof(${ref(c.name)}) WHEN 'blob' THEN '[binary]' WHEN 'text' THEN substr(${ref(c.name)}, 1, ${TEXT_CAP}) ELSE ${ref(c.name)} END`)
    .join(', ')})`;

  const timeCols = TIME_COLUMNS.filter(has);
  // Backfill dates: the row's own time, never later than now (scheduled rows carry future dates).
  const at = timeCols.length
    ? `min(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE(${timeCols.map((c) => `CASE WHEN typeof(${ref(c)}) = 'text' AND ${ref(c)} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN ${ref(c)} END`).join(', ')}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`
    : `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

  return { dept, recordId, summary, data, at };
}

/** The three trigger statements for a table, exactly as sqlite_master stores them. */
function triggerSql(table: string, cols: Column[]): { name: string; sql: string }[] {
  const base = `zen_activity_${table.replace(/[^a-z0-9_]/gi, '_')}`;
  const out: { name: string; sql: string }[] = [];
  const insert = (row: 'NEW' | 'OLD', action: string, changed: string) => {
    const e = rowExprs(table, cols, row);
    return `INSERT INTO activity_log (department_id, source, action, record_id, summary, changed, data_json) VALUES (${e.dept}, ${literal(table)}, '${action}', ${e.recordId}, ${e.summary}, ${changed}, ${e.data});`;
  };
  if (!SKIP_INSERT.has(table)) {
    out.push({ name: `${base}_ins`, sql: `CREATE TRIGGER ${base}_ins AFTER INSERT ON ${ident(table)} BEGIN ${insert('NEW', 'created', 'NULL')} END` });
  }
  const diff = cols.map((c) => `OLD.${ident(c.name)} IS NOT NEW.${ident(c.name)}`);
  const changed = `rtrim(${cols.map((c) => `CASE WHEN OLD.${ident(c.name)} IS NOT NEW.${ident(c.name)} THEN ${literal(c.name + ',')} ELSE '' END`).join(' || ')}, ',')`;
  out.push({ name: `${base}_upd`, sql: `CREATE TRIGGER ${base}_upd AFTER UPDATE ON ${ident(table)} WHEN ${diff.join(' OR ')} BEGIN ${insert('NEW', 'updated', changed)} END` });
  out.push({ name: `${base}_del`, sql: `CREATE TRIGGER ${base}_del AFTER DELETE ON ${ident(table)} BEGIN ${insert('OLD', 'deleted', 'NULL')} END` });
  return out;
}

/**
 * Create the log, its per-department views, and (re)create each table's
 * triggers when its columns changed. Idempotent and cheap on an up-to-date
 * database: an unchanged trigger is left alone. A database that already had
 * rows when the log first appeared is backfilled once, so nothing before
 * Zen is missing either.
 */
export function installActivityLog(db: Sqlite): void {
  const fresh = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'activity_log'").get();
  db.exec(ACTIVITY_DDL);
  const existing = new Map(
    (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'zen_activity_%'").all() as { name: string; sql: string }[]).map((t) => [t.name, t.sql]),
  );
  const tables = loggedTables(db);
  const wanted = new Set<string>();
  db.transaction(() => {
    for (const { table, cols } of tables) {
      for (const t of triggerSql(table, cols)) {
        wanted.add(t.name);
        if (existing.get(t.name) === t.sql) continue;
        db.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
        db.exec(t.sql);
      }
    }
    // Triggers for tables that are gone or now unlogged.
    for (const name of existing.keys()) if (!wanted.has(name)) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
    // One view per department, so each department's records stand alone in any SQLite tool.
    const deptIds = [...(db.prepare('SELECT id FROM departments').all() as { id: string }[]).map((d) => d.id), ...Object.values(DEPT)];
    for (const id of new Set(deptIds)) {
      db.exec(`CREATE VIEW IF NOT EXISTS ${viewNameFor(id)} AS SELECT id, at, source, action, record_id, summary, changed, data_json FROM activity_log WHERE department_id = ${literal(id)}`);
    }
  })();
  if (fresh) backfillActivity(db, tables);
}

/** One 'created' record per existing row, dated by the row's own timestamp when it has one. */
function backfillActivity(db: Sqlite, tables = loggedTables(db)): number {
  let n = 0;
  db.transaction(() => {
    for (const { table, cols } of tables) {
      const e = rowExprs(table, cols, 't');
      n += db
        .prepare(
          `INSERT INTO activity_log (at, department_id, source, action, record_id, summary, changed, data_json)
           SELECT ${e.at}, ${e.dept}, ${literal(table)}, 'created', ${e.recordId}, ${e.summary}, NULL, ${e.data} FROM ${ident(table)} t`,
        )
        .run().changes;
    }
  })();
  return n;
}

/**
 * Demo only: a freshly built demo store logs its own build (rows seeded, cleared,
 * re-seeded). Replace that with one clean 'created' record per final row.
 * Callers must have checked they are not on the real data directory.
 */
export function rebuildDemoActivity(db: Sqlite): number {
  db.exec('DROP TRIGGER IF EXISTS activity_log_no_delete');
  db.exec('DELETE FROM activity_log');
  db.exec(ACTIVITY_DDL);
  return backfillActivity(db);
}

/* ── reading and writing ────────────────────────────────────────────────── */

export type ActivityAction = 'created' | 'updated' | 'deleted' | 'event';

export type ActivityRecord = {
  id: number;
  at: string;
  departmentId: string;
  source: string;
  action: ActivityAction;
  recordId: string | null;
  summary: string | null;
  changed: string[];
  data: Record<string, unknown> | null;
};

type Row = { id: number; at: string; department_id: string; source: string; action: ActivityAction; record_id: string | null; summary: string | null; changed: string | null; data_json: string | null };

function toRecord(r: Row): ActivityRecord {
  let data: Record<string, unknown> | null = null;
  try {
    data = r.data_json ? (JSON.parse(r.data_json) as Record<string, unknown>) : null;
  } catch {
    data = null;
  }
  return {
    id: r.id,
    at: r.at,
    departmentId: r.department_id,
    source: r.source,
    action: r.action,
    recordId: r.record_id,
    summary: r.summary,
    changed: r.changed ? r.changed.split(',').filter(Boolean) : [],
    data,
  };
}

export type ActivityQuery = {
  department?: string;
  source?: string;
  action?: string;
  q?: string;
  /** Only records with id below this (paging, newest first). */
  beforeId?: number;
  limit?: number;
};

export type DepartmentTally = { departmentId: string; total: number; last: string | null };

export function activityStore(db: Sqlite) {
  return {
    list(query: ActivityQuery = {}): ActivityRecord[] {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (query.department) { where.push('department_id = ?'); args.push(query.department); }
      if (query.source) { where.push('source = ?'); args.push(query.source); }
      if (query.action) { where.push('action = ?'); args.push(query.action); }
      if (query.q) {
        where.push("(summary LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\' OR record_id LIKE ? ESCAPE '\\' OR data_json LIKE ? ESCAPE '\\')");
        const like = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        args.push(like, like, like, like);
      }
      if (query.beforeId) { where.push('id < ?'); args.push(query.beforeId); }
      const limit = Math.min(Math.max(query.limit ?? 100, 1), 5000);
      const sql = `SELECT * FROM activity_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT ${limit}`;
      return (db.prepare(sql).all(...args) as Row[]).map(toRecord);
    },
    /** Totals and latest record per department. */
    tallies(): DepartmentTally[] {
      return (db.prepare('SELECT department_id, COUNT(*) AS total, MAX(at) AS last FROM activity_log GROUP BY department_id').all() as { department_id: string; total: number; last: string | null }[])
        .map((r) => ({ departmentId: r.department_id, total: r.total, last: r.last }));
    },
    /** The tables (and app event sources) a department has records from. */
    sources(department?: string): { source: string; total: number }[] {
      return department
        ? (db.prepare('SELECT source, COUNT(*) AS total FROM activity_log WHERE department_id = ? GROUP BY source ORDER BY total DESC').all(department) as { source: string; total: number }[])
        : (db.prepare('SELECT source, COUNT(*) AS total FROM activity_log GROUP BY source ORDER BY total DESC').all() as { source: string; total: number }[]);
    },
    count(): number {
      return (db.prepare('SELECT COUNT(*) AS n FROM activity_log').get() as { n: number }).n;
    },
    /** Write an app event that is not a table write (never pass secret values in `data`). */
    record(event: { department: string; source: string; summary: string; recordId?: string | null; data?: Record<string, unknown> | null }): void {
      db.prepare('INSERT INTO activity_log (department_id, source, action, record_id, summary, data_json) VALUES (?, ?, ?, ?, ?, ?)').run(
        event.department,
        event.source,
        'event',
        event.recordId ?? null,
        event.summary.slice(0, 160),
        event.data ? JSON.stringify(event.data) : null,
      );
    },
  };
}

export type ActivityStore = ReturnType<typeof activityStore>;
