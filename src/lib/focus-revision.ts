import { timingSafeEqual } from 'node:crypto';
import type { Client } from '@libsql/client';

type SqlExecutor = Pick<Client, 'execute'>;

export function bridgeConfigured() {
  return !!(process.env.STARRLIGN_FOCUS_TOKEN?.length && process.env.STARRLIGN_FOCUS_TOKEN.length >= 32 &&
    process.env.APP_BASIC_AUTH_USERNAME && process.env.APP_BASIC_AUTH_PASSWORD);
}

export function focusAuthorized(authorization: string | null) {
  if (!bridgeConfigured() || !authorization?.startsWith('Bearer ')) return false;
  const expected = Buffer.from(process.env.STARRLIGN_FOCUS_TOKEN!, 'utf8');
  const supplied = Buffer.from(authorization.slice(7), 'utf8');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export async function readRevision(db: SqlExecutor) {
  const result = await db.execute("SELECT value FROM app_state WHERE key = 'focus_revision'");
  const raw = result.rows[0]?.value;
  const revision = raw === undefined ? 0 : Number(raw);
  if (!isRevision(revision)) throw new Error('Invalid workspace revision');
  return revision;
}

// Caller must hold a write transaction over both the change and the revision update.
export async function advanceRevision(db: SqlExecutor, current: number) {
  if (!isRevision(current + 1)) throw new Error('Workspace revision exhausted');
  await db.execute({
    sql: "INSERT OR REPLACE INTO app_state (key, value) VALUES ('focus_revision', ?)",
    args: [String(current + 1)],
  });
  return current + 1;
}
