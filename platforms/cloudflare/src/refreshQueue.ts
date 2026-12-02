// Queue-backed per-source refresh. `scheduled()` publishes one message per
// source; the Worker's `queue()` handler feeds those batches through here.
// The rules that matter (message shape, retry vs. acknowledge, dead-letter
// routing, and when a cron run is complete) live in this module with no
// cloudflare:* imports so they can be unit-tested in Node. The actual Queue
// binding and refreshOne call are injected by platforms/cloudflare/src/index.ts.

import type { RefreshOutcome, SyncState } from "../../../core/domain.ts";
import type { Source } from "../../../core/sources/index.ts";

export const REFRESH_MESSAGE_VERSION = 1;
/** Deliveries per message, including the first. The last one dead-letters. */
export const REFRESH_MAX_ATTEMPTS = 3;
export const REFRESH_RETRY_DELAY_SECONDS = 30;
/** A lock held by a still-running refresh (the other refresh path) is
 * retried sooner than a genuine upstream failure. */
export const REFRESH_BUSY_RETRY_DELAY_SECONDS = 20;

export interface RefreshQueueMessage {
  version: typeof REFRESH_MESSAGE_VERSION;
  source: string;
  /** Epoch milliseconds of the cron tick that produced this message. */
  runId: number;
  /** True when the tick landed in the weekly prune window. */
  weekly: boolean;
}

export type RefreshAttempt =
  | { status: "refreshed"; outcome: RefreshOutcome }
  | { status: "busy" };

export type RefreshDisposition = "ack" | "retry" | "dead_letter";

export interface DeadLetterRefreshMessage {
  version: typeof REFRESH_MESSAGE_VERSION;
  reason:
    | "invalid_message"
    | "unknown_source"
    | "refresh_failed"
    | "refresh_busy";
  source: string | null;
  attempts: number;
  error?: string;
  failedAt: string;
  /** The original message body, kept verbatim for inspection. */
  message: unknown;
}

/**
 * Validates a queue body. Returns null for anything that is not a
 * version-1 refresh message naming one of the configured sources, so the
 * caller can dead-letter it instead of retrying a message that can never
 * become valid.
 */
export function parseRefreshQueueMessage(
  body: unknown,
  sourceKeys: readonly string[],
): RefreshQueueMessage | null {
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body)
  ) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (record.version !== REFRESH_MESSAGE_VERSION) return null;
  if (typeof record.source !== "string") return null;
  if (!sourceKeys.includes(record.source)) return null;
  if (
    typeof record.runId !== "number" ||
    !Number.isInteger(record.runId) ||
    record.runId <= 0
  ) {
    return null;
  }
  if (typeof record.weekly !== "boolean") return null;
  return {
    version: REFRESH_MESSAGE_VERSION,
    source: record.source,
    runId: record.runId,
    weekly: record.weekly,
  };
}

export interface EnqueueRefreshResult {
  ok: boolean;
  error?: string;
}

/**
 * Publishes the one-off refresh message used when a feed is added, so its
 * first fetch does not wait for the next cron tick. Reports a send failure
 * instead of throwing: the feed stays stored and the next hourly run
 * retries it, and the HTTP response can tell the client whether the
 * immediate refresh was scheduled.
 */
