import { advanceRevision, bridgeConfigured, isRevision, readRevision } from '@/lib/focus-revision';
import { NextRequest, NextResponse } from 'next/server';
import { turso, initializeDatabase, isDatabaseAvailable, getDatabaseMode } from '@/lib/turso';
import { Task, Project, ProjectCategory, Document, Budget, MoneyEntry, InvestmentPosition } from '@/lib/types';

let dbInitialized = false;

async function ensureDbInit() {
  if (!dbInitialized) {
    await initializeDatabase();
    dbInitialized = true;
  }
}

function parseJsonField<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value.length === 0) {
    return fallback;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export async function GET() {
  if (!isDatabaseAvailable() || !turso) {
    return NextResponse.json(
      {
        success: false,
        error: 'Database not configured',
        databaseMode: getDatabaseMode(),
      },
      { status: 503 }
    );
  }

  try {
    await ensureDbInit();

    const revision = bridgeConfigured() ? await readRevision(turso) : undefined;
    const tasksResult = await turso.execute('SELECT * FROM tasks ORDER BY createdAt DESC');
    const tasks: Task[] = tasksResult.rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      project: row.project ? String(row.project) : '',
      linkedProjects: parseJsonField<string[]>(row.linkedProjects, row.project ? [String(row.project)] : []),
      dependencyTaskIds: parseJsonField<string[]>(row.dependencyTaskIds, []),
      priority: row.priority ? (String(row.priority) as Task['priority']) : '',
      scheduleType: row.scheduleType ? (String(row.scheduleType) as Task['scheduleType']) : undefined,
      eventStart: row.eventStart ? String(row.eventStart) : '',
      eventEnd: row.eventEnd ? String(row.eventEnd) : '',
      status: ((row.status as Task['status']) || 'todo'),
      startDate: row.startDate ? String(row.startDate) : '',
      endDate: row.endDate ? String(row.endDate) : '',
      due: row.due ? String(row.due) : '',
      durationHours: Number(row.durationHours ?? 0),
      durationMinutes: Number(row.durationMinutes ?? 0),
      tags: parseJsonField<string[]>(row.tags, []),
      progress: Number(row.progress ?? 0),
      notes: row.notes ? String(row.notes) : '',
      subtasks: parseJsonField<Task['subtasks']>(row.subtasks, []),
      completedAt: row.completedAt ? String(row.completedAt) : null,
      previousStatusBeforeDone: row.previousStatusBeforeDone ? (String(row.previousStatusBeforeDone) as Task['previousStatusBeforeDone']) : null,
      isArchived: Boolean(row.isArchived),
    }));

    const projectsResult = await turso.execute('SELECT * FROM projects ORDER BY "order" ASC');
    const projects: Project[] = projectsResult.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      color: row.color ? String(row.color) : 'blue',
      icon: row.icon ? String(row.icon) : 'folder',
      tasks: Number(row.tasks ?? 0),
      completed: Number(row.completed ?? 0),
      startDate: row.startDate ? String(row.startDate) : '',
      endDate: row.endDate ? String(row.endDate) : '',
      due: row.due ? String(row.due) : '',
      order: Number(row.order ?? 0),
      isArchived: Boolean(row.isArchived),
      category: row.category ? String(row.category) : null,
    }));

    const categoriesResult = await turso.execute('SELECT * FROM project_categories ORDER BY "order" ASC');
    const projectCategories: ProjectCategory[] = categoriesResult.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      order: Number(row.order ?? 0),
    }));

    const documentsResult = await turso.execute('SELECT * FROM documents ORDER BY updatedAt DESC');
    const documents: Document[] = documentsResult.rows.map((row) => ({
      id: String(row.id),
      title: row.title ? String(row.title) : '',
      projectId: row.projectId ? String(row.projectId) : null,
      blocks: parseJsonField<Document['blocks']>(row.blocks, []),
      createdAt: row.createdAt ? String(row.createdAt) : new Date().toISOString(),
      updatedAt: row.updatedAt ? String(row.updatedAt) : new Date().toISOString(),
      wordCount: Number(row.wordCount ?? 0),
      isArchived: Boolean(row.isArchived),
    }));

    const tagsResult = await turso.execute("SELECT value FROM app_state WHERE key = 'tags'");
    const budgetsResult = await turso.execute("SELECT value FROM app_state WHERE key = 'budgets'");
    const moneyEntriesResult = await turso.execute("SELECT value FROM app_state WHERE key = 'moneyEntries'");
    const investmentPositionsResult = await turso.execute("SELECT value FROM app_state WHERE key = 'investmentPositions'");
    const baseIncomeMonthlyResult = await turso.execute("SELECT value FROM app_state WHERE key = 'baseIncomeMonthly'");
    const tags = tagsResult.rows[0] ? parseJsonField<string[]>(tagsResult.rows[0].value, []) : [];
    const budgets = budgetsResult.rows[0] ? parseJsonField<Budget[]>(budgetsResult.rows[0].value, []) : [];
    const moneyEntries = moneyEntriesResult.rows[0] ? parseJsonField<MoneyEntry[]>(moneyEntriesResult.rows[0].value, []) : [];
    const investmentPositions = investmentPositionsResult.rows[0] ? parseJsonField<InvestmentPosition[]>(investmentPositionsResult.rows[0].value, []) : [];
    const baseIncomeMonthly = baseIncomeMonthlyResult.rows[0] ? Number(baseIncomeMonthlyResult.rows[0].value ?? 0) : 0;

    if (revision !== undefined && revision !== await readRevision(turso)) {
      return NextResponse.json({ success: false, error: 'Workspace changed during load; refresh to try again' }, { status: 409 });
    }
    return NextResponse.json({
      success: true,
      databaseMode: getDatabaseMode(),
      revision,
      data: { tasks, projects, projectCategories, documents, tags, budgets, moneyEntries, investmentPositions, baseIncomeMonthly },
    });
  } catch (error) {
    console.error('Error loading data:', error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!isDatabaseAvailable() || !turso) {
    return NextResponse.json(
      {
        success: false,
        error: 'Database not configured',
        databaseMode: getDatabaseMode(),
      },
      { status: 503 }
    );
  }

  try {
    await ensureDbInit();

    const body = await request.json();
    const { tasks, projects, projectCategories, documents, tags, budgets, moneyEntries, investmentPositions, baseIncomeMonthly } = body;

    const batchStatements: { sql: string; args: (string | number | null)[] }[] = [];

    batchStatements.push({ sql: 'DELETE FROM tasks', args: [] });
    for (const task of (tasks || []) as Task[]) {
      batchStatements.push({
        sql: 'INSERT INTO tasks (id, title, project, linkedProjects, dependencyTaskIds, priority, scheduleType, eventStart, eventEnd, status, startDate, endDate, due, durationHours, durationMinutes, tags, progress, notes, subtasks, completedAt, previousStatusBeforeDone, isArchived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [
          task.id,
          task.title,
          task.project || null,
          JSON.stringify(task.linkedProjects || [task.project].filter(Boolean)),
          JSON.stringify(task.dependencyTaskIds || []),
          task.priority,
          task.scheduleType || null,
          task.eventStart || null,
          task.eventEnd || null,
          task.status,
          task.startDate || null,
          task.endDate || null,
          task.due || null,
          task.durationHours || 0,
          task.durationMinutes || 0,
          JSON.stringify(task.tags || []),
          task.progress || 0,
          task.notes || null,
          JSON.stringify(task.subtasks || []),
          task.completedAt || null,
          task.previousStatusBeforeDone || null,
          task.isArchived ? 1 : 0,
        ],
      });
    }

    batchStatements.push({ sql: 'DELETE FROM projects', args: [] });
    for (const project of (projects || []) as Project[]) {
      batchStatements.push({
        sql: 'INSERT INTO projects (id, name, color, icon, tasks, completed, startDate, endDate, due, "order", isArchived, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [
          project.id,
          project.name,
          project.color || 'blue',
          project.icon || 'folder',
          project.tasks || 0,
          project.completed || 0,
          project.startDate || null,
          project.endDate || null,
          project.due || null,
          project.order || 0,
          project.isArchived ? 1 : 0,
          project.category || null,
        ],
      });
    }

    batchStatements.push({ sql: 'DELETE FROM project_categories', args: [] });
    for (const category of (projectCategories || []) as ProjectCategory[]) {
      batchStatements.push({
        sql: 'INSERT INTO project_categories (id, name, "order") VALUES (?, ?, ?)',
        args: [category.id, category.name, category.order || 0],
      });
    }

    batchStatements.push({ sql: 'DELETE FROM documents', args: [] });
    for (const doc of (documents || []) as Document[]) {
      batchStatements.push({
        sql: 'INSERT INTO documents (id, title, projectId, blocks, createdAt, updatedAt, wordCount, isArchived) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        args: [
          doc.id,
          doc.title || '',
          doc.projectId || null,
          JSON.stringify(doc.blocks || []),
          doc.createdAt || new Date().toISOString(),
          doc.updatedAt || new Date().toISOString(),
          doc.wordCount || 0,
          doc.isArchived ? 1 : 0,
        ],
      });
    }

    batchStatements.push({
      sql: "INSERT OR REPLACE INTO app_state (key, value) VALUES ('tags', ?)",
      args: [JSON.stringify(tags || [])],
    });
    batchStatements.push({
      sql: "INSERT OR REPLACE INTO app_state (key, value) VALUES ('budgets', ?)",
      args: [JSON.stringify(budgets || [])],
    });
    batchStatements.push({
      sql: "INSERT OR REPLACE INTO app_state (key, value) VALUES ('moneyEntries', ?)",
      args: [JSON.stringify(moneyEntries || [])],
    });
    batchStatements.push({
      sql: "INSERT OR REPLACE INTO app_state (key, value) VALUES ('investmentPositions', ?)",
      args: [JSON.stringify(investmentPositions || [])],
    });
    batchStatements.push({
      sql: "INSERT OR REPLACE INTO app_state (key, value) VALUES ('baseIncomeMonthly', ?)",
      args: [String(Number(baseIncomeMonthly || 0))],
    });

    if (bridgeConfigured()) {
      if (!isRevision(body.revision)) {
        return NextResponse.json({ success: false, error: 'Workspace revision required; refresh to try again' }, { status: 409 });
      }
      const tx = await turso.transaction('write');
      try {
        const revision = await readRevision(tx);
        if (revision !== body.revision) {
          return NextResponse.json({ success: false, error: 'Workspace changed; unsaved edits were not uploaded' }, { status: 409 });
        }
        await tx.batch(batchStatements);
        const next = await advanceRevision(tx, revision);
        await tx.commit();
        return NextResponse.json({ success: true, databaseMode: getDatabaseMode(), revision: next });
      } finally {
        tx.close();
      }
    }
    await turso.batch(batchStatements);

    return NextResponse.json({ success: true, databaseMode: getDatabaseMode() });
  } catch (error) {
    console.error('Error saving data:', error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}
