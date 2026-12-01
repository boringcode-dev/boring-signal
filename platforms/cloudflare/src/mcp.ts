// HTTP transport for the read-only MCP endpoint. Protocol logic lives in
// core/mcp.ts; this module owns Worker-side concerns only: method handling,
// Origin validation/CORS, body size, and rate limiting.

import {
  handleMcpPost,
  type McpTransportHints,
} from "../../../core/mcp.ts";
import type { FeedRepository } from "../../../core/ports.ts";
import type { Source } from "../../../core/sources/index.ts";
import {
  MCP_RATE_LIMIT_PER_MINUTE,
  requestClientIp,
  takeRateLimit,
  type RateLimitCache,
} from "./rateLimit.ts";

// MCP requests are small JSON-RPC messages; a larger body is only an
// attempt to burn CPU on parsing.
const MAX_BODY_CHARS = 64 * 1024;
const CORS_ALLOW_HEADERS =
  "Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID, Authorization";

export interface McpEndpointOptions {
  repo: FeedRepository;
  sources: Source[];
  /** Reported as the MCP serverInfo.version. */
  version: string;
  /** Test seam; defaults to caches.default. */
  cache?: RateLimitCache;
  /** Test seam; defaults to Date.now. */
  now?: () => Date;
}

export async function handleMcpRequest(
  request: Request,
  options: McpEndpointOptions,
): Promise<Response> {
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");

  // MCP's Streamable HTTP transport requires Origin validation to prevent
  // DNS rebinding. Native MCP clients send no Origin; browser clients are
  // limited to this deployment's own origin and localhost development.
  if (origin !== null && !isAllowedOrigin(origin, requestOrigin)) {
    return jsonResponse(
      403,
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "origin not allowed" },
      },
      { Vary: "Origin" },
    );
  }

  const cors = corsHeaders(origin, requestOrigin);
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "Access-Control-Max-Age": "86400",
        "Cache-Control": "no-store",
      },
    });
  }
  if (request.method !== "POST") {
    return new Response("method not allowed", {
      status: 405,
      headers: { ...cors, Allow: "POST" },
    });
  }

  const cache = options.cache ?? caches.default;
  if (
    !(await takeRateLimit(cache, requestClientIp(request), {
      namespace: "mcp",
      limit: MCP_RATE_LIMIT_PER_MINUTE,
    }))
  ) {
    console.warn(JSON.stringify({ event: "mcp_rate_limited" }));
    return Response.json(
      { error: "too many MCP requests", reason: "rate_limited" },
      {
        status: 429,
        headers: {
          ...cors,
          "Cache-Control": "no-store",
          "Retry-After": "60",
        },
      },
    );
  }

  const body = await request.text();
  if (body.length > MAX_BODY_CHARS) {
    return jsonResponse(
      413,
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "request body too large" },
      },
      cors,
    );
  }

  const hints: McpTransportHints = {
    protocolVersion:
      request.headers.get("mcp-protocol-version") ?? undefined,
    method: request.headers.get("mcp-method") ?? undefined,
    name: request.headers.get("mcp-name") ?? undefined,
  };
  const outcome = await handleMcpPost(
    body,
    {
      repo: options.repo,
      sources: options.sources,
      serverVersion: options.version,
      now: options.now,
    },
    hints,
  );

  if (outcome.body === null) {
    return new Response(null, {
      status: outcome.status,
      headers: { ...cors, "Cache-Control": "no-store" },
    });
  }
  return new Response(outcome.body, {
    status: outcome.status,
    headers: {
      ...cors,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * An Origin is allowed when it is this deployment's own origin or a
 * localhost development origin (which keeps browser-based MCP tools such as
 * the Inspector usable against `wrangler dev`). "null" and malformed values
 * are rejected.
 */
export function isAllowedOrigin(
  origin: string,
  requestOrigin: string,
): boolean {
  const value = origin.trim();
  if (value === "" || value === "null") return false;
  if (value === requestOrigin) return true;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return (
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

function corsHeaders(
  origin: string | null,
  requestOrigin: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    Vary: "Origin",
  };
  if (origin !== null && isAllowedOrigin(origin, requestOrigin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(
  status: number,
  payload: unknown,
  headers: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
