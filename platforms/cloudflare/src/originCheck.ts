// Same-origin guard for unauthenticated feed mutations (issue #39). Feed
// management is deliberately open to non-browser clients on this
// single-user instance (like POST /api/refresh); this only prevents a
// third-party web page from changing the instance's feeds through a
// visitor's browser. Browsers send Origin on cross-origin writes;
// non-browser clients omit it.

export function isSameOriginWrite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}
