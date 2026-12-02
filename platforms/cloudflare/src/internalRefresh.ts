// Helpers for the internal per-source refresh route (the SELF fan-out).
// Extracted so the secret gate and the source-key mapping are unit tested
// without booting the Worker.

/** True only when the request carries the configured refresh secret. An
 * unset or empty secret denies every request instead of accepting an empty
 * or literal "undefined" header. */
export function isInternalRefreshAuthorized(
  request: Request,
  secret: string | undefined,
): boolean {
  const provided = request.headers.get("X-Refresh-Secret");
  return typeof secret === "string" && secret !== "" && provided === secret;
}

/**
 * Maps the path after `/internal/refresh/` to a source key. The manual
 * fan-out uses raw keys (`hackernews`, `feed:12`), and the issue's
 * documented per-feed form (`feed/12`) resolves to the same `feed:12` key.
 * Returns null for an empty path.
 */
export function resolveInternalRefreshKey(raw: string): string | null {
  if (raw === "") return null;
  const feedPath = /^feed\/(\d+)$/.exec(raw);
  return feedPath ? `feed:${feedPath[1]}` : raw;
}
