import { describe, expect, it } from "vitest";
import { build } from "../../../core/sources/index.ts";
import { FakeFeedRepository } from "../../../core/test/fakeFeedRepository.ts";
import { handleMcpRequest, isAllowedOrigin } from "../src/mcp.ts";
import type { RateLimitCache } from "../src/rateLimit.ts";

function memoryCache(): RateLimitCache {
  const entries = new Map<string, string>();
  return {
    async match(request: Request): Promise<Response | null> {
      const body = entries.get(request.url);
      return body === undefined ? null : new Response(body);
    },
    async put(request: Request, response: Response): Promise<void> {
      entries.set(request.url, await response.text());
    },
  };
}

function options() {
  return {
    repo: new FakeFeedRepository(),
    sources: build(),
    version: "test",
    cache: memoryCache(),
  };
}

function post(
  body: string,
  headers: Record<string, string> = {},
): Request {
  return new Request("https://signal.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
}

const PING = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });

describe("isAllowedOrigin", () => {
  it("allows the deployment's own origin and localhost development", () => {
    expect(isAllowedOrigin("https://signal.example", "https://signal.example"))
      .toBe(true);
    expect(isAllowedOrigin("http://localhost:6274", "https://signal.example"))
      .toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:8788", "https://signal.example"))
      .toBe(true);
    expect(isAllowedOrigin("http://[::1]:8788", "https://signal.example")).toBe(
      true,
    );
  });

  it("rejects other origins, null, and malformed values", () => {
    expect(isAllowedOrigin("https://evil.example", "https://signal.example"))
      .toBe(false);
    expect(isAllowedOrigin("null", "https://signal.example")).toBe(false);
    expect(isAllowedOrigin("not a url", "https://signal.example")).toBe(false);
    expect(isAllowedOrigin("ftp://localhost", "https://signal.example")).toBe(
      false,
    );
  });
});

describe("handleMcpRequest", () => {
  it("handles a legacy initialize without an Origin header", async () => {
    const response = await handleMcpRequest(
      post(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        }),
      ),
      options(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await response.json()) as {
      result: { protocolVersion: string };
    };
    expect(body.result.protocolVersion).toBe("2025-06-18");
  });

  it("echoes an allowed Origin and rejects a foreign one", async () => {
    const allowed = await handleMcpRequest(
      post(PING, { Origin: "https://signal.example" }),
      options(),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "https://signal.example",
    );
    expect(allowed.headers.get("vary")).toBe("Origin");

    const localhost = await handleMcpRequest(
      post(PING, { Origin: "http://localhost:6274" }),
      options(),
    );
    expect(localhost.status).toBe(200);
    expect(localhost.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:6274",
    );

    const foreign = await handleMcpRequest(
      post(PING, { Origin: "https://evil.example" }),
      options(),
    );
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await foreign.json()) as { error: { message: string } };
    expect(body.error.message).toBe("origin not allowed");
  });

  it("answers OPTIONS with the CORS preflight headers", async () => {
    const response = await handleMcpRequest(
      new Request("https://signal.example/mcp", {
        method: "OPTIONS",
        headers: { Origin: "https://signal.example" },
      }),
      options(),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://signal.example",
    );
    expect(response.headers.get("access-control-allow-methods")).toContain(
      "POST",
    );
    expect(response.headers.get("access-control-allow-headers")).toContain(
      "MCP-Protocol-Version",
    );
  });

  it("rejects GET and DELETE with 405", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await handleMcpRequest(
        new Request("https://signal.example/mcp", { method }),
        options(),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  it("passes modern header/body mismatches through to a 400", async () => {
    const response = await handleMcpRequest(
      post(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          },
        }),
        {
          "MCP-Protocol-Version": "2025-06-18",
          "Mcp-Method": "tools/list",
        },
      ),
      options(),
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: number } };
    expect(body.error.code).toBe(-32020);
  });

  it("rate-limits after 60 requests per minute", async () => {
    const shared = options();
    for (let index = 0; index < 60; index += 1) {
      const response = await handleMcpRequest(post(PING), shared);
      expect(response.status).toBe(200);
    }

    const blocked = await handleMcpRequest(post(PING), shared);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    const body = (await blocked.json()) as { reason: string };
    expect(body.reason).toBe("rate_limited");
  });

  it("rejects oversized bodies", async () => {
    const response = await handleMcpRequest(
      post("x".repeat(64 * 1024 + 1)),
      options(),
    );

    expect(response.status).toBe(413);
  });
});
