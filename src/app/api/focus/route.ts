import { NextRequest, NextResponse } from 'next/server';
import { advanceRevision, bridgeConfigured, focusAuthorized, isRevision, readRevision } from '@/lib/focus-revision';
import { initializeDatabase, turso } from '@/lib/turso';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const PRIVATE = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Authorization' };
const statuses = ['todo', 'doing', 'review', 'done'];
const idAllowed = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128;

function reply(value: object, status = 200) {
  return NextResponse.json(value, { status, headers: PRIVATE });
}

function unavailable(request: NextRequest) {
  if (!bridgeConfigured()) return reply({ error: 'Focus connection not configured' }, 404);
  if (!focusAuthorized(request.headers.get('authorization'))) return reply({ error: 'Unauthorized' }, 401);
  if (!turso) return reply({ error: 'Workspace unavailable' }, 503);
}

let initialization: Promise<void> | undefined;
function prepareDatabase() {
  initialization ??= initializeDatabase().catch((error) => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}

export async function GET(request: NextRequest) {
  const denied = unavailable(request);
  if (denied || !turso) return denied ?? reply({ error: 'Workspace unavailable' }, 503);
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (projectId !== null && !idAllowed(projectId)) return reply({ error: 'Invalid project ID' }, 400);
  try {
    await prepareDatabase();
    if (!projectId) {
      const results = await turso.execute('SELECT id, name, color, icon FROM projects WHERE COALESCE(isArchived, 0) = 0 ORDER BY "order", id LIMIT 100');
      return reply({ projects: results.rows });
    }
    const tx = await turso.transaction('read');
    try {
      const project = (await tx.execute({
        sql: 'SELECT id, name, color, icon FROM projects WHERE id = ? AND COALESCE(isArchived, 0) = 0',
        args: [projectId],
      })).rows[0];
      if (!project) return reply({ error: 'Project not found' }, 404);
      const revision = await readRevision(tx);
      const tasks = await tx.execute({
        sql: `SELECT id, title, priority, due, status, durationHours, durationMinutes, completedAt
          FROM tasks WHERE COALESCE(isArchived, 0) = 0 AND (project = ? OR EXISTS (
            SELECT 1 FROM json_each(CASE WHEN json_valid(tasks.linkedProjects) THEN tasks.linkedProjects ELSE '[]' END) j WHERE j.value = ?
          ))
          ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'review' THEN 1 WHEN 'todo' THEN 2 ELSE 3 END,
            CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, NULLIF(due, '') IS NULL, due, createdAt DESC, id
          LIMIT 100`,
        args: [String(project.name), String(project.name)],
      });
      await tx.commit();
      return reply({ project, tasks: tasks.rows, revision });
    } finally {
      tx.close();
    }
  } catch (error) {
    console.error('Focus workspace read failed', error instanceof Error ? error.name : 'Unknown error');
    return reply({ error: 'Workspace unavailable' }, 503);
  }
}

export async function PATCH(request: NextRequest) {
  const denied = unavailable(request);
  if (denied || !turso) return denied ?? reply({ error: 'Workspace unavailable' }, 503);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return reply({ error: 'JSON required' }, 415);
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
    if (!body || Array.isArray(body) || Object.keys(body).length !== 3 ||
        !idAllowed(body.taskId) || !isRevision(body.revision) ||
        typeof body.status !== 'string' || !statuses.includes(body.status)) {
      return reply({ error: 'Expected a task ID, supported status, and workspace revision' }, 400);
    }
  } catch {
    return reply({ error: 'Malformed JSON' }, 400);
  }
  const taskId = body.taskId as string;
  const status = body.status as string;
  try {
    await prepareDatabase();
    const tx = await turso.transaction('write');
    try {
      const revision = await readRevision(tx);
      if (body.revision !== revision) return reply({ error: 'Workspace changed; refresh before retrying' }, 409);
      const task = (await tx.execute({
        sql: 'SELECT id, status, completedAt FROM tasks WHERE id = ? AND COALESCE(isArchived, 0) = 0',
        args: [taskId],
      })).rows[0];
      if (!task) return reply({ error: 'Task not found' }, 404);
      if (task.status === status) return reply({ task, revision });
      const completedAt = status === 'done' ? new Date().toISOString() : null;
      const prior = status === 'done' && statuses.slice(0, 3).includes(String(task.status)) ? String(task.status) : null;
      await tx.execute({
        sql: 'UPDATE tasks SET status = ?, completedAt = ?, previousStatusBeforeDone = ? WHERE id = ?',
        args: [status, completedAt, prior, taskId],
      });
      const next = await advanceRevision(tx, revision);
      await tx.commit();
      return reply({ task: { id: taskId, status, completedAt }, revision: next });
    } finally {
      tx.close();
    }
  } catch (error) {
    console.error('Focus task update failed', error instanceof Error ? error.name : 'Unknown error');
    return reply({ error: 'Workspace unavailable' }, 503);
  }
}
