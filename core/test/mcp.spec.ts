import { describe, expect, it } from "vitest";
import type {
  DigestRecord,
  FeedItem,
  FeedRecord,
  FeedSort,
  ItemStatObservation,
  SyncState,
} from "../domain.ts";
import {
  MCP_DEFAULT_LEGACY_PROTOCOL_VERSION,
  MCP_MODERN_PROTOCOL_VERSIONS,
  handleMcpPost,
  listMcpTools,
  type JsonRpcResponse,
  type McpContext,
  type McpTransportHints,
} from "../mcp.ts";
import type { FeedRepository } from "../ports.ts";
import { build } from "../sources/index.ts";
import {
  filterFeedItems,
  paginate,
  sortFeedItems,
} from "../sources/listInMemory.ts";

const NOW = new Date("2026-12-01T12:00:00.000Z");

const MODERN_META = {
  _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
};

function item(
  overrides: Partial<FeedItem> & Pick<FeedItem, "source" | "externalId">,
): FeedItem {
  return {
    title: `title ${overrides.externalId}`,
    url: `https://example.com/${overrides.source}/${overrides.externalId}`,
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

const ITEMS: FeedItem[] = [
  item({
    source: "hackernews",
    externalId: "101",
    title: "Rust async internals",
    url: "https://example.com/rust-async",
    score: 120,
    commentsUrl: "https://news.ycombinator.com/item?id=101",
    publishedAt: "2026-11-30T00:00:00.000Z",
    metadata: { comments_count: 42 },
    sourceRank: 1,
  }),
  item({
    source: "github",
    externalId: "acme/tool",
    title: "acme/tool",
    url: "https://github.com/acme/tool",
    summary: "A small Go tool",
    publishedAt: "2026-11-29T00:00:00.000Z",
    metadata: {
      total_stars: 1000,
      stars_today: 20,
      forks: 5,
      language: "Go",
    },
    sourceRank: 2,
  }),
  item({
    source: "huggingface",
    externalId: "2411.00001",
    title: "A Paper About Agents",
    url: "https://huggingface.co/papers/2411.00001",
    author: "Ada",
    score: 7,
    publishedAt: "2026-11-28T00:00:00.000Z",
    sourceRank: 3,
  }),
];

class StubRepository implements FeedRepository {
  constructor(private readonly items: FeedItem[] = ITEMS) {}

  async saveSnapshot(): Promise<void> {}
  async recordFailure(): Promise<void> {}
  async recordUnchangedSnapshot(): Promise<void> {}
  async listFeeds(): Promise<FeedRecord[]> {
    return [];
  }
  async addFeeds(): Promise<FeedRecord[]> {
    return [];
  }
  async removeFeed(): Promise<boolean> {
    return false;
  }
  async saveFeedRefresh(): Promise<void> {}

  async listSourceStates(): Promise<Record<string, SyncState>> {
    return {
      hackernews: {
        source: "hackernews",
        itemCount: 1,
        lastSuccessAt: "2026-12-01T00:00:00.000Z",
      },
      github: {
        source: "github",
        itemCount: 1,
        lastSuccessAt: "2026-12-01T00:00:00.000Z",
      },
      huggingface: {
        source: "huggingface",
        itemCount: 1,
        lastSuccessAt: "2026-12-01T00:00:00.000Z",
      },
    };
  }

  async getCurrentItems(): Promise<FeedItem[]> {
    return [];
  }

  async findItemByUrl(url: string): Promise<FeedItem | null> {
    return this.items.find((candidate) => candidate.url === url) ?? null;
  }

  async findItemByKey(
    source: string,
    externalId: string,
  ): Promise<FeedItem | null> {
    return (
      this.items.find(
        (candidate) =>
          candidate.source === source && candidate.externalId === externalId,
      ) ?? null
    );
  }

  async listFeedItems(
    limit: number,
    offset: number,
    source: string,
    sources: string[],
    searchQuery: string,
    sort: FeedSort = "date",
  ): Promise<FeedItem[]> {
    return paginate(
      sortFeedItems(
        filterFeedItems(this.items, source, sources, searchQuery),
        sort,
      ),
      limit,
      offset,
    );
  }

  async listItemStatHistory(): Promise<Map<string, ItemStatObservation[]>> {
    return new Map();
  }

  async searchItemsByFts(): Promise<FeedItem[]> {
    return [];
  }

  async countTotalItems(): Promise<number> {
    return this.items.length;
  }

  async pruneOldItems(): Promise<number> {
    return 0;
  }

  async listEmbeddedKeys(): Promise<Set<string>> {
    return new Set();
  }

  async listFeedItemsForRanking(): Promise<{
    items: FeedItem[];
    embeddings: Map<string, number[]>;
  }> {
    return { items: [], embeddings: new Map() };
  }

  async listClusterPool(): Promise<FeedItem[]> {
    return [];
  }

  async listRelatedCandidatePool(): Promise<{
    items: FeedItem[];
    embeddings: Map<string, number[]>;
  }> {
    return { items: [], embeddings: new Map() };
  }

  async listItemEmbeddings(): Promise<Map<string, number[]>> {
    return new Map();
  }

  async updateItemClusters(): Promise<void> {}

  async saveDigest(): Promise<void> {}

  async getLatestDigest(): Promise<DigestRecord | null> {
    return null;
  }

  async listDigests(): Promise<DigestRecord[]> {
    return [];
  }

  async latestDigestId(): Promise<number> {
    return 0;
  }

  async findItemsByKeys(): Promise<FeedItem[]> {
    return [];
  }
}

function context(): McpContext {
  return {
    repo: new StubRepository(),
    sources: build(),
    serverVersion: "test",
    now: () => NOW,
  };
}

interface ToolResult {
  resultType?: string;
  content: Array<{ type: string; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

interface ParsedBody {
  jsonrpc: string;
  id: unknown;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

async function request(
  message: unknown,
  hints?: McpTransportHints,
  ctx: McpContext = context(),
): Promise<{ status: number; body: ParsedBody }> {
  const outcome = await handleMcpPost(JSON.stringify(message), ctx, hints);
  expect(outcome.body).not.toBeNull();
  return {
    status: outcome.status,
    body: JSON.parse(outcome.body as string) as ParsedBody,
  };
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  modern = false,
): Promise<ToolResult> {
  const params = modern
    ? { name, arguments: args, ...MODERN_META }
    : { name, arguments: args };
  const hints = modern
    ? { protocolVersion: "2026-07-28", method: "tools/call", name }
    : undefined;
  const { status, body } = await request(
    { jsonrpc: "2.0", id: 7, method: "tools/call", params },
    hints,
  );
  expect(status).toBe(200);
  return body.result as unknown as ToolResult;
}

function structured<T>(result: ToolResult): T {
  return result.structuredContent as T;
}

describe("initialize (legacy handshake)", () => {
  it("echoes a supported legacy version and advertises tools", async () => {
    const { status, body } = await request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        clientInfo: { name: "test-client", version: "1.0.0" },
        capabilities: {},
      },
    });

    expect(status).toBe(200);
    expect(body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "signal", version: "test" },
    });
    expect(body.result).not.toHaveProperty("resultType");
  });

  it("falls back to the newest legacy version for unknown requests", async () => {
    const { body } = await request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1900-01-01" },
    });

    expect(body.result).toMatchObject({
      protocolVersion: MCP_DEFAULT_LEGACY_PROTOCOL_VERSION,
    });
  });

  it("accepts notifications/initialized with 202 and no body", async () => {
    const outcome = await handleMcpPost(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      context(),
    );
    expect(outcome).toEqual({ status: 202, body: null });
  });
});

