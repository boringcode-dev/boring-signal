import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.d.ts";
import {
  pingWebSubHub,
  scheduleWebSubPing,
  webSubHubUrl,
  webSubPublicUrl,
  webSubTopics,
} from "../src/webSub.ts";

function env(overrides: Partial<Env> = {}): Env {
  return {
    SIGNAL_WEBSUB_HUB: "https://hub.example/publish",
    SIGNAL_PUBLIC_URL: "https://signal.example/",
    ...overrides,
  } as unknown as Env;
}

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

function stubFetch(impl: FetchLike) {
  const mock = vi.fn(impl);
  vi.stubGlobal("fetch", mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("webSubHubUrl", () => {
  it("accepts https hubs and normalizes the URL", () => {
    expect(webSubHubUrl(env())).toBe("https://hub.example/publish");
  });

  it("rejects unset, invalid, and non-https hubs", () => {
    expect(webSubHubUrl(env({ SIGNAL_WEBSUB_HUB: "" }))).toBeUndefined();
    expect(webSubHubUrl(env({ SIGNAL_WEBSUB_HUB: "not a url" }))).toBeUndefined();
    expect(
      webSubHubUrl(env({ SIGNAL_WEBSUB_HUB: "http://hub.example/publish" })),
    ).toBeUndefined();
  });
});

describe("webSubPublicUrl", () => {
  it("returns the public origin", () => {
    expect(webSubPublicUrl(env())).toBe("https://signal.example");
  });

  it("rejects unset and non-http URLs", () => {
    expect(webSubPublicUrl(env({ SIGNAL_PUBLIC_URL: "" }))).toBeUndefined();
    expect(
      webSubPublicUrl(env({ SIGNAL_PUBLIC_URL: "ftp://signal.example" })),
    ).toBeUndefined();
  });
});

describe("webSubTopics", () => {
  it("lists every combined and per-source feed", () => {
    expect(webSubTopics("https://signal.example", "github")).toEqual([
      "https://signal.example/feed.xml",
      "https://signal.example/feed.atom",
      "https://signal.example/feed.json",
      "https://signal.example/feed/github.xml",
      "https://signal.example/feed/github.atom",
      "https://signal.example/feed/github.json",
    ]);
  });
});

describe("pingWebSubHub", () => {
  it("posts a publish notification for every topic", async () => {
    const fetchMock = stubFetch(async () => new Response(null, { status: 202 }));

    await expect(pingWebSubHub(env(), "hackernews")).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://hub.example/publish");
    expect(init?.method).toBe("POST");
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("hub.mode")).toBe("publish");
    expect(body.getAll("hub.url")).toEqual([
      "https://signal.example/feed.xml",
      "https://signal.example/feed.atom",
      "https://signal.example/feed.json",
      "https://signal.example/feed/hackernews.xml",
      "https://signal.example/feed/hackernews.atom",
      "https://signal.example/feed/hackernews.json",
    ]);
  });

  it("returns false on a non-2xx response without throwing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubFetch(async () => new Response("rejected", { status: 400 }));

    await expect(pingWebSubHub(env(), "github")).resolves.toBe(false);
  });

  it("returns false on a network failure without throwing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubFetch(async () => {
      throw new Error("network down");
    });

    await expect(pingWebSubHub(env(), "github")).resolves.toBe(false);
  });

  it("does nothing when the hub or public URL is unset", async () => {
    const fetchMock = stubFetch(async () => new Response(null, { status: 202 }));

    await expect(
      pingWebSubHub(env({ SIGNAL_WEBSUB_HUB: "" }), "github"),
    ).resolves.toBe(false);
    await expect(
      pingWebSubHub(env({ SIGNAL_PUBLIC_URL: "" }), "github"),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("scheduleWebSubPing", () => {
  it("queues the ping through waitUntil without awaiting it", async () => {
    const fetchMock = stubFetch(async () => new Response(null, { status: 202 }));
    const waitUntil = vi.fn();

    scheduleWebSubPing(env(), { waitUntil }, "github");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(
      waitUntil.mock.calls[0]![0] as Promise<boolean>,
    ).resolves.toBe(true);
  });

  it("does not queue anything without a configured hub", () => {
    const fetchMock = stubFetch(async () => new Response(null, { status: 202 }));
    const waitUntil = vi.fn();

    scheduleWebSubPing(env({ SIGNAL_WEBSUB_HUB: "" }), { waitUntil }, "github");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });
});
