// Security headers for Worker-generated responses.
//
// Static assets get the equivalent non-CSP headers from
// web-static/_headers; the assets binding never sees the SSR HTML, so the
// document policy is built here. Keep the two files in sync when adding a
// header that should apply to both.
//
// CSP shape:
// - script-src is hash-locked to the exact bytes of the inlined
//   theme-init.js (computed at render time from the same string the template
//   emits) plus 'self' for app.js and the lazily loaded mermaid/purify
//   bundles.
// - style elements use a per-response nonce because Mermaid injects a
//   per-diagram <style> element at runtime; app.js copies the nonce onto the
//   SVG styles it inserts (see sanitizeMermaidSvg) and onto the temporary
//   style element Mermaid creates while rendering. style attributes stay
//   'unsafe-inline' because nonces do not cover attributes and Mermaid emits
//   style="" attributes inside its SVG.
// - img-src allows http: as well as https: because article previews load
//   images directly from the article's origin (and local dev may preview an
//   http-only article).
// - The nonce is embedded in the HTML and travels with the cached copy (the
//   Cache API keeps response headers), so an edge-cached page always serves
//   a CSP header that matches the nonce in its body.
//
// Trusted Types is deliberately report-only: Mermaid's bundled renderer and
// the DOMPurify copies it embeds still assign strings to innerHTML. The
// first-party sinks in app.js/notifications.js already route through the
// "signal" policy, so the reports identify remaining third-party work.
// See docs/RUNBOOK.md.

/** Headers that apply to every dynamic response; mirrored in _headers. */
const BASE_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  [
    "Permissions-Policy",
    [
      "accelerometer=()",
      "camera=()",
      "display-capture=()",
      "geolocation=()",
      "gyroscope=()",
      "magnetometer=()",
      "microphone=()",
      "midi=()",
      "payment=()",
      "publickey-credentials-get=()",
      "screen-wake-lock=()",
      "serial=()",
      "usb=()",
      "xr-spatial-tracking=()",
    ].join(", "),
  ],
  ["Cross-Origin-Opener-Policy", "same-origin"],
];

/** `Response` statuses that must be constructed with a null body. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export interface ContentSecurityPolicyOptions {
  /** Per-response nonce, also embedded in the HTML. */
  nonce: string;
  /** Base64 SHA-256 digests of inline script text (without the sha256- prefix). */
  scriptHashes: string[];
}

/**
 * The document policy. `style-src` keeps the nonce as the fallback for
 * browsers without style-src-elem; `style-src-elem` is the effective
 * restriction in current browsers.
 */
export function buildContentSecurityPolicy(
  options: ContentSecurityPolicyOptions,
): string {
  const scriptSources = [
    "'self'",
    ...options.scriptHashes.map((hash) => `'sha256-${hash}'`),
  ];
  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src 'self' 'nonce-${options.nonce}'`,
    `style-src-elem 'self' 'nonce-${options.nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: https: http:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Trusted Types policy names created by first-party code and DOMPurify. */
export function buildTrustedTypesCsp(): string {
  return [
    "require-trusted-types-for 'script'",
    "trusted-types signal signal-notifications dompurify 'allow-duplicates'",
  ].join("; ");
}

export interface CspHeaderOptions {
  /** True while the main policy is report-only (SIGNAL_CSP_REPORT_ONLY). */
  reportOnly: boolean;
  /** True to emit the separate Trusted Types report-only policy. */
  trustedTypesReportOnly?: boolean;
}

/**
 * Adds the CSP headers to `headers`. Multiple report-only policies are
 * valid; each is evaluated for violations independently.
 */
export function applyCspHeaders(
  headers: Headers,
  contentSecurityPolicy: string,
  options: CspHeaderOptions,
): void {
  if (options.reportOnly) {
    headers.set(
      "Content-Security-Policy-Report-Only",
      contentSecurityPolicy,
    );
  } else {
    headers.set("Content-Security-Policy", contentSecurityPolicy);
  }
  if (options.trustedTypesReportOnly === true) {
    headers.append(
      "Content-Security-Policy-Report-Only",
      buildTrustedTypesCsp(),
    );
  }
}

/** Base security headers shared by dynamic responses and _headers entries. */
export function applyBaseSecurityHeaders(headers: Headers): void {
  for (const [name, value] of BASE_SECURITY_HEADERS) {
    headers.set(name, value);
  }
}

/**
 * Returns a copy of `response` with the base security headers applied.
 * Content-Type, Cache-Control, CORS, and CSP headers set by the route handler
 * are preserved. Null-body statuses are rebuilt with a null body because the
 * Response constructor rejects a body for them.
 */
export function withBaseSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  applyBaseSecurityHeaders(headers);
  const body = NULL_BODY_STATUSES.has(response.status) ? null : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** SHA-256 of the exact emitted text, base64-encoded for a CSP hash source. */
export async function sha256Base64(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** A fresh nonce for one HTML render. */
export function generateCspNonce(): string {
  return crypto.randomUUID();
}

/**
 * Reads a boolean var. Unset or unrecognized values use `fallback`, so a
 * typo can never silently turn enforcement on (or off).
 */
export function booleanFlag(
  value: string | undefined,
  fallback: boolean,
): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "") return fallback;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  return fallback;
}
