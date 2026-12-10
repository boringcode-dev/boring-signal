// Read-only MCP (Model Context Protocol) server for signal.
//
// Pure request/response mapping: JSON-RPC framing, protocol negotiation,
// tool schemas, and tool execution. No I/O - the platform adapter supplies
// the repository, source list, clock, and version (see
// platforms/cloudflare/src/mcp.ts). Every tool answers from stored rows;
// none fetches an arbitrary URL.
//
// The endpoint is dual-era:
// - modern (2026-07-28): stateless per-request metadata in params._meta,
//   a mandatory server/discover RPC, and resultType on every result.
// - legacy (2025-11-25 and earlier): the initialize handshake.
// Detection is the presence of params._meta's protocolVersion: a modern
// client always sends it, a legacy client never does.

import type { FeedItem } from "./domain.ts";
import { itemKey } from "./personalize/rank.ts";
import type { FeedRepository } from "./ports.ts";
import { buildCards, cardsToJson, feedItems } from "./service.ts";
import type { Source } from "./sources/index.ts";

export const MCP_SERVER_NAME = "signal";

/** Per-request-metadata revisions this server implements. Requests naming
 * any other modern version get UnsupportedProtocolVersionError with this
 * list so the client can retry. */
export const MCP_MODERN_PROTOCOL_VERSIONS = ["2026-07-28"] as const;

/** Handshake-era revisions accepted by `initialize`. The tool surface uses
 * nothing version-specific, so they are served identically. */
export const MCP_LEGACY_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
export const MCP_DEFAULT_LEGACY_PROTOCOL_VERSION = "2025-11-25";

export const MCP_DEFAULT_SEARCH_LIMIT = 10;
export const MCP_MAX_SEARCH_LIMIT = 50;
export const MCP_MAX_QUERY_LENGTH = 200;

const MCP_TOOLS_TTL_MS = 300_000;
const MCP_DISCOVER_TTL_MS = 3_600_000;

export const MCP_INSTRUCTIONS =
  "Read-only feed of Hacker News, GitHub Trending, and Hugging Face Trending Papers. " +
  "Use search_items to find stored items, get_item to retrieve one by URL or item_key, " +
  "and list_sources to see coverage. Results use the same item shape as GET /api/items. " +
  "Only items already stored in the feed are available; arbitrary URLs are never fetched.";

export interface McpContext {
  repo: FeedRepository;
  sources: Source[];
  /** Reported as serverInfo.version. */
  serverVersion: string;
  /** Test seam; defaults to `new Date()`. */
  now?: () => Date;
}

/** Values of the standard modern-protocol HTTP headers, if the transport
 * supplied them. */
export interface McpTransportHints {
  protocolVersion?: string;
  method?: string;
  name?: string;
}

export interface McpHttpResult {
  status: number;
  /** Serialized JSON-RPC response; null for an accepted notification (202). */
  body: string | null;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export function listMcpTools(): McpToolDefinition[] {
  return [
    {
      name: "search_items",
      title: "Search feed items",
      description:
        "Search items already stored by signal (Hacker News, GitHub Trending, Hugging Face Trending Papers). " +
        "Case-insensitive multi-term match across title, summary, author, URL, and metadata. " +
        "An empty query lists the latest items. Returns the same envelope and item shape as GET /api/items, " +
        "with each item also carrying item_key.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            maxLength: MCP_MAX_QUERY_LENGTH,
            description: "Case-insensitive search terms; empty lists the latest items.",
          },
          source: {
            type: "string",
            enum: ["all", "hackernews", "github", "huggingface"],
            default: "all",
            description: "Restrict results to one source.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: MCP_MAX_SEARCH_LIMIT,
            default: MCP_DEFAULT_SEARCH_LIMIT,
            description: "Maximum number of items to return.",
          },
        },
        additionalProperties: false,
      },
      annotations: { ...READ_ONLY_ANNOTATIONS },
    },
    {
      name: "get_item",
      title: "Get a feed item",
      description:
        "Look up one stored item by URL or item_key. Only items already present in the feed can be retrieved; " +
        "arbitrary URLs are never fetched. item_key is the '<source> <external_id>' string returned by search_items.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Exact URL of a stored item.",
          },
          item_key: {
            type: "string",
            description:
              "Stable key '<source> <external_id>' from a search_items result.",
          },
        },
        anyOf: [{ required: ["url"] }, { required: ["item_key"] }],
        additionalProperties: false,
      },
      annotations: { ...READ_ONLY_ANNOTATIONS },
    },
    {
      name: "list_sources",
      title: "List feed sources",
      description:
        "List the sources this feed covers, with each source's current stored item count and last successful refresh.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: { ...READ_ONLY_ANNOTATIONS },
    },
  ];
}

