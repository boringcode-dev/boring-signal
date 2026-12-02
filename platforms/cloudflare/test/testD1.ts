// Shared helpers for tests that run the real migrations and production SQL
// against Node's built-in SQLite. This is the same database engine workerd's
// local D1 uses, FTS5 included.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

/** Applies every migration up to and including `last` (default: all). */
export function openMigratedDb(last = "9999"): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of migrationFiles()) {
    if (file > last) break;
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
  return db;
}

export function applyRemainingMigrations(
  db: DatabaseSync,
  after: string,
): void {
  for (const file of migrationFiles()) {
    if (file <= after) continue;
    db.exec(readFileSync(new URL(file, MIGRATIONS_DIR), "utf8"));
  }
}

/** Minimal D1Database surface used by D1Repository and the Worker routes. */
export function asD1(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[]) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => ({
      meta: { changes: Number(db.prepare(sql).run(...params).changes) },
    }),
  });
  return {
    prepare: (sql: string) => wrap(sql, []),
    batch: async (statements: unknown[]) =>
      Promise.all(
        (statements as Array<{ run: () => Promise<unknown> }>).map(
          (statement) => statement.run(),
        ),
      ),
  } as unknown as D1Database;
}
