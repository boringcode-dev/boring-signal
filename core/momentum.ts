// Star and point velocity derived from signal's own refresh snapshots.
//
// Every successful refresh to D1 records one observation per item that has a
// numeric stat (GitHub `total_stars`, Hacker News `score`). The repository
// reads the observations around the 24h and 7d cutoffs before each save, and
// this module turns them into deltas and a per-day velocity. Using our own
// snapshots avoids GitHub's per-repository API fan-out and degrades to
// whatever history already exists whenever a refresh fails.

import type {
  CardMomentumView,
  FeedItem,
  ItemStatObservation,
} from "./domain.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/** How far before a cutoff a baseline may sit. Refreshes are hourly, so a
 * baseline normally lands within an hour of the cutoff; this absorbs a missed
 * run without relabeling an arbitrarily old observation as a 24h/7d delta. */
const BASELINE_TOLERANCE_MS = 3 * 60 * 60 * 1000;

/** The only observations computeMomentumDeltas can use: at or before each
 * cutoff, within the tolerance window. */
export interface MomentumBaselineWindow {
  startIso: string;
  endIso: string;
}

/**
 * The 24h and 7d baseline ranges, so the repository can read just those
 * slices instead of the whole 8-day observation window.
 */
export function momentumBaselineWindows(
  nowIso: string,
): MomentumBaselineWindow[] {
  const now = Date.parse(nowIso);
  if (Number.isNaN(now)) return [];
  const iso = (ms: number): string => new Date(ms).toISOString();
  return [
    {
      startIso: iso(now - DAY_MS - BASELINE_TOLERANCE_MS),
      endIso: iso(now - DAY_MS),
    },
    {
      startIso: iso(now - WEEK_MS - BASELINE_TOLERANCE_MS),
      endIso: iso(now - WEEK_MS),
    },
  ];
}

/** Observations older than this are pruned; the 7d window needs the extra
 * day so an hourly refresh never loses its 7-day baseline. */
export const MOMENTUM_HISTORY_WINDOW_MS = 8 * DAY_MS;

export interface MomentumDeltas {
  d24?: number;
  d7d?: number;
  /** Stars or points per day, using the 24h window when available and the
   * 7-day average otherwise. */
  velocity?: number;
}

/** The numeric value tracked for an item, or undefined for sources without
 * one. */
export function momentumValue(item: FeedItem): number | undefined {
  if (item.source === "github") {
    return metadataNumber(item.metadata, "total_stars");
  }
  if (item.source === "hackernews") {
    return typeof item.score === "number" && Number.isFinite(item.score)
      ? item.score
      : undefined;
  }
  return undefined;
}

/**
 * Deltas against the newest observation at or before each cutoff, so the
 * windows are at least 24h/7d even with hourly refresh jitter. A window with
 * no qualifying observation is omitted rather than guessed.
 */
export function computeMomentumDeltas(
  current: number,
  history: ReadonlyArray<ItemStatObservation>,
  nowIso: string,
): MomentumDeltas {
  const now = Date.parse(nowIso);
  if (Number.isNaN(now)) return {};
  const cutoff24 = now - DAY_MS;
  const cutoff7d = now - WEEK_MS;
  let baseline24: ItemStatObservation | undefined;
  let baseline7d: ItemStatObservation | undefined;
  let baseline24At = Number.NEGATIVE_INFINITY;
  let baseline7dAt = Number.NEGATIVE_INFINITY;
  for (const observation of history) {
    const observedAt = Date.parse(observation.observedAt);
    if (Number.isNaN(observedAt) || observedAt > now) continue;
    const within24 =
      observedAt <= cutoff24 &&
      observedAt >= cutoff24 - BASELINE_TOLERANCE_MS;
    if (within24 && observedAt > baseline24At) {
      baseline24 = observation;
      baseline24At = observedAt;
    }
    const within7d =
      observedAt <= cutoff7d &&
      observedAt >= cutoff7d - BASELINE_TOLERANCE_MS;
    if (within7d && observedAt > baseline7dAt) {
      baseline7d = observation;
      baseline7dAt = observedAt;
    }
  }

  const deltas: MomentumDeltas = {};
  if (baseline24) deltas.d24 = current - baseline24.value;
  if (baseline7d) deltas.d7d = current - baseline7d.value;
  if (deltas.d24 !== undefined) {
    deltas.velocity = deltas.d24;
  } else if (deltas.d7d !== undefined) {
    deltas.velocity = roundToOneDecimal(deltas.d7d / 7);
  }
  return deltas;
}

/**
 * Writes the source's delta fields into the item's metadata in place. Returns
 * false when the source has no tracked value or the item has no history.
 */
export function applyMomentumDeltas(
  item: FeedItem,
  history: ReadonlyArray<ItemStatObservation>,
  nowIso: string,
): boolean {
  const current = momentumValue(item);
  if (current === undefined) return false;
  const deltas = computeMomentumDeltas(current, history, nowIso);
  const fields = deltaFieldNames(item.source);
  if (!fields) return false;
  if (deltas.d24 !== undefined) item.metadata[fields.d24] = deltas.d24;
  if (deltas.d7d !== undefined) item.metadata[fields.d7d] = deltas.d7d;
  if (deltas.velocity !== undefined) {
    item.metadata[fields.velocity] = deltas.velocity;
  }
  return deltas.velocity !== undefined;
}

/** Numeric ordering key for the Momentum feed sort. Items with no velocity
 * rank with 0 and fall back to the date order, matching the SQL expression in
 * platforms/cloudflare/src/repository.ts. */
export function momentumRankValue(item: FeedItem): number {
  if (item.source === "github") {
    return metadataNumber(item.metadata, "star_velocity") ?? 0;
  }
  if (item.source === "hackernews") {
    return metadataNumber(item.metadata, "points_velocity") ?? 0;
  }
  return 0;
}

/** GitHub deltas for the card badge; other sources render no badge. */
export function cardMomentum(item: FeedItem): CardMomentumView | undefined {
  if (item.source !== "github") return undefined;
  const d24 = metadataNumber(item.metadata, "stars_24h");
  const d7d = metadataNumber(item.metadata, "stars_7d");
  if (d24 === undefined && d7d === undefined) return undefined;
  return {
    ...(d24 !== undefined ? { d24 } : {}),
    ...(d7d !== undefined ? { d7d } : {}),
  };
}

function deltaFieldNames(
  source: string,
): { d24: string; d7d: string; velocity: string } | undefined {
  switch (source) {
    case "github":
      return {
        d24: "stars_24h",
        d7d: "stars_7d",
        velocity: "star_velocity",
      };
    case "hackernews":
      return {
        d24: "points_24h",
        d7d: "points_7d",
        velocity: "points_velocity",
      };
    default:
      return undefined;
  }
}

function metadataNumber(
  metadata: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = metadata[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}