/**
 * Parses and handles one HTTP POST body. Returns the HTTP status and the
 * serialized JSON-RPC response (or null for a notification). The transport
 * layer owns method/Origin/rate-limit checks and headers; this function owns
 * everything that depends on the JSON-RPC message itself.
 */
export async function handleMcpPost(
  bodyText: string,
  ctx: McpContext,
  hints: McpTransportHints = {},
): Promise<McpHttpResult> {
  let message: unknown;
  try {
    message = JSON.parse(bodyText);
  } catch {
    return errorResult(400, null, -32700, "Parse error");
  }
  if (!isRecord(message)) {
    return errorResult(
      400,
      null,
      -32600,
      "Invalid Request: expected a single JSON-RPC message (batch requests are not supported)",
    );
  }

  const id = readId(message);
  if (id.kind === "invalid") {
    return errorResult(
      400,
      null,
      -32600,
      "Invalid Request: id must be a string, number, or null",
    );
  }
  if (
    message.jsonrpc !== "2.0" ||
    typeof message.method !== "string" ||
    message.method === ""
  ) {
    return errorResult(
      400,
      id.kind === "id" ? id.value : null,
      -32600,
      "Invalid Request",
    );
  }

  const method = message.method;
  const params = message.params;
  const modernVersion = readModernVersion(params);
  const modern = modernVersion !== undefined;

  if (
    modern &&
    !(MCP_MODERN_PROTOCOL_VERSIONS as readonly string[]).includes(modernVersion)
  ) {
    return errorResult(
      400,
      id.kind === "id" ? id.value : null,
      -32022,
      "Unsupported protocol version",
      {
        supported: [...MCP_MODERN_PROTOCOL_VERSIONS],
        requested: modernVersion,
      },
    );
  }

  if (modern) {
    const mismatch = validateModernHeaders(method, params, modernVersion, hints);
    if (mismatch) {
      return errorResult(
        400,
        id.kind === "id" ? id.value : null,
        -32020,
        mismatch,
      );
    }
  }

  if (id.kind === "notification") {
    // Every notification (notably legacy notifications/initialized) is
    // accepted and gets no response body.
    return { status: 202, body: null };
  }

  const outcome = await dispatch(method, params, ctx, modern);
  if (outcome.error) {
    const response: JsonRpcResponse = {
      jsonrpc: "2.0",
      id: id.value,
      error: outcome.error,
    };
    return { status: outcome.status ?? 200, body: JSON.stringify(response) };
  }
  const response: JsonRpcResponse = {
    jsonrpc: "2.0",
    id: id.value,
    result: outcome.result,
  };
  return { status: 200, body: JSON.stringify(response) };
}

interface DispatchOutcome {
  result?: unknown;
  error?: JsonRpcErrorObject;
  /** HTTP status for protocol errors; defaults to 200. */
  status?: number;
}

async function dispatch(
  method: string,
  params: unknown,
  ctx: McpContext,
  modern: boolean,
): Promise<DispatchOutcome> {
  switch (method) {
    case "initialize":
      return { result: initializeResult(params, ctx) };
    case "server/discover":
      return { result: discoverResult(ctx) };
    case "tools/list":
      return {
        result: modern
          ? withServerInfo(ctx, {
              tools: listMcpTools(),
              ttlMs: MCP_TOOLS_TTL_MS,
              cacheScope: "public",
            })
          : { tools: listMcpTools() },
      };
    case "tools/call":
      return callTool(params, ctx, modern);
    case "ping":
      // Removed by 2026-07-28, but harmless to keep answering for legacy
      // clients and simple probes.
      return { result: {} };
    default:
      return {
        error: { code: -32601, message: `Method not found: ${method}` },
        status: modern ? 404 : 200,
      };
  }
}

function initializeResult(params: unknown, ctx: McpContext) {
  const requested =
    isRecord(params) && typeof params.protocolVersion === "string"
      ? params.protocolVersion
      : "";
  const protocolVersion = (
    MCP_LEGACY_PROTOCOL_VERSIONS as readonly string[]
  ).includes(requested)
    ? requested
    : MCP_DEFAULT_LEGACY_PROTOCOL_VERSION;
  return {
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: serverInfo(ctx),
    instructions: MCP_INSTRUCTIONS,
  };
}

