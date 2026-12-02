// Best-effort WebSub publish notification. After a source refresh succeeds,
// the Worker asks the configured hub to re-poll the combined and per-source
// feeds. The ping is fire-and-forget through the request's ExecutionContext:
// it never blocks the refresh response and every failure is swallowed, so a
// slow or hostile hub cannot fail a refresh.
//
// Configuration:
//   SIGNAL_WEBSUB_HUB   — hub endpoint (https only). Unset = no advertising,
//                         no pings.
//   SIGNAL_PUBLIC_URL   — public origin used for the topic URLs in the ping,
//                         e.g. https://signal.boringcode.dev. Required for
//                         pings; the cron path has no request origin.

import { FEED_FORMATS, feedUrl } from "../../../core/feed.ts";
import type { Env } from "./env.d.ts";

const PING_TIMEOUT_MS = 5000;

/** Hub URL, or undefined when unset/invalid. Only https hubs are accepted so
 * a misconfigured plain-http URL is never advertised or pinged. */
export function webSubHubUrl(env: Env): string | undefined {
  const raw = env.SIGNAL_WEBSUB_HUB?.trim() ?? "";
  if (raw === "") return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Public origin for ping topics, or undefined when unset/invalid. */
export function webSubPublicUrl(env: Env): string | undefined {
  const raw = env.SIGNAL_PUBLIC_URL?.trim() ?? "";
  if (raw === "") return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/** Combined feeds first, then the refreshed source's own variants. */
export function webSubTopics(
  publicBaseUrl: string,
  sourceKey: string,
): string[] {
  const topics = FEED_FORMATS.map((format) => feedUrl(publicBaseUrl, format));
  for (const format of FEED_FORMATS) {
    topics.push(feedUrl(publicBaseUrl, format, sourceKey));
  }
  return topics;
}

/**
 * POSTs a WebSub publish notification to the configured hub. Returns true on
 * a 2xx, false for any other outcome; never throws and never logs the hub URL
 * or any credential-bearing part of it.
 */
export async function pingWebSubHub(
  env: Env,
  sourceKey: string,
): Promise<boolean> {
  const hub = webSubHubUrl(env);
  const base = webSubPublicUrl(env);
  if (!hub || !base) return false;

  const body = new URLSearchParams();
  body.set("hub.mode", "publish");
  for (const topic of webSubTopics(base, sourceKey)) {
    body.append("hub.url", topic);
  }

  try {
    const response = await fetch(hub, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) {
      console.warn(
        JSON.stringify({
          event: "websub_ping_failed",
          source: sourceKey,
          status: response.status,
        }),
      );
      return false;
    }
    return true;
  } catch {
    console.warn(
      JSON.stringify({
        event: "websub_ping_failed",
        source: sourceKey,
        reason: "network",
      }),
    );
    return false;
  }
}

export interface DeferredContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** Queues a best-effort ping after the response is produced. With no
 * ExecutionContext (unit tests), the ping is still started but not awaited;
 * pingWebSubHub never rejects, so this cannot surface as an unhandled
 * rejection. */
export function scheduleWebSubPing(
  env: Env,
  ctx: DeferredContext | undefined,
  sourceKey: string,
): void {
  if (!webSubHubUrl(env) || !webSubPublicUrl(env)) return;
  // pingWebSubHub already catches its own failures; the extra catch is a
  // belt-and-braces guarantee that nothing here can surface in the refresh.
  const task = pingWebSubHub(env, sourceKey).catch(() => false);
  if (ctx) {
    try {
      ctx.waitUntil(task);
      return;
    } catch {
      // Fall through to the detached call below.
    }
  }
  void task;
}
