// Notification caches only need a value that changes when a briefing is
// added. The highest digest id is a one-row lookup; COUNT(*) scanned the
// whole digests table on every dropdown poll and page request.

import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { D1Repository } from "../src/repository.ts";
import { asD1, openMigratedDb } from "./testD1.ts";

const T0 = "2026-12-01T12:00:00.000Z";

function insertDigest(db: DatabaseSync): void {
  db.prepare(`
    INSERT INTO digests (window_start, window_end, source_scope, body_json, model, created_at)
    VALUES (?, ?, 'all', '{"headline":"x","bullets":[]}', 'model', ?)
  `).run(T0, T0, T0);
}

describe("D1Repository.latestDigestId", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openMigratedDb();
  });

  afterEach(() => {
    db.close();
  });

  it("returns the highest digest id and 0 when there are none", async () => {
    const repo = new D1Repository(asD1(db));

    expect(await repo.latestDigestId()).toBe(0);

    insertDigest(db);
    insertDigest(db);
    expect(await repo.latestDigestId()).toBe(2);

    db.prepare(`DELETE FROM digests WHERE id = 2`).run();
    expect(await repo.latestDigestId()).toBe(1);
  });
});
