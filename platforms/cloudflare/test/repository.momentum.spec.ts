// Exercises the item_stats persistence behind GitHub star / HN point
// velocity: saveSnapshot records one observation per tracked item, prunes
// observations older than the momentum window, and listItemStatHistory
// returns only the requested items and window.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FeedItem } from "../../../core/domain.ts";
import { momentumBaselineWindows } from "../../../core/momentum.ts";
import { D1Repository } from "../src/repository.ts";

function openMigratedDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  return db;
}

interface RunStatement {
  run(): Promise<unknown>;
}

function asD1(db: DatabaseSync): D1Database {
  const wrap = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => db.prepare(sql).run(...params),
  });
  return {
    prepare: (sql: string) => wrap(sql),
    batch: async (statements: RunStatement[]) => {
      const results: unknown[] = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  } as unknown as D1Database;
}

function item(overrides: Partial<FeedItem>): FeedItem {
  return {
    source: "github",
    externalId: "acme/tool",
    title: "acme/tool",
    url: "https://github.com/acme/tool",
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

const T0 = "2026-12-01T12:00:00.000Z";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe("D1Repository momentum stats", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("records one observation per tracked item on save", async () => {
    await repo.saveSnapshot(
      "github",
      T0,
      [item({ metadata: { total_stars: 2142 } })],
      new Map(),
    );

    const rows = db
      .prepare(
        `SELECT source, external_id, observed_at, value FROM item_stats`,
      )
      .all() as Array<{
      source: string;
      external_id: string;
      observed_at: string;
      value: number;
    }>;
    expect(rows).toEqual([
      {
        source: "github",
        external_id: "acme/tool",
        observed_at: T0,
        value: 2142,
      },
    ]);
  });

  it("records Hacker News points and skips sources without a tracked value", async () => {
    await repo.saveSnapshot(
      "hackernews",
      T0,
      [item({ source: "hackernews", externalId: "123", score: 120 })],
      new Map(),
    );
    await repo.saveSnapshot(
      "huggingface",
      T0,
      [
        item({
          source: "huggingface",
          externalId: "2401.00001",
          score: 7,
          metadata: {},
        }),
      ],
      new Map(),
    );

    const rows = db
      .prepare(`SELECT external_id, value FROM item_stats ORDER BY external_id`)
      .all() as Array<{ external_id: string; value: number }>;
    expect(rows).toEqual([{ external_id: "123", value: 120 }]);
  });

  it("returns only requested ids inside the baseline windows", async () => {
    const insert = db.prepare(
      `INSERT INTO item_stats (source, external_id, observed_at, value) VALUES (?, ?, ?, ?)`,
    );
    const at = (hoursAgo: number) =>
      new Date(Date.parse(T0) - hoursAgo * HOUR_MS).toISOString();
    insert.run("github", "acme/tool", at(26), 1100); // 24h baseline
    insert.run("github", "acme/tool", at(30), 1000); // between windows
    insert.run("github", "acme/tool", at(24 * 7 + 2), 800); // 7d baseline
    insert.run("github", "acme/tool", at(24 * 7 + 5), 700); // too old
    insert.run("github", "other/repo", at(26), 50);

    const history = await repo.listItemStatHistory(
      "github",
      ["acme/tool"],
      momentumBaselineWindows(T0),
    );

    expect(history.get("acme/tool")).toEqual([
      { observedAt: at(24 * 7 + 2), value: 800 },
      { observedAt: at(26), value: 1100 },
    ]);
    expect(history.has("other/repo")).toBe(false);
  });

  it("prunes observations older than the momentum window on save", async () => {
    const stale = new Date(Date.parse(T0) - 9 * DAY_MS).toISOString();
    db.prepare(
      `INSERT INTO item_stats (source, external_id, observed_at, value) VALUES (?, ?, ?, ?)`,
    ).run("github", "acme/tool", stale, 1000);

    await repo.saveSnapshot(
      "github",
      T0,
      [item({ metadata: { total_stars: 2142 } })],
      new Map(),
    );

    const rows = db
      .prepare(`SELECT observed_at FROM item_stats ORDER BY observed_at`)
      .all() as Array<{ observed_at: string }>;
    expect(rows.map((row) => row.observed_at)).toEqual([T0]);
  });
});
