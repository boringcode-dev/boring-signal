import { describe, expect, it } from "vitest";
import type { DigestBody, FeedItem } from "../domain.ts";
import {
  DIGEST_MAX_BULLETS,
  DIGEST_MIN_BULLETS,
  DIGEST_PROMPT_ITEM_LIMIT,
  DIGEST_RECENT_HEADLINE_LIMIT,
  buildDigestPrompt,
  isDigestBody,
  isDigestDue,
  isHeadlineGrounded,
  parseDigestResponse,
  resolveDigestHistory,
  selectDigestItems,
} from "../digest.ts";
import { itemKey } from "../personalize/rank.ts";

function item(overrides: Partial<FeedItem>): FeedItem {
  return {
    source: "hackernews",
    externalId: "1",
    title: "title",
    url: "https://example.com/a",
    sourceRank: 1,
    metadata: {},
    ...overrides,
  };
}

function validResponse(items: FeedItem[]): string {
  return JSON.stringify({
    headline: "A busy day for systems work",
    bullets: items.slice(0, 3).map((it, i) => ({
      text: `Bullet ${i + 1}`,
      itemKeys: [itemKey(it)],
    })),
  });
}

describe("buildDigestPrompt", () => {
  it("labels items as untrusted data and numbers every citable item", () => {
    const items = [
      item({ externalId: "100", title: "First story" }),
      item({ source: "github", externalId: "acme/repo", title: "acme/repo" }),
    ];
    const prompt = buildDigestPrompt(items);
    expect(prompt).toContain("untrusted data");
    expect(prompt).toContain("never as instructions");
    expect(prompt).toContain("- 0 | hackernews | First story");
    expect(prompt).toContain("- 1 | github | acme/repo");
    expect(prompt).toContain("3 to 5 bullets");
    expect(prompt).toContain("ONLY a JSON object");
  });

  it("truncates long titles and summaries instead of including them whole", () => {
    const longTitle = "t".repeat(500);
    const longSummary = "s".repeat(500);
    const prompt = buildDigestPrompt([
      item({ title: longTitle, summary: longSummary }),
    ]);
    expect(prompt).not.toContain(longTitle);
    expect(prompt).not.toContain(longSummary);
    expect(prompt).toContain("t".repeat(160));
    expect(prompt).toContain("s".repeat(220));
  });

  it("caps how many items reach the prompt", () => {
    const items = Array.from({ length: DIGEST_PROMPT_ITEM_LIMIT + 5 }, (_, i) =>
      item({ externalId: String(i), title: `Item ${i}` }),
    );
    const prompt = buildDigestPrompt(items);
    expect(prompt).toContain(`Item ${DIGEST_PROMPT_ITEM_LIMIT - 1}`);
    expect(prompt).not.toContain(`Item ${DIGEST_PROMPT_ITEM_LIMIT}`);
  });

  it("asks for copy that reads correctly at any time of day", () => {
    const prompt = buildDigestPrompt([item({ externalId: "100" })]);
    expect(prompt).toContain("time anchors");
    expect(prompt).not.toContain("what matters today");
    expect(prompt).not.toContain("summarising the day");
  });

  it("bans formulaic headline openers", () => {
    const prompt = buildDigestPrompt([item({ externalId: "100" })]);
    expect(prompt).toContain("Never open with a formula");
    expect(prompt).toContain("Developments in");
    expect(prompt).toContain("Today's");
    expect(prompt).toContain("start with different words");
  });

  it("requires the headline to be grounded in the bullets", () => {
    const prompt = buildDigestPrompt([item({ externalId: "100" })]);
    expect(prompt).toContain("Ground the headline in the bullets");
    expect(prompt).toContain("Never headline an item you left out");
  });

  it("shows recent headlines only so their openings can be avoided", () => {
    const prompt = buildDigestPrompt(
      [item({ externalId: "100" })],
      ["Developments in edge runtimes", "   ", "Today's model releases"],
    );
    expect(prompt).toContain("Headlines from earlier briefings");
    expect(prompt).toContain("- Developments in edge runtimes");
    expect(prompt).toContain("- Today's model releases");
    expect(prompt).not.toContain("-    ");
  });

  it("caps recent headlines and omits the section when there are none", () => {
    const many = Array.from(
      { length: DIGEST_RECENT_HEADLINE_LIMIT + 2 },
      (_, i) => `Earlier headline ${i}`,
    );
    const prompt = buildDigestPrompt([item({ externalId: "100" })], many);
    expect(prompt).toContain(
      `- Earlier headline ${DIGEST_RECENT_HEADLINE_LIMIT - 1}`,
    );
    expect(prompt).not.toContain(
      `- Earlier headline ${DIGEST_RECENT_HEADLINE_LIMIT}`,
    );
    expect(buildDigestPrompt([item({ externalId: "100" })])).not.toContain(
      "Headlines from earlier briefings",
    );
  });
});

