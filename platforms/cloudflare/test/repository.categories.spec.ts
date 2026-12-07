// D1Repository.listCategories and the enabled-source category registry,
// exercised against the real migrations with Node's built-in SQLite.

import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Source } from "../../../core/sources/index.ts";
import { D1Repository } from "../src/repository.ts";
import { buildCategoryRegistry } from "../src/registry.ts";

function asD1(db: DatabaseSync): D1Database {
  const make = (sql: string, params: unknown[]) => ({
    bind: (...next: unknown[]) => make(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => {
      const result = db.prepare(sql).run(...params);
      return { meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: Array<{ run(): Promise<unknown> }>) =>
      Promise.all(statements.map((statement) => statement.run())),
  } as unknown as D1Database;
}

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

describe("D1Repository categories", () => {
  let db: DatabaseSync;
  let repo: D1Repository;

  beforeEach(() => {
    db = openMigratedDb();
    repo = new D1Repository(asD1(db));
  });

  afterEach(() => {
    db.close();
  });

  it("returns the seeded categories in order with their sources grouped", async () => {
    await expect(repo.listCategories()).resolves.toEqual([
      { id: 1, name: "Technology", sortOrder: 0, sources: ["hackernews"] },
      {
        id: 2,
        name: "Software Engineering",
        sortOrder: 1,
        sources: ["github"],
      },
      {
        id: 3,
        name: "AI & Machine Learning",
        sortOrder: 2,
        sources: ["huggingface"],
      },
      { id: 4, name: "Startups & Industry", sortOrder: 3, sources: [] },
      { id: 5, name: "Cloud & Infrastructure", sortOrder: 4, sources: [] },
      { id: 6, name: "Data & Databases", sortOrder: 5, sources: [] },
      { id: 7, name: "Distributed Systems", sortOrder: 6, sources: [] },
      {
        id: 8,
        name: "Developer Tools & Open Source",
        sortOrder: 7,
        sources: ["github"],
      },
      { id: 9, name: "Frontend & Design", sortOrder: 8, sources: [] },
      { id: 10, name: "Systems & Performance", sortOrder: 9, sources: [] },
      {
        id: 11,
        name: "Engineering Leadership & Careers",
        sortOrder: 10,
        sources: [],
      },
      { id: 12, name: "Fintech & Payments", sortOrder: 11, sources: [] },
    ]);
  });

  it("orders categories by sort_order then id and sources by key", async () => {
    db.prepare(`INSERT INTO categories (name, sort_order) VALUES (?, ?)`).run(
      "Zeta",
      -1,
    );
    db.prepare(`INSERT INTO categories (name, sort_order) VALUES (?, ?)`).run(
      "Alpha",
      99,
    );
    db.prepare(
      `INSERT INTO category_sources (category_id, source) VALUES (?, ?)`,
    ).run(1, "feed:9");
    db.prepare(
      `INSERT INTO category_sources (category_id, source) VALUES (?, ?)`,
    ).run(1, "github");

    const categories = await repo.listCategories();

    expect(categories.map((category) => category.name)).toEqual([
      "Zeta",
      "Technology",
      "Software Engineering",
      "AI & Machine Learning",
      "Startups & Industry",
      "Cloud & Infrastructure",
      "Data & Databases",
      "Distributed Systems",
      "Developer Tools & Open Source",
      "Frontend & Design",
      "Systems & Performance",
      "Engineering Leadership & Careers",
      "Fintech & Payments",
      "Alpha",
    ]);
    expect(
      categories.find((category) => category.id === 1)?.sources,
    ).toEqual(["feed:9", "github", "hackernews"]);
    expect(
      categories.find((category) => category.name === "Zeta")?.sources,
    ).toEqual([]);
  });
});

describe("buildCategoryRegistry", () => {
  function source(key: string): Source {
    return {
      key: () => key,
      label: () => key,
      homepageUrl: () => "",
      fetch: async () => [],
    };
  }

  it("filters links to enabled sources and keeps categories that end up empty", () => {
    const registry = buildCategoryRegistry(
      [
        {
          id: 3,
          name: "AI & ML",
          sortOrder: 2,
          sources: ["huggingface", "feed:7"],
        },
        { id: 4, name: "Security", sortOrder: 3, sources: [] },
      ],
      [source("hackernews"), source("huggingface")],
    );

    expect(registry).toEqual([
      { id: 3, name: "AI & ML", sourceKeys: ["huggingface"] },
      { id: 4, name: "Security", sourceKeys: [] },
    ]);
  });

  it("preserves category order", () => {
    const registry = buildCategoryRegistry(
      [
        { id: 8, name: "First", sortOrder: 0, sources: ["github"] },
        { id: 2, name: "Second", sortOrder: 1, sources: ["hackernews"] },
      ],
      [source("github"), source("hackernews")],
    );

    expect(registry.map((category) => category.id)).toEqual([8, 2]);
  });
});
