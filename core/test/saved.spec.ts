import { describe, expect, it } from "vitest";
import {
  buildSavedArticlePayload,
  MAX_SAVED_ARTICLE_BYTES,
  normalizeSavedBlock,
  parseStoredSavedPayload,
  planSavedEvictions,
  type SavedArticlePayload,
} from "../saved.ts";

const LIMITS = {
  maxArticleBytes: MAX_SAVED_ARTICLE_BYTES,
  maxItems: 200,
  maxBytes: 16 * 1024 * 1024,
};

function previewPayload(overrides: Record<string, unknown> = {}) {
  return {
    url: "https://example.com/article",
    title: "An article",
    site_name: "example.com",
    byline: "Ada",
    published_at: "2026-11-20T10:00:00.000Z",
    reading_minutes: 4,
    blocks: [
      { type: "heading", text: "Intro" },
      { type: "paragraph", text: "A paragraph long enough to read." },
      {
        type: "paragraph",
        segments: [
          { text: "See " },
          { text: "the source", href: "https://example.com/source", strong: true },
        ],
      },
      { type: "code", text: "const x = 1;", language: "ts" },
      {
        type: "image",
        src: "https://example.com/figure.png",
        alt: "A figure",
        caption: "Figure one",
        width: 800,
        height: 600,
      },
      {
        type: "table",
        header: true,
        rows: [
          ["a", "b"],
          ["1", "2"],
        ],
      },
    ],
    ...overrides,
  };
}

describe("buildSavedArticlePayload", () => {
  it("keeps the preview block shapes and metadata", () => {
    const result = buildSavedArticlePayload(previewPayload(), "fallback");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.url).toBe("https://example.com/article");
    expect(result.payload.title).toBe("An article");
    expect(result.payload.byline).toBe("Ada");
    expect(result.payload.published_at).toBe("2026-11-20T10:00:00.000Z");
    expect(result.payload.reading_minutes).toBe(4);
    expect(result.payload.blocks).toHaveLength(6);
    expect(result.payload.blocks[3]).toEqual({
      type: "code",
      text: "const x = 1;",
      language: "ts",
    });
    expect(result.sizeBytes).toBeGreaterThan(0);
  });

  it("drops blocks that could not have come from the preview extractor", () => {
    const result = buildSavedArticlePayload(
      previewPayload({
        blocks: [
          { type: "paragraph", text: "kept" },
          { type: "script", text: "<script>alert(1)</script>" },
          {
            type: "paragraph",
            segments: [{ text: "bad", href: "javascript:alert(1)" }],
          },
          { type: "image", src: "http://127.0.0.1/secret.png", alt: "" },
          { type: "image", src: "data:image/png;base64,AAAA", alt: "" },
          { type: "paragraph", text: "   " },
          null,
        ],
      }),
      "fallback",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.blocks).toEqual([
      { type: "paragraph", text: "kept" },
      {
        type: "paragraph",
        segments: [{ text: "bad" }],
      },
    ]);
  });

  it("rejects a preview with no usable blocks (blocked, empty, unsupported)", () => {
    for (const blocks of [[], [{ type: "image", src: "javascript:alert(1)" }]]) {
      expect(
        buildSavedArticlePayload(previewPayload({ blocks }), "fallback"),
      ).toEqual({ ok: false, reason: "empty" });
    }
  });

  it("rejects an invalid article URL", () => {
    const result = buildSavedArticlePayload(
      previewPayload({ url: "http://localhost/private" }),
      "fallback",
    );
    expect(result).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects a payload above the per-article cap", () => {
    const result = buildSavedArticlePayload(previewPayload(), "fallback", {
      ...LIMITS,
      maxArticleBytes: 100,
    });
    expect(result).toEqual({ ok: false, reason: "too_large" });
  });

  it("falls back to the stored item's title and nulls bad metadata", () => {
    const result = buildSavedArticlePayload(
      previewPayload({
        title: "",
        byline: "",
        published_at: "not-a-date",
        reading_minutes: -1,
      }),
      "Stored title",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.title).toBe("Stored title");
    expect(result.payload.byline).toBeNull();
    expect(result.payload.published_at).toBeNull();
    expect(result.payload.reading_minutes).toBeNull();
  });

  it("caps image and table counts", () => {
    const images = Array.from({ length: 25 }, (_, i) => ({
      type: "image",
      src: `https://example.com/${i}.png`,
      alt: "",
    }));
    const result = buildSavedArticlePayload(
      previewPayload({ blocks: images }),
      "fallback",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.blocks).toHaveLength(20);
  });
});

describe("normalizeSavedBlock", () => {
  it("caps long text at the preview block limit", () => {
    const block = normalizeSavedBlock({
      type: "paragraph",
      text: "x".repeat(10_000),
    });
    expect(block).toEqual({ type: "paragraph", text: "x".repeat(4_000) });
  });

  it("normalizes table cells and rows", () => {
    const block = normalizeSavedBlock({
      type: "table",
      header: false,
      rows: [
        [" a ", "b"],
        ["c".repeat(500)],
      ],
    });
    expect(block).toEqual({
      type: "table",
      header: false,
      rows: [["a", "b"], ["c".repeat(150)]],
    });
  });
});

describe("parseStoredSavedPayload", () => {
  it("round-trips a valid stored payload", () => {
    const built = buildSavedArticlePayload(previewPayload(), "fallback");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const parsed = parseStoredSavedPayload(JSON.stringify(built.payload));
    expect(parsed).toEqual(built.payload);
  });

  it("treats corrupt or empty rows as missing", () => {
    expect(parseStoredSavedPayload("not json")).toBeNull();
    expect(parseStoredSavedPayload(JSON.stringify({ url: 1 }))).toBeNull();
    expect(
      parseStoredSavedPayload(
        JSON.stringify({
          url: "https://example.com/article",
          title: "t",
          blocks: [],
        }),
      ),
    ).toBeNull();
  });
});

describe("planSavedEvictions", () => {
  const rows = [
    { url: "https://a", archivedAt: "2026-12-04T00:00:00.000Z", sizeBytes: 10 },
    { url: "https://b", archivedAt: "2026-12-03T00:00:00.000Z", sizeBytes: 10 },
    { url: "https://c", archivedAt: "2026-12-02T00:00:00.000Z", sizeBytes: 10 },
    { url: "https://d", archivedAt: "2026-12-01T00:00:00.000Z", sizeBytes: 10 },
  ];

  it("evicts the oldest archives past the article cap", () => {
    expect(
      planSavedEvictions(rows, { maxItems: 2, maxBytes: 1_000 }, "https://a"),
    ).toEqual(["https://c", "https://d"]);
  });

  it("evicts past the byte cap, oldest first", () => {
    expect(
      planSavedEvictions(
        rows,
        { maxItems: 10, maxBytes: 25 },
        "https://a",
      ),
    ).toEqual(["https://c", "https://d"]);
  });

  it("always keeps the article just written", () => {
    expect(
      planSavedEvictions(
        rows,
        { maxItems: 1, maxBytes: 10 },
        "https://d",
      ),
    ).toEqual(["https://a", "https://b", "https://c"]);
  });
});

describe("saved payload type", () => {
  it("matches the preview response shape", () => {
    const built = buildSavedArticlePayload(previewPayload(), "fallback");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const payload: SavedArticlePayload = built.payload;
    expect(Object.keys(payload).sort()).toEqual([
      "blocks",
      "byline",
      "published_at",
      "reading_minutes",
      "site_name",
      "title",
      "url",
    ]);
  });
});