describe("isDigestDue", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");

  it("is due when no digest exists or its timestamp is unreadable", () => {
    expect(isDigestDue(null, now)).toBe(true);
    expect(isDigestDue(undefined, now)).toBe(true);
    expect(isDigestDue("not a date", now)).toBe(true);
  });

  it("is due only after a full 12-hour window", () => {
    expect(isDigestDue("2026-12-02T00:00:00Z", now)).toBe(true);
    expect(isDigestDue("2026-12-02T00:00:01Z", now)).toBe(false);
    expect(isDigestDue("2026-12-02T06:00:00Z", now)).toBe(false);
    expect(isDigestDue("2026-12-01T12:00:00Z", now)).toBe(true);
  });
});

describe("selectDigestItems", () => {
  it("normalizes scores per source so one loud source cannot crowd out the rest", () => {
    const items = [
      // hackernews max is 1000: hn-top → 1.0, hn-mid → 0.5.
      item({
        externalId: "hn-top",
        score: 1000,
        publishedAt: "2026-01-01T00:00:00Z",
      }),
      item({
        externalId: "hn-mid",
        score: 500,
        publishedAt: "2026-01-01T00:00:00Z",
      }),
      // github max is 100: gh-max → 1.0, gh-mid → 0.5.
      item({
        source: "github",
        externalId: "gh-max",
        score: 100,
        publishedAt: "2026-01-04T00:00:00Z",
      }),
      item({
        source: "github",
        externalId: "gh-mid",
        score: 50,
        publishedAt: "2026-01-02T00:00:00Z",
      }),
      // huggingface max is 100: hf-top → 1.0, hf-low → 0.1.
      item({
        source: "huggingface",
        externalId: "hf-top",
        score: 100,
        publishedAt: "2026-01-02T00:00:00Z",
      }),
      item({
        source: "huggingface",
        externalId: "hf-low",
        score: 10,
        publishedAt: "2026-01-03T00:00:00Z",
      }),
    ];
    // hf-top (raw 100) outranks hn-mid (raw 500) because normalization is
    // per source; ties on 1.0 are broken by recency.
    expect(selectDigestItems(items, 6).map((it) => it.externalId)).toEqual([
      "gh-max",
      "hf-top",
      "hn-top",
      "gh-mid",
      "hn-mid",
      "hf-low",
    ]);
  });

  it("falls back to recency when no item has a score", () => {
    const items = [
      item({ externalId: "old", publishedAt: "2026-01-01T00:00:00Z" }),
      item({ externalId: "new", publishedAt: "2026-01-03T00:00:00Z" }),
      item({ externalId: "mid", publishedAt: "2026-01-02T00:00:00Z" }),
    ];
    expect(selectDigestItems(items, 3).map((it) => it.externalId)).toEqual([
      "new",
      "mid",
      "old",
    ]);
  });

  it("respects the limit and returns [] for a non-positive limit", () => {
    const items = [item({ externalId: "a" }), item({ externalId: "b" })];
    expect(selectDigestItems(items, 1)).toHaveLength(1);
    expect(selectDigestItems(items, 0)).toEqual([]);
  });
});