describe("modern protocol (2026-07-28)", () => {
  it("answers server/discover with versions, capabilities, and identity", async () => {
    const { status, body } = await request(
      {
        jsonrpc: "2.0",
        id: "discover-1",
        method: "server/discover",
        params: MODERN_META,
      },
      { protocolVersion: "2026-07-28", method: "server/discover" },
    );

    expect(status).toBe(200);
    expect(body.result).toMatchObject({
      resultType: "complete",
      supportedVersions: [...MCP_MODERN_PROTOCOL_VERSIONS],
      capabilities: { tools: {} },
      cacheScope: "public",
      _meta: {
        "io.modelcontextprotocol/serverInfo": {
          name: "signal",
          version: "test",
        },
      },
    });
    expect(typeof body.result?.ttlMs).toBe("number");
  });

  it("rejects an unsupported modern version with -32022", async () => {
    const { status, body } = await request(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "1999-01-01",
          },
        },
      },
      { protocolVersion: "1999-01-01", method: "tools/list" },
    );

    expect(status).toBe(400);
    expect(body.error).toMatchObject({
      code: -32022,
      data: {
        supported: [...MCP_MODERN_PROTOCOL_VERSIONS],
        requested: "1999-01-01",
      },
    });
  });

  it("rejects header/body mismatches with -32020", async () => {
    const message = {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: MODERN_META,
    };

    const versionMismatch = await request(message, {
      protocolVersion: "2025-06-18",
      method: "tools/list",
    });
    expect(versionMismatch.status).toBe(400);
    expect(versionMismatch.body.error?.code).toBe(-32020);

    const methodMismatch = await request(message, {
      protocolVersion: "2026-07-28",
      method: "tools/call",
    });
    expect(methodMismatch.status).toBe(400);
    expect(methodMismatch.body.error?.code).toBe(-32020);

    const nameMismatch = await request(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "search_items", arguments: {}, ...MODERN_META },
      },
      {
        protocolVersion: "2026-07-28",
        method: "tools/call",
        name: "get_item",
      },
    );
    expect(nameMismatch.status).toBe(400);
    expect(nameMismatch.body.error?.code).toBe(-32020);
  });

  it("adds resultType and server identity to tool results", async () => {
    const result = await callTool("list_sources", {}, true);

    expect(result.resultType).toBe("complete");
    expect(result._meta).toMatchObject({
      "io.modelcontextprotocol/serverInfo": { name: "signal", version: "test" },
    });
  });

  it("returns 404 for unknown methods only in the modern era", async () => {
    const modern = await request(
      { jsonrpc: "2.0", id: 5, method: "prompts/list", params: MODERN_META },
      { protocolVersion: "2026-07-28", method: "prompts/list" },
    );
    expect(modern.status).toBe(404);
    expect(modern.body.error?.code).toBe(-32601);

    const legacy = await request({
      jsonrpc: "2.0",
      id: 6,
      method: "prompts/list",
    });
    expect(legacy.status).toBe(200);
    expect(legacy.body.error?.code).toBe(-32601);
  });
});

