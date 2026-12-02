import { describe, expect, it } from "vitest";
import type { FeedItem, ItemStatObservation } from "../domain.ts";
import {
  applyMomentumDeltas,
  computeMomentumDeltas,
  momentumBaselineWindows,
  momentumRankValue,
  momentumValue,
} from "../momentum.ts";

const NOW = "2026-12-02T12:00:00.000Z";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function observation(hoursAgo: number, value: number): ItemStatObservation {
  return {
    observedAt: new Date(Date.parse(NOW) - hoursAgo * HOUR_MS).toISOString(),
    value,
  };
}

function item(overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    source: "github",
    externalId: "acme/tool",
    title: "acme/tool",
    url: "https://github.com/acme/tool",
    metadata: {},
    sourceRank: 1,
    ...overrides,
  };
}

describe("computeMomentumDeltas", () => {
  it("uses the newest observation at or before each cutoff", () => {
    const deltas = computeMomentumDeltas(1200, [
      observation(24 * 8, 500), // outside the 7d window but still older
      observation(24 * 7 + 1, 800),
      observation(24 * 6, 900), // newer than the 7d cutoff: ignored
      observation(26, 1100),
      observation(2, 1190), // newer than the 24h cutoff: ignored
    ], NOW);

    expect(deltas.d24).toBe(100);
    expect(deltas.d7d).toBe(400);
    expect(deltas.velocity).toBe(100);
  });

  it("derives velocity from the 7d average when 24h history is missing", () => {
    const deltas = computeMomentumDeltas(1200, [
      observation(24 * 7 + 1, 500),
    ], NOW);

    expect(deltas.d24).toBeUndefined();
    expect(deltas.d7d).toBe(700);
    expect(deltas.velocity).toBe(100);
  });

  it("omits a window when its only observation is too far from the cutoff", () => {
    // Three days old: too old to describe 24h and too new to describe 7d.
    expect(computeMomentumDeltas(1200, [observation(24 * 3, 500)], NOW)).toEqual(
      {},
    );
  });

  it("omits windows without a qualifying baseline", () => {
    expect(
      computeMomentumDeltas(1200, [observation(5, 1100)], NOW),
    ).toEqual({});
    expect(computeMomentumDeltas(1200, [], NOW)).toEqual({});
  });

  it("ignores observations recorded after now", () => {
    const future: ItemStatObservation = {
      observedAt: new Date(Date.parse(NOW) + DAY_MS).toISOString(),
      value: 9999,
    };
    expect(computeMomentumDeltas(1200, [future], NOW)).toEqual({});
  });

  it("keeps negative deltas when stars or points were lost", () => {
    const deltas = computeMomentumDeltas(900, [observation(26, 1000)], NOW);
    expect(deltas.d24).toBe(-100);
    expect(deltas.velocity).toBe(-100);
  });

  it("rounds the 7d velocity to one decimal", () => {
    const deltas = computeMomentumDeltas(1100, [
      observation(24 * 7 + 1, 1000),
    ], NOW);
    expect(deltas.d24).toBeUndefined();
    expect(deltas.d7d).toBe(100);
    expect(deltas.velocity).toBe(14.3);
  });
});

describe("momentumBaselineWindows", () => {
  it("returns only the 24h and 7d baseline ranges", () => {
    expect(momentumBaselineWindows(NOW)).toEqual([
      { startIso: observation(27, 0).observedAt, endIso: observation(24, 0).observedAt },
      {
        startIso: observation(24 * 7 + 3, 0).observedAt,
        endIso: observation(24 * 7, 0).observedAt,
      },
    ]);
  });

  it("returns no windows for an invalid timestamp", () => {
    expect(momentumBaselineWindows("not-a-date")).toEqual([]);
  });
});

describe("momentumValue", () => {
  it("reads total stars for GitHub and points for Hacker News", () => {
    expect(momentumValue(item({ metadata: { total_stars: 42 } }))).toBe(42);
    expect(
      momentumValue(item({ source: "hackernews", score: 120 })),
    ).toBe(120);
  });

  it("returns undefined without a numeric value or for other sources", () => {
    expect(momentumValue(item())).toBeUndefined();
    expect(momentumValue(item({ source: "hackernews" }))).toBeUndefined();
    expect(
      momentumValue(item({ source: "huggingface", score: 7 })),
    ).toBeUndefined();
  });
});

describe("applyMomentumDeltas", () => {
  it("writes stars_24h, stars_7d, and star_velocity into GitHub metadata", () => {
    const githubItem = item({ metadata: { total_stars: 1200 } });

    const applied = applyMomentumDeltas(
      githubItem,
      [observation(26, 1100), observation(24 * 7 + 1, 800)],
      NOW,
    );

    expect(applied).toBe(true);
    expect(githubItem.metadata).toMatchObject({
      total_stars: 1200,
      stars_24h: 100,
      stars_7d: 400,
      star_velocity: 100,
    });
  });

  it("writes points_24h, points_7d, and points_velocity for Hacker News", () => {
    const story = item({ source: "hackernews", score: 120, metadata: {} });

    applyMomentumDeltas(story, [observation(26, 100)], NOW);

    expect(story.metadata).toMatchObject({
      points_24h: 20,
      points_velocity: 20,
    });
    expect(story.metadata.points_7d).toBeUndefined();
  });

  it("leaves metadata untouched without history or a tracked source", () => {
    const githubItem = item({ metadata: { total_stars: 1200 } });
    expect(applyMomentumDeltas(githubItem, [], NOW)).toBe(false);
    expect(githubItem.metadata).toEqual({ total_stars: 1200 });

    const paper = item({ source: "huggingface", score: 7, metadata: {} });
    expect(applyMomentumDeltas(paper, [observation(26, 1)], NOW)).toBe(false);
    expect(paper.metadata).toEqual({});
  });
});

describe("momentumRankValue", () => {
  it("reads the per-source velocity and defaults to zero", () => {
    expect(
      momentumRankValue(item({ metadata: { star_velocity: 42 } })),
    ).toBe(42);
    expect(
      momentumRankValue(
        item({ source: "hackernews", metadata: { points_velocity: 7 } }),
      ),
    ).toBe(7);
    expect(momentumRankValue(item({ metadata: {} }))).toBe(0);
    expect(
      momentumRankValue(item({ source: "huggingface", score: 99 })),
    ).toBe(0);
  });
});