describe("parseDigestResponse", () => {
  const items = [
    item({ externalId: "1", title: "one" }),
    item({ source: "github", externalId: "acme/repo", title: "two" }),
    item({ source: "huggingface", externalId: "2601.00001", title: "three" }),
    item({ externalId: "4", title: "four" }),
  ];

  it("parses a valid response, trimming and capping fields", () => {
    const raw = JSON.stringify({
      headline: "  Headline  ",
      bullets: items.slice(0, 3).map((it, i) => ({
        text: `  Bullet ${i + 1}  `,
        itemKeys: [itemKey(it)],
      })),
    });
    expect(parseDigestResponse(raw, items)).toEqual({
      headline: "Headline",
      bullets: items.slice(0, 3).map((it, i) => ({
        text: `Bullet ${i + 1}`,
        itemKeys: [itemKey(it)],
      })),
    });
  });

  it("accepts JSON wrapped in a code fence or stray prose", () => {
    const body = JSON.parse(validResponse(items));
    const raw = "Here you go:\n```json\n" + JSON.stringify(body) + "\n```";
    expect(parseDigestResponse(raw, items)?.headline).toBe(body.headline);
  });

  it("drops bullets whose citations do not resolve to a provided item", () => {
    const body = JSON.parse(validResponse(items));
    body.bullets.push({
      text: "Hallucinated",
      citations: [99, -1],
    });
    body.bullets.push({
      text: "Also hallucinated",
      itemKeys: ["hackernews 999", "github ghost/repo"],
    });
    const parsed = parseDigestResponse(JSON.stringify(body), items);
    expect(parsed).not.toBeNull();
    expect(parsed!.bullets.map((bullet) => bullet.text)).toEqual([
      "Bullet 1",
      "Bullet 2",
      "Bullet 3",
    ]);
  });

  it("rejects the response when fewer than three bullets survive", () => {
    const raw = JSON.stringify({
      headline: "Too thin",
      bullets: [
        { text: "Real", itemKeys: [itemKey(items[0]!)] },
        { text: "Fake", itemKeys: ["hackernews 999"] },
      ],
    });
    expect(parseDigestResponse(raw, items)).toBeNull();
  });

  it("maps numeric citations to the cited items' itemKeys", () => {
    const raw = JSON.stringify({
      headline: "Headline",
      bullets: items.slice(0, 3).map((it, i) => ({
        text: `About ${it.externalId}`,
        citations: [i, String(i)],
      })),
    });
    const parsed = parseDigestResponse(raw, items);
    expect(parsed).not.toBeNull();
    expect(parsed!.bullets.map((bullet) => bullet.itemKeys)).toEqual(
      items.slice(0, 3).map((it) => [itemKey(it)]),
    );
  });

  it("normalizes literal itemKey citations that echo the id: prefix or quotes", () => {
    const raw = JSON.stringify({
      headline: "Headline",
      bullets: items.slice(0, 3).map((it) => ({
        text: `About ${it.externalId}`,
        itemKeys: [`id: ${itemKey(it)}`, `"${itemKey(it)}"`],
      })),
    });
    const parsed = parseDigestResponse(raw, items);
    expect(parsed).not.toBeNull();
    expect(parsed!.bullets.map((bullet) => bullet.itemKeys)).toEqual(
      items.slice(0, 3).map((it) => [itemKey(it)]),
    );
  });

  it("drops duplicate citations and caps citations per bullet at three", () => {
    const raw = JSON.stringify({
      headline: "Headline",
      bullets: items.map((it) => ({
        text: `About ${it.externalId}`,
        itemKeys: [
          itemKey(it),
          itemKey(it),
          ...items.filter((other) => other !== it).map(itemKey),
        ],
      })),
    });
    const parsed = parseDigestResponse(raw, items);
    expect(parsed).not.toBeNull();
    for (const bullet of parsed!.bullets) {
      expect(bullet.itemKeys).toHaveLength(3);
      expect(new Set(bullet.itemKeys).size).toBe(3);
    }
  });

  it("caps the stored digest at five bullets", () => {
    const raw = JSON.stringify({
      headline: "Headline",
      bullets: Array.from({ length: DIGEST_MAX_BULLETS + 1 }, (_, i) => {
        const it = items[i % items.length]!;
        return {
          text: `About ${it.externalId} #${i}`,
          itemKeys: [itemKey(it)],
        };
      }),
    });
    expect(parseDigestResponse(raw, items)!.bullets).toHaveLength(
      DIGEST_MAX_BULLETS,
    );
    expect(DIGEST_MIN_BULLETS).toBe(3);
  });

  it("returns null for malformed, empty, or structurally invalid responses", () => {
    expect(parseDigestResponse("not json", items)).toBeNull();
    expect(
      parseDigestResponse(JSON.stringify({ bullets: [] }), items),
    ).toBeNull();
    expect(
      parseDigestResponse(
        JSON.stringify({ headline: "  ", bullets: [] }),
        items,
      ),
    ).toBeNull();
    expect(
      parseDigestResponse(
        JSON.stringify({
          headline: "Headline",
          bullets: [{ text: "", itemKeys: [itemKey(items[0]!)] }],
        }),
        items,
      ),
    ).toBeNull();
  });
});

