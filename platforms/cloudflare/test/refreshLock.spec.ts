// D1Repository's per-source refresh lock, exercised against the real
// migration with Node's built-in SQLite. The conditional upsert is what keeps
// the Queue consumer and the manual refresh path from running refreshOne for
// the same source concurrently.

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";

function asD1(db: DatabaseSync): D1Database {
  const prepare = (sql: string) => {
    const statement = (params: unknown[]) => ({
      bind: (...next: unknown[]) => statement(next),
      run: async () => {
        const result = db.prepare(sql).run(...params);
        return { meta: { changes: Number(result.changes) } };
      },
    });
    return statement([]);
  };
  return { prepare } as unknown as D1Database;
}

function migratedDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const migration = readFileSync(
    new URL("../migrations/0007_refresh_locks.sql", import.meta.url),
    "utf8",
  );
  db.exec(migration);
  return db;
}

describe("D1Repository refresh locks", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = migratedDb();
    repo = new D1Repository(asD1(db));
  });

  it("grants the lock to the first caller only", async () => {
    const first = await repo.acquireRefreshLock("github", 120);
    expect(first).not.toBeNull();

    await expect(repo.acquireRefreshLock("github", 120)).resolves.toBeNull();
  });

  it("scopes locks per source", async () => {
    await expect(repo.acquireRefreshLock("github", 120)).resolves.not.toBeNull();
    await expect(
      repo.acquireRefreshLock("hackernews", 120),
    ).resolves.not.toBeNull();
  });

  it("frees the lock on release", async () => {
    const token = await repo.acquireRefreshLock("github", 120);
    await repo.releaseRefreshLock("github", token!);

    await expect(repo.acquireRefreshLock("github", 120)).resolves.not.toBeNull();
  });

  it("does not release another owner's lock", async () => {
    await repo.acquireRefreshLock("github", 120);

    await repo.releaseRefreshLock("github", "not-the-token");

    await expect(repo.acquireRefreshLock("github", 120)).resolves.toBeNull();
  });

  it("treats an expired lock as free", async () => {
    db.prepare(
      `INSERT INTO refresh_locks (source, locked_until) VALUES (?, ?)`,
    ).run("github", "2000-01-01T00:00:00.000Z");

    await expect(repo.acquireRefreshLock("github", 120)).resolves.not.toBeNull();
  });
});