describe("tools/list", () => {
  it("exposes exactly the read-only tool surface", async () => {
    const { body } = await request({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = body.result?.tools as Array<{
      name: string;
      annotations: { readOnlyHint: boolean };
    }>;

    expect(tools.map((tool) => tool.name)).toEqual([
      "search_items",
      "get_item",
      "list_sources",
    ]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
    }
    expect(listMcpTools()).toHaveLength(3);
  });

  it("marks the modern list as cacheable", async () => {
    const { body } = await request(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: MODERN_META },
      { protocolVersion: "2026-07-28", method: "tools/list" },
    );

    expect(body.result).toMatchObject({
      resultType: "complete",
      cacheScope: "public",
    });
    expect(typeof body.result?.ttlMs).toBe("number");
  });
});

describe("search_items", () => {
  it("returns the /api/items envelope with item keys", async () => {
    const result = await callTool("search_items", { query: "rust" });
    const payload = structured<{
      generated_at: string;
      source: string;
      query: string;
      offset: number;
      limit: number;
      has_next: boolean;
      items: Array<Record<string, unknown>>;
    }>(result);

    expect(payload.generated_at).toBe(NOW.toISOString());
    expect(payload.source).toBe("all");
    expect(payload.query).toBe("rust");
    expect(payload.offset).toBe(0);
    expect(payload.limit).toBe(10);
    expect(payload.has_next).toBe(false);
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toMatchObject({
      item_key: "hackernews 101",
      source: "hackernews",
      title: "Rust async internals",
      url: "https://example.com/rust-async",
      comments_url: "https://news.ycombinator.com/item?id=101",
      host: "example.com",
    });
    expect(result.content[0]?.text).toContain("Rust async internals");
  });

  it("filters by source and reports has_next", async () => {
    const filtered = structured<{ items: Array<{ source: string }> }>(
      await callTool("search_items", { source: "github" }),
    );
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]?.source).toBe("github");

    const page = structured<{
      items: Array<{ title: string }>;
      has_next: boolean;
    }>(await callTool("search_items", { limit: 1 }));
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.title).toBe("Rust async internals");
    expect(page.has_next).toBe(true);
  });

  it("rejects invalid arguments as tool errors", async () => {
    const unknownSource = await callTool("search_items", { source: "reddit" });
    expect(unknownSource.isError).toBe(true);
    expect(unknownSource.content[0]?.text).toContain("unknown source");

    const badLimit = await callTool("search_items", { limit: 0 });
    expect(badLimit.isError).toBe(true);
    expect(badLimit.content[0]?.text).toContain("limit must be");

    const longQuery = await callTool("search_items", { query: "x".repeat(201) });
    expect(longQuery.isError).toBe(true);
  });
});