function discoverResult(ctx: McpContext) {
  return withServerInfo(ctx, {
    supportedVersions: [...MCP_MODERN_PROTOCOL_VERSIONS],
    capabilities: { tools: {} },
    instructions: MCP_INSTRUCTIONS,
    ttlMs: MCP_DISCOVER_TTL_MS,
    cacheScope: "public",
  });
}

function withServerInfo(
  ctx: McpContext,
  result: Record<string, unknown>,
): Record<string, unknown> {
  return {
    resultType: "complete",
    ...result,
    _meta: { "io.modelcontextprotocol/serverInfo": serverInfo(ctx) },
  };
}

function serverInfo(ctx: McpContext) {
  return { name: MCP_SERVER_NAME, version: ctx.serverVersion };
}

type ToolOutcome =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

async function callTool(
  params: unknown,
  ctx: McpContext,
  modern: boolean,
): Promise<DispatchOutcome> {
  if (!isRecord(params) || typeof params.name !== "string") {
    return {
      error: { code: -32602, message: "Invalid params: params.name is required" },
    };
  }
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isRecord(args)) {
    return {
      error: {
        code: -32602,
        message: "Invalid params: arguments must be an object",
      },
    };
  }

  let outcome: ToolOutcome;
  switch (params.name) {
    case "search_items":
      outcome = await searchItems(args, ctx);
      break;
    case "get_item":
      outcome = await getItem(args, ctx);
      break;
    case "list_sources":
      outcome = await listSources(ctx);
      break;
    default:
      return {
        error: { code: -32602, message: `Unknown tool: ${params.name}` },
      };
  }

  const result = outcome.ok
    ? {
        content: [
          { type: "text", text: JSON.stringify(outcome.value, null, 2) },
        ],
        structuredContent: outcome.value,
      }
    : {
        content: [{ type: "text", text: outcome.error }],
        isError: true,
      };
  return { result: modern ? withServerInfo(ctx, result) : result };
}

async function searchItems(
  args: Record<string, unknown>,
  ctx: McpContext,
): Promise<ToolOutcome> {
  if (args.query !== undefined && typeof args.query !== "string") {
    return toolError("query must be a string");
  }
  const query = normalizeSearchQuery(
    typeof args.query === "string" ? args.query : "",
  );
  if (query.length > MCP_MAX_QUERY_LENGTH) {
    return toolError(
      `query must be at most ${MCP_MAX_QUERY_LENGTH} characters`,
    );
  }

  if (args.source !== undefined && typeof args.source !== "string") {
    return toolError("source must be a string");
  }
  const rawSource = typeof args.source === "string" ? args.source.trim() : "";
  const source = rawSource === "" ? "all" : rawSource;
  const validSources = ["all", ...ctx.sources.map((item) => item.key())];
  if (!validSources.includes(source)) {
    return toolError(
      `unknown source "${source}"; expected one of: ${validSources.join(", ")}`,
    );
  }

  let limit = MCP_DEFAULT_SEARCH_LIMIT;
  if (args.limit !== undefined) {
    if (
      typeof args.limit !== "number" ||
      !Number.isSafeInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > MCP_MAX_SEARCH_LIMIT
    ) {
      return toolError(
        `limit must be an integer between 1 and ${MCP_MAX_SEARCH_LIMIT}`,
      );
    }
    limit = args.limit;
  }

  const { items, hasNext } = await feedItems(
    ctx.repo,
    limit,
    0,
    source === "all" ? "" : source,
    [],
    query,
  );
  return {
    ok: true,
    value: {
      generated_at: nowIso(ctx),
      source,
      query,
      offset: 0,
      limit,
      has_next: hasNext,
      items: itemsToJson(items),
    },
  };
}

async function getItem(
  args: Record<string, unknown>,
  ctx: McpContext,
): Promise<ToolOutcome> {
  if (args.url !== undefined && typeof args.url !== "string") {
    return toolError("url must be a string");
  }
  if (args.item_key !== undefined && typeof args.item_key !== "string") {
    return toolError("item_key must be a string");
  }
  const url = typeof args.url === "string" ? args.url.trim() : "";
  const key = typeof args.item_key === "string" ? args.item_key.trim() : "";
  if ((url === "") === (key === "")) {
    return toolError("provide exactly one of url or item_key");
  }

  let item: FeedItem | null;
  if (url !== "") {
    item = await ctx.repo.findItemByUrl(url);
  } else {
    const parsed = parseItemKey(key, ctx.sources);
    if (!parsed) {
      return toolError(
        `item_key must be "<source> <external_id>" with source one of: ${ctx.sources
          .map((source) => source.key())
          .join(", ")}`,
      );
    }
    item = await ctx.repo.findItemByKey(parsed.source, parsed.externalId);
  }
  if (!item) {
    return toolError(
      "no stored item matches; only items currently in the feed are available (arbitrary URLs are never fetched)",
    );
  }

  const cards = cardsToJson(buildCards([item], 0));
  return {
    ok: true,
    value: { item: { item_key: itemKey(item), ...cards[0]! } },
  };
}

