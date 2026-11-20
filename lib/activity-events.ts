import { getDb } from '@/lib/data';
import { DEPT } from '@/lib/activity';

/**
 * App events for the Zen records (lib/activity.ts): things a department did
 * that are not a row in the OS database, such as connecting a tool or
 * importing a bank statement. Table writes are recorded by triggers and need
 * nothing here.
 *
 * Never pass secret values: record which key was set, never the key itself.
 * A failure to record is logged and swallowed, so it never breaks the action.
 */
export function logEvent(event: { department: string; source: string; summary: string; recordId?: string | null; data?: Record<string, unknown> | null }): void {
  try {
    getDb().activity.record(event);
  } catch (err) {
    console.warn(`[records] could not record "${event.summary}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Integration catalog category → the department that owns that tool. */
const CATEGORY_DEPARTMENT: Record<string, string> = {
  Communication: DEPT.comms,
  Scheduling: DEPT.comms,
  'CRM & Sales': DEPT.sales,
  Marketing: DEPT.marketing,
  Creative: DEPT.marketing,
  Finance: DEPT.finance,
  Productivity: DEPT.company,
};

export function departmentForCategory(category: string | undefined): string {
  return (category && CATEGORY_DEPARTMENT[category]) || DEPT.tech;
}

/** Connections board key group (lib/keys.ts KEY_SLOTS) → owning department. */
const KEY_GROUP_DEPARTMENT: Record<string, string> = {
  Email: DEPT.comms,
  Slack: DEPT.comms,
  Telegram: DEPT.comms,
  Payments: DEPT.finance,
  Notion: DEPT.clients,
  Social: DEPT.marketing,
  CRM: DEPT.sales,
};

export function departmentForKeyGroup(group: string | undefined): string {
  return (group && KEY_GROUP_DEPARTMENT[group]) || DEPT.tech;
}