describe("get_item", () => {
  it("finds a stored item by URL", async () => {
    const result = await callTool("get_item", {
      url: "https://github.com/acme/tool",
    });
    const payload = structured<{
      item: { item_key: string; title: string; brief_suffix: string };
    }>(result);

    expect(payload.item.item_key).toBe("github acme/tool");
    expect(payload.item.title).toBe("acme/tool");
    expect(payload.item.brief_suffix).toBe("A small Go tool");
  });

  it("finds a stored item by item_key", async () => {
    const result = await callTool("get_item", {
      item_key: "huggingface 2411.00001",
    });
    const payload = structured<{ item: { item_key: string; title: string } }>(
      result,
    );

    expect(payload.item.item_key).toBe("huggingface 2411.00001");
    expect(payload.item.title).toBe("A Paper About Agents");
  });

  it("never resolves a URL that is not already stored", async () => {
    const result = await callTool("get_item", {
      url: "https://example.com/not-in-the-feed",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("only items currently in the feed");
    expect(result.structuredContent).toBeUndefined();
  });

  it("requires exactly one lookup key", async () => {
    const both = await callTool("get_item", {
      url: "https://example.com/rust-async",
      item_key: "hackernews 101",
    });
    expect(both.isError).toBe(true);

    const neither = await callTool("get_item", {});
    expect(neither.isError).toBe(true);

    const malformed = await callTool("get_item", { item_key: "hackernews" });
    expect(malformed.isError).toBe(true);
    expect(malformed.content[0]?.text).toContain("<source> <external_id>");
  });
});

describe("list_sources", () => {
  it("lists sources with counts and freshness", async () => {
    const result = await callTool("list_sources", {});
    const payload = structured<{
      sources: Array<{
        key: string;
        label: string;
        homepage_url: string;
        item_count: number;
        last_success_at: string | null;
      }>;
    }>(result);

    expect(payload.sources.map((source) => source.key)).toEqual([
      "hackernews",
      "github",
      "huggingface",
    ]);
    expect(payload.sources[0]).toMatchObject({
      key: "hackernews",
      label: "Hacker News",
      homepage_url: "https://news.ycombinator.com/",
      item_count: 1,
      last_success_at: "2026-12-01T00:00:00.000Z",
    });
  });
});

describe("JSON-RPC framing", () => {
  it("rejects malformed JSON with -32700", async () => {
    const outcome = await handleMcpPost("{not json", context());
    expect(outcome.status).toBe(400);
    const body = JSON.parse(outcome.body as string) as JsonRpcResponse;
    expect(body.error?.code).toBe(-32700);
  });

  it("rejects batches and invalid ids with -32600", async () => {
    const batch = await handleMcpPost(
      JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
      context(),
    );
    expect(batch.status).toBe(400);
    expect(JSON.parse(batch.body as string).error.code).toBe(-32600);

    const badId = await handleMcpPost(
      JSON.stringify({ jsonrpc: "2.0", id: {}, method: "ping" }),
      context(),
    );
    expect(badId.status).toBe(400);
    expect(JSON.parse(badId.body as string).error.code).toBe(-32600);
  });

  it("reports an unknown tool as an invalid-params protocol error", async () => {
    const { status, body } = await request({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "get_digest", arguments: {} },
    });

    expect(status).toBe(200);
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain("Unknown tool: get_digest");
  });
});
