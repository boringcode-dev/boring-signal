// Generates /llms.txt: a plain-text index of the public API for agents.
// Pure so the text is unit-tested without a Worker; the origin is injected
// by the platform adapter so the document matches the host it was served
// from (production, preview, or local dev).

export interface LlmsTxtOptions {
  origin: string;
  serverVersion: string;
}

export function buildLlmsTxt(options: LlmsTxtOptions): string {
  const origin = options.origin.replace(/\/+$/, "");
  return `# signal.

> A read-only feed of Hacker News, GitHub Trending, and Hugging Face Trending Papers, refreshed hourly and stored by signal.

signal. aggregates three upstream sources on an hourly schedule and serves
them as server-rendered HTML and read-only JSON. No endpoint accepts user
content or fetches an arbitrary URL; every item response is backed by rows
already stored in the feed.

- [Site](${origin}/): the server-rendered feed
- [MCP endpoint](${origin}/mcp): read-only Model Context Protocol over Streamable HTTP
- [llms.txt](${origin}/llms.txt): this document
- Server version: ${options.serverVersion}

## Endpoints

### GET ${origin}/api/items
Returns feed items for incremental loading.

Query parameters:
- source (optional): hackernews | github | huggingface | feed:<id> (user feeds)
- sources (optional): comma-separated aggregate set, e.g. hackernews,github
- q (optional): case-insensitive multi-term search across title, summary, author, URL, and stored metadata
- sort (optional): date (default) | momentum (GitHub star / Hacker News point velocity from stored snapshots)
- limit (optional): integer 1-100; default 12
- offset (optional): integer >= 0; default 0

Response (item objects are shared with the MCP tools):

    {
      "generated_at": "2026-12-01T00:00:00.000Z",
      "source": "all",
      "sources": [],
      "query": "",
      "sort": "date",
      "offset": 0,
      "limit": 12,
      "has_next": false,
      "items": [
        {
          "source": "hackernews",
          "index": 1,
          "title": "Example story",
          "url": "https://example.com/story",
          "comments_url": "https://news.ycombinator.com/item?id=123",
          "brief": "123 points · 45 comments · Published Dec 1, 2026",
          "brief_prefix": "123 points · 45 comments",
          "brief_suffix": null,
          "brief_date_iso": "2026-12-01T00:00:00.000Z",
          "brief_date_kind": "published",
          "host": "example.com",
          "also_on": ["github"],
          "momentum": null,
          "duplicates": []
        }
      ]
    }

### GET ${origin}/api/notifications
Latest notifications (daily briefings today), newest first.

Query parameters:
- limit (optional): integer 1-20; default 3

Response:

    {
      "notifications": [
        {
          "id": 1,
          "type": "briefing",
          "title": "Example headline",
          "created_at": "2026-12-01T00:00:00.000Z",
          "href": "/notifications#briefing-1"
        }
      ]
    }

Returns 404 when the daily briefing feature is disabled.

### GET ${origin}/feed.xml, ${origin}/feed.atom, ${origin}/feed.json
The stored feed published as RSS 2.0, Atom (RFC 4287), and JSON Feed 1.1.
Per-source variants use /feed/<source>.xml|.atom|.json, where <source> is
hackernews, github, or huggingface. Every entry's stable GUID is its
server-rendered permalink at /item/<source>/<external_id>; that route returns
HTML with canonical, Open Graph, and schema.org JSON-LD metadata. Feed
responses carry ETag/Last-Modified seeded from the last successful refresh
and answer conditional requests with 304.

### GET ${origin}/healthz
Service health and per-source refresh status.

### GET ${origin}/api/version
Currently deployed application version.

### GET ${origin}/api/preview?url={url-encoded-item-url}
Extracted text blocks, images, and tables for an article that is already
stored in the feed. URLs that are not stored return 404; this is not an open
proxy. Pass cached=1 to return only an edge-cached preview; that probe never
fetches, generates, or consumes the rate limit, and returns 404 when nothing
is cached.

### GET ${origin}/api/summary?url={url-encoded-item-url}
A one-line TL;DR plus 3-5 Markdown bullets for an article that is already
stored in the feed, generated on demand with Workers AI and cached in D1 for
seven days. URLs that are not stored return 404; this is not an open proxy.
Pass cached=1 to return only a fresh stored summary; that probe never fetches
or generates and returns 404 when no fresh summary exists. Returns 422 when
the article has no readable text, 429 when the per-IP generation limit is
exhausted, 502 when the model chain fails, and 503 while the daily Workers AI
budget is spent.

### GET ${origin}/api/related?url={url-encoded-item-url}
Up to three related stored articles for an item, ranked by cosine similarity
of the embeddings stored at ingestion time. The item itself and its story
cluster members are excluded, results prefer at least two sources when
possible, and a small or unembedded pool returns an empty items array. URLs
that are not stored return 404; this endpoint never fetches a URL and makes
no Workers AI call. Responses are cached until the next source refresh.

### POST ${origin}/api/personalize
Ranked "For You" feed for a JSON body {"interests": "..."}.

### POST ${origin}/mcp
Read-only MCP (Model Context Protocol) endpoint over Streamable HTTP.

- Stateless; POST only (GET and DELETE return 405).
- Speaks protocol 2026-07-28 (per-request _meta) and the initialize handshake
  for 2025-11-25 and earlier.
- JSON-RPC 2.0, one message per request (batches are not accepted).
- Responses are application/json.
- Tools return only stored items; no tool fetches a URL.
- Limited to 60 requests per minute per IP.

Tools:

#### search_items
Input:

    {"query": "rust async", "source": "all", "limit": 10}

- query (optional): string, at most 200 characters
- source (optional): all | hackernews | github | huggingface | feed:<id>; default all
- limit (optional): integer 1-50; default 10

Output: the same envelope as GET /api/items (generated_at, source, query,
offset, limit, has_next, items), with each item also carrying item_key.

#### get_item
Input (exactly one of url or item_key):

    {"item_key": "hackernews 123456"}

item_key is the "<source> <external_id>" string returned by search_items.
Output: {"item": <item>}, using the /api/items item shape plus item_key.
Unknown or pruned items return a tool error (isError: true); arbitrary URLs
are never fetched.

#### list_sources
Input: {}. User-managed feeds appear alongside the built-ins with a
feed:<id> key.

Output:

    {"sources":[{"key":"hackernews","label":"Hacker News","homepage_url":"https://news.ycombinator.com/","item_count":20,"last_success_at":"2026-12-01T00:00:00.000Z"}]}

No notification or digest tool is exposed yet; use GET /api/notifications.

### GET ${origin}/llms.txt
This document.

## Client setup

    claude mcp add --transport http signal ${origin}/mcp

## Rate limits

- /mcp: 60 requests per minute per IP.
- /api/preview: 20 cache-miss requests per minute per IP.
- /api/summary: 10 generation requests per minute per IP (cached=1 probes are not counted).
- /api/personalize: 10 ranking-miss requests per minute per IP.

Blocked requests return 429 with Retry-After: 60. Limits are enforced per
Cloudflare location and are best-effort.

## Data

Items come from Hacker News, GitHub Trending, and Hugging Face Trending
Papers. Each source keeps a bounded recent history; older items are pruned,
so an item can disappear from the feed at any time.
`;
}
