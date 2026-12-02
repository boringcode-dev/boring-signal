// Logs source-health state transitions once, from the scheduled handler.
// The derived state is persisted in sync_state.health_state, so a source that
// stays in the same state costs neither a log line nor an extra D1 write on
// the next hourly tick. Alert-level events additionally require N consecutive
// failures (SIGNAL_HEALTH_FAILURE_ALERT_THRESHOLD); actual alert delivery is a
// Cloudflare Logs/Logpush rule documented in docs/RUNBOOK.md.

import type {
  RefreshOutcome,
  SourceErrorKind,
  SourceHealthState,
  SyncState,
} from "../../../core/domain.ts";
import {
  buildSourceHealthReport,
  classifySourceError,
  evaluateSourceHealthEvents,
  type SourceHealthTransition,
} from "../../../core/health.ts";
import type { Source } from "../../../core/sources/index.ts";
import type { Config } from "./config.ts";

export interface RefreshFailureWriter {
  recordFailure(
    source: string,
    attemptedAtIso: string,
    message: string,
    errorKind?: SourceErrorKind,
  ): Promise<void>;
}

/**
 * A fan-out outcome can fail before the internal invocation runs (the SELF
 * binding errors, or the route returns non-2xx), in which case nothing wrote
 * `sync_state` and the source would keep looking healthy. Record those
 * failures here. Outcomes the internal invocation already recorded are left
 * alone: their `last_attempt_at` is at or after the timestamp captured just
 * before the fan-out, and re-recording would double-count the failure.
 *
 * Returns the number of failures recorded; callers re-read `sync_state` when
 * it is non-zero.
 */
export async function recordUnrecordedRefreshFailures(options: {
  outcomes: ReadonlyArray<RefreshOutcome>;
  afterStates: Readonly<Record<string, SyncState>>;
  attemptedAtIso: string;
  repo: RefreshFailureWriter;
}): Promise<number> {
  const { outcomes, afterStates, attemptedAtIso, repo } = options;
  let recorded = 0;
  for (const outcome of outcomes) {
    if (outcome.ok) continue;
    const lastAttemptAt = afterStates[outcome.source]?.lastAttemptAt ?? "";
    if (lastAttemptAt >= attemptedAtIso) continue;
    const message = (outcome.error ?? "").trim() || "refresh failed";
    try {
      await repo.recordFailure(
        outcome.source,
        attemptedAtIso,
        message,
        classifySourceError(message),
      );
      recorded += 1;
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "source_health_failure_record_failed",
          source: outcome.source,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
  return recorded;
}

export interface SourceHealthStateWriter {
  saveSourceHealthStates(
    states: ReadonlyArray<{
      source: string;
      healthState: SourceHealthState;
    }>,
  ): Promise<void>;
}

export interface SourceHealthTransitionOptions {
  sources: Source[];
  /** Source states read before the cron fan-out: carries the previously
   * persisted health_state and failure counter. */
  beforeStates: Readonly<Record<string, SyncState>>;
  /** Source states read after the cron fan-out. */
  afterStates: Readonly<Record<string, SyncState>>;
  config: Config;
  nowMs: number;
  repo: SourceHealthStateWriter;
}

function transitionLog(
  event: string,
  transition: SourceHealthTransition,
): Record<string, unknown> {
  return {
    event,
    source: transition.source,
    from: transition.from,
    to: transition.to,
    stale: transition.stale,
    consecutive_failures: transition.consecutiveFailures,
    max_staleness_ms: transition.maxStalenessMs,
    last_success_at: transition.lastSuccessAt ?? null,
    last_attempt_at: transition.lastAttemptAt ?? null,
    last_error_kind: transition.lastErrorKind ?? null,
    // The stored message is already capped at 500 characters and sanitized by
    // the source adapters; cap it again to keep log lines compact.
    last_error: transition.lastError?.slice(0, 200) ?? null,
  };
}

/**
 * Best effort: health logging must never fail the refresh cron. A failed
 * write of the persisted state only means the next tick may log the same
 * transition again, so it is warned, not thrown.
 */
export async function recordSourceHealthTransitions(
  options: SourceHealthTransitionOptions,
): Promise<void> {
  const { sources, beforeStates, afterStates, config, nowMs, repo } = options;
  try {
    const current = buildSourceHealthReport(
      sources.map((source) => ({ key: source.key(), label: source.label() })),
      afterStates,
      nowMs,
      { maxStalenessMs: config.sourceMaxStalenessMs },
    );
    const { transitions, alerts } = evaluateSourceHealthEvents(
      beforeStates,
      current,
      config.healthFailureAlertThreshold,
    );
    for (const transition of transitions) {
      console.log(
        JSON.stringify(transitionLog("source_health_transition", transition)),
      );
    }
    for (const alert of alerts) {
      console.warn(JSON.stringify(transitionLog("source_health_alert", alert)));
    }
    if (transitions.length > 0) {
      await repo.saveSourceHealthStates(
        transitions.map((transition) => ({
          source: transition.source,
          healthState: transition.to,
        })),
      );
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "source_health_log_failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
