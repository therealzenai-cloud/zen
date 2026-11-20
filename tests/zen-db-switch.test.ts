import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { getDb } from '@/lib/data';

/**
 * getDb follows the data directory in force (Zen): switching between demo and
 * real data in Settings must move reads and writes to the other database on
 * the next request, never keep writing into the first one opened.
 */
const a = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-switch-a-'));
const b = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-switch-b-'));
const saved = process.env.GLADOS_DATA_DIR;

afterAll(() => {
  if (saved === undefined) delete process.env.GLADOS_DATA_DIR;
  else process.env.GLADOS_DATA_DIR = saved;
  fs.rmSync(a, { recursive: true, force: true });
  fs.rmSync(b, { recursive: true, force: true });
});

describe('getDb follows the data directory', () => {
  test('a switch moves writes to the other database, and switching back reuses the first', () => {
    process.env.GLADOS_DATA_DIR = a;
    const dbA = getDb();
    dbA.outbox.queue({ to: 'a@example.com', subject: 'in A', body: 'x' });
    process.env.GLADOS_DATA_DIR = b;
    const dbB = getDb();
    expect(dbB).not.toBe(dbA);
    expect(dbB.outbox.list()).toHaveLength(0);
    expect(fs.existsSync(path.join(b, 'glados.db'))).toBe(true);
    process.env.GLADOS_DATA_DIR = a;
    expect(getDb()).toBe(dbA);
    expect(getDb().outbox.list().map((m) => m.subject)).toEqual(['in A']);
  });
});