async function listSources(ctx: McpContext): Promise<ToolOutcome> {
  const states = await ctx.repo.listSourceStates();
  return {
    ok: true,
    value: {
      sources: ctx.sources.map((source) => {
        const state = states[source.key()];
        return {
          key: source.key(),
          label: source.label(),
          homepage_url: source.homepageUrl(),
          item_count: state?.itemCount ?? 0,
          last_success_at: state?.lastSuccessAt ?? null,
        };
      }),
    },
  };
}

function itemsToJson(items: FeedItem[]) {
  const cards = cardsToJson(buildCards(items, 0));
  return items.map((item, index) => ({
    item_key: itemKey(item),
    ...cards[index]!,
  }));
}

function parseItemKey(
  raw: string,
  sources: Source[],
): { source: string; externalId: string } | null {
  const space = raw.indexOf(" ");
  if (space <= 0 || space === raw.length - 1) return null;
  const source = raw.slice(0, space);
  const externalId = raw.slice(space + 1).trim();
  if (externalId === "") return null;
  if (!sources.some((candidate) => candidate.key() === source)) return null;
  return { source, externalId };
}

function toolError(message: string): ToolOutcome {
  return { ok: false, error: message };
}

function nowIso(ctx: McpContext): string {
  return (ctx.now ?? (() => new Date()))().toISOString();
}

/** Matches GET /api/items's normalization: trim and collapse whitespace. */
function normalizeSearchQuery(raw: string): string {
  return raw.trim().split(/\s+/).filter(Boolean).join(" ");
}

type ParsedId =
  | { kind: "notification" }
  | { kind: "id"; value: string | number | null }
  | { kind: "invalid" };

function readId(message: Record<string, unknown>): ParsedId {
  if (!("id" in message)) return { kind: "notification" };
  const raw = message.id;
  if (raw === null || typeof raw === "string" || typeof raw === "number") {
    return { kind: "id", value: raw };
  }
  return { kind: "invalid" };
}

/**
 * The modern protocol carries its version in params._meta; legacy requests
 * (including 2025-06-18 clients that only send the HTTP header) do not.
 */
function readModernVersion(params: unknown): string | undefined {
  if (!isRecord(params)) return undefined;
  const meta = params["_meta"];
  if (!isRecord(meta)) return undefined;
  const version = meta["io.modelcontextprotocol/protocolVersion"];
  return typeof version === "string" ? version : undefined;
}

/**
 * Rejects only header/body mismatches, which are the security-relevant case
 * (an intermediary must never act on a header that disagrees with the body).
 * Missing headers are accepted: they cannot disagree with the body, and
 * being lenient keeps simple curl probes and partially conforming clients
 * working.
 */
function validateModernHeaders(
  method: string,
  params: unknown,
  version: string,
  hints: McpTransportHints,
): string | null {
  if (
    hints.protocolVersion !== undefined &&
    hints.protocolVersion !== version
  ) {
    return `Header mismatch: MCP-Protocol-Version "${hints.protocolVersion}" does not match body protocol version "${version}"`;
  }
  if (hints.method !== undefined && hints.method !== method) {
    return `Header mismatch: Mcp-Method "${hints.method}" does not match body method "${method}"`;
  }
  if (method === "tools/call" && hints.name !== undefined) {
    const name =
      isRecord(params) && typeof params.name === "string"
        ? params.name
        : undefined;
    if (name !== undefined && hints.name !== name) {
      return `Header mismatch: Mcp-Name "${hints.name}" does not match body tool name "${name}"`;
    }
  }
  return null;
}

function errorResult(
  status: number,
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): McpHttpResult {
  const error: JsonRpcErrorObject = { code, message };
  if (data !== undefined) error.data = data;
  const response: JsonRpcResponse = { jsonrpc: "2.0", id, error };
  return { status, body: JSON.stringify(response) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