export async function enqueueSourceRefresh(
  send: (message: RefreshQueueMessage) => Promise<unknown>,
  source: string,
  nowMs: number = Date.now(),
): Promise<EnqueueRefreshResult> {
  try {
    await send({
      version: REFRESH_MESSAGE_VERSION,
      source,
      runId: nowMs,
      weekly: false,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/** A failed refresh is retried until the attempt budget is spent; the last
 * delivery is routed to the dead-letter queue by the caller. */
export function classifyRefreshResult(
  outcome: Pick<RefreshOutcome, "ok">,
  attempts: number,
  maxAttempts = REFRESH_MAX_ATTEMPTS,
): RefreshDisposition {
  if (outcome.ok) return "ack";
  return attempts >= maxAttempts ? "dead_letter" : "retry";
}

/** A lock held by the other refresh path is transient: retry the message
 * rather than failing the source. The attempt budget bounds a stuck lock. */
export function classifyBusyAttempt(
  attempts: number,
  maxAttempts = REFRESH_MAX_ATTEMPTS,
): RefreshDisposition {
  return attempts >= maxAttempts ? "dead_letter" : "retry";
}

/**
 * True once every source in the cron run has recorded an attempt at or after
 * `runId` (the scheduled tick). The consumer that observes completion starts
 * the maintenance Workflow, so prune/backfill/digest always run after the
 * run's refreshes instead of racing them.
 */
export function isRunComplete(
  states: Record<string, SyncState>,
  sourceKeys: readonly string[],
  runId: number,
): boolean {
  return sourceKeys.every((key) => {
    const state = states[key];
    // A source with no sync_state row at all cannot be waited on by its
    // attempt stamp: this is either a feed added after this run's messages
    // were published (nothing pending) or a fresh database whose first
    // messages are still in flight. Treating it as complete can start
    // maintenance slightly early in the fresh-database case, which is
    // preferable to a mid-run feed addition stalling the tick entirely.
    if (!state) return true;
    const attemptedMs = Date.parse(state.lastAttemptAt ?? "");
    return Number.isFinite(attemptedMs) && attemptedMs >= runId;
  });
}

/** Narrow structural view of the runtime Queue APIs, so tests can supply
 * fakes without importing the Workers runtime types. */
export interface QueueMessageLike {
  readonly body: unknown;
  readonly attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface QueueBatchLike {
  readonly messages: readonly QueueMessageLike[];
}

export interface RefreshQueueDeps {
  sources: readonly Source[];
  /** Runs one source behind the per-source refresh lock. */
  runRefresh(source: Source): Promise<RefreshAttempt>;
  sendToDeadLetter(entry: DeadLetterRefreshMessage): Promise<void>;
  /** Called when a message settles; the implementation starts the
   * maintenance Workflow once `isRunComplete` is true. */
  onRunComplete?(message: RefreshQueueMessage): Promise<void>;
}

/**
 * Processes one consumer batch. Configured with `max_batch_size = 1`, so in
 * production each invocation handles exactly one source and gets its own CPU
 * budget; the loop keeps per-message fault isolation if a batch is ever
 * larger.
 */
export async function processRefreshBatch(
  batch: QueueBatchLike,
  deps: RefreshQueueDeps,
): Promise<void> {
  const sourceKeys = deps.sources.map((source) => source.key());

  for (const message of batch.messages) {
    const parsed = parseRefreshQueueMessage(message.body, sourceKeys);
    if (!parsed) {
      const source =
        typeof message.body === "object" &&
        message.body !== null &&
        typeof (message.body as { source?: unknown }).source === "string"
          ? (message.body as { source: string }).source
          : null;
      await deadLetterOrRetry(
        message,
        {
          version: REFRESH_MESSAGE_VERSION,
          reason: "invalid_message",
          source,
          attempts: message.attempts,
          failedAt: new Date().toISOString(),
          message: message.body,
        },
        deps.sendToDeadLetter,
      );
      continue;
    }

    const source = deps.sources.find(
      (candidate) => candidate.key() === parsed.source,
    );
    if (!source) {
      // parseRefreshQueueMessage already checked membership; this only
      // narrows the type and guards a future source-list mismatch.
      await deadLetterOrRetry(
        message,
        {
          version: REFRESH_MESSAGE_VERSION,
          reason: "unknown_source",
          source: parsed.source,
          attempts: message.attempts,
          failedAt: new Date().toISOString(),
          message: message.body,
        },
        deps.sendToDeadLetter,
      );
      continue;
    }

    // Only a message that will not be delivered again can be the one that
    // settles the run; a retried source reports completion on the delivery
    // that finally succeeds or dead-letters.
    let terminal = false;

    try {
      const attempt = await deps.runRefresh(source);
      if (attempt.status === "busy") {
        if (classifyBusyAttempt(message.attempts) === "dead_letter") {
          terminal = await deadLetterOrRetry(
            message,
            {
              version: REFRESH_MESSAGE_VERSION,
              reason: "refresh_busy",
              source: parsed.source,
              attempts: message.attempts,
              error: "refresh lock still held by another invocation",
              failedAt: new Date().toISOString(),
              message: message.body,
            },
            deps.sendToDeadLetter,
          );
        } else {
          console.warn(
            JSON.stringify({
              event: "refresh_busy_retry",
              source: parsed.source,
              attempt: message.attempts,
            }),
          );
          message.retry({ delaySeconds: REFRESH_BUSY_RETRY_DELAY_SECONDS });
        }
      } else {
        const outcome = attempt.outcome;
        const disposition = classifyRefreshResult(outcome, message.attempts);
        if (disposition === "ack") {
          message.ack();
          terminal = true;
        } else if (disposition === "retry") {
          console.warn(
            JSON.stringify({
              event: "refresh_retry_scheduled",
              source: parsed.source,
              attempt: message.attempts,
              error: outcome.error ?? "",
            }),
          );
          message.retry({ delaySeconds: REFRESH_RETRY_DELAY_SECONDS });
        } else {
          terminal = await deadLetterOrRetry(
            message,
            {
              version: REFRESH_MESSAGE_VERSION,
              reason: "refresh_failed",
              source: parsed.source,
              attempts: message.attempts,
              ...(outcome.error ? { error: outcome.error } : {}),
              failedAt: new Date().toISOString(),
              message: message.body,
            },
            deps.sendToDeadLetter,
          );
        }
      }
    } catch (error) {
      // refreshOne handles its own failures; anything thrown here is an
      // infrastructure fault (D1, lock acquisition). Retry it and let the
      // attempt budget route a persistent fault to the dead-letter queue.
      const errorText = errorMessage(error);
      if (classifyBusyAttempt(message.attempts) === "dead_letter") {
        terminal = await deadLetterOrRetry(
          message,
          {
            version: REFRESH_MESSAGE_VERSION,
            reason: "refresh_failed",
            source: parsed.source,
            attempts: message.attempts,
            error: errorText,
            failedAt: new Date().toISOString(),
            message: message.body,
          },
          deps.sendToDeadLetter,
        );
      } else {
        console.warn(
          JSON.stringify({
            event: "refresh_attempt_failed",
            source: parsed.source,
            attempt: message.attempts,
            error: errorText,
          }),
        );
        message.retry({ delaySeconds: REFRESH_RETRY_DELAY_SECONDS });
      }
    }

    if (terminal) {
      try {
        await deps.onRunComplete?.(parsed);
      } catch (error) {
        // Workflow creation is best-effort; the next hourly run retries the
        // maintenance on its own schedule.
        console.warn(
          JSON.stringify({
            event: "maintenance_trigger_failed",
            run_id: parsed.runId,
            error: errorMessage(error),
          }),
        );
      }
    }
  }
}

/** Returns true when the message is settled (dead-lettered and acked), false
 * when it had to stay in the retry loop because the DLQ write failed. */
async function deadLetterOrRetry(
  message: QueueMessageLike,
  entry: DeadLetterRefreshMessage,
  sendToDeadLetter: (entry: DeadLetterRefreshMessage) => Promise<void>,
): Promise<boolean> {
  try {
    await sendToDeadLetter(entry);
    console.warn(
      JSON.stringify({
        event: "refresh_dead_lettered",
        reason: entry.reason,
        source: entry.source,
        attempts: entry.attempts,
      }),
    );
    message.ack();
    return true;
  } catch (error) {
    // If the DLQ write itself fails, keep the message in the retry loop; the
    // consumer's configured dead_letter_queue is the final safety net.
    console.error(
      JSON.stringify({
        event: "refresh_dead_letter_failed",
        source: entry.source,
        error: errorMessage(error),
      }),
    );
    message.retry({ delaySeconds: REFRESH_RETRY_DELAY_SECONDS });
    return false;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