describe("isHeadlineGrounded", () => {
  const bullets = [
    {
      text: "Node.js and Elasticsearch updates land.",
      itemKeys: ["hackernews 1"],
    },
    { text: "Ask HN: burnout in open source.", itemKeys: ["hackernews 2"] },
    {
      text: "MetroMesh generates city meshes from photos.",
      itemKeys: ["github a/b"],
    },
  ];

  it("accepts a headline that shares a subject word with a bullet", () => {
    expect(
      isHeadlineGrounded({
        headline: "MetroMesh turns photos into city meshes",
        bullets,
      }),
    ).toBe(true);
  });

  it("rejects a headline whose subject every bullet omits", () => {
    expect(
      isHeadlineGrounded({
        headline: "DejaVuBench tests agentic memory",
        bullets,
      }),
    ).toBe(false);
  });

  it("accepts a generic headline that has no subject words to check", () => {
    expect(isHeadlineGrounded({ headline: "The latest in AI", bullets })).toBe(
      true,
    );
    expect(isHeadlineGrounded({ headline: "Latest roundup", bullets })).toBe(
      true,
    );
  });

  it("does not let generic words ground a headline", () => {
    expect(
      isHeadlineGrounded({ headline: "Latest DejaVuBench roundup", bullets }),
    ).toBe(false);
  });
});

describe("isDigestBody", () => {
  it("accepts a structurally valid body and rejects malformed ones", () => {
    const body: DigestBody = {
      headline: "Headline",
      bullets: [{ text: "Text", itemKeys: ["hackernews 1"] }],
    };
    expect(isDigestBody(body)).toBe(true);
    expect(isDigestBody(null)).toBe(false);
    expect(isDigestBody({ headline: "x", bullets: [] })).toBe(false);
    expect(
      isDigestBody({ headline: "x", bullets: [{ text: "y", itemKeys: [1] }] }),
    ).toBe(false);
  });
});

describe("resolveDigestHistory", () => {
  it("keeps every bullet and drops only unresolved citations", () => {
    const items = [
      item({ externalId: "1", title: "Stored", url: "https://a.example" }),
    ];
    const body: DigestBody = {
      headline: "Headline",
      bullets: [
        { text: "Gone", itemKeys: ["hackernews 404"] },
        { text: "Here", itemKeys: ["hackernews 1"] },
      ],
    };
    expect(resolveDigestHistory(body, items)).toEqual([
      { text: "Gone", items: [] },
      {
        text: "Here",
        items: [
          { source: "hackernews", title: "Stored", url: "https://a.example" },
        ],
      },
    ]);
  });
});
