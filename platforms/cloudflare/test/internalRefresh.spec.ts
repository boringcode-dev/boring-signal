// The internal refresh route's secret gate and source-key mapping.

import { describe, expect, it } from "vitest";
import {
  isInternalRefreshAuthorized,
  resolveInternalRefreshKey,
} from "../src/internalRefresh.ts";

const URL_UNDER_TEST = "https://signal.example/internal/refresh/feed/12";

function requestWithSecret(secret?: string): Request {
  const headers = new Headers();
  if (secret !== undefined) headers.set("X-Refresh-Secret", secret);
  return new Request(URL_UNDER_TEST, { method: "POST", headers });
}

describe("isInternalRefreshAuthorized", () => {
  it("accepts only the configured secret", () => {
    expect(isInternalRefreshAuthorized(requestWithSecret("s3cret"), "s3cret")).toBe(
      true,
    );
    expect(isInternalRefreshAuthorized(requestWithSecret("wrong"), "s3cret")).toBe(
      false,
    );
    expect(isInternalRefreshAuthorized(requestWithSecret(), "s3cret")).toBe(
      false,
    );
  });

  it("denies everything when the secret is unset or empty", () => {
    expect(isInternalRefreshAuthorized(requestWithSecret("undefined"), undefined)).toBe(
      false,
    );
    expect(isInternalRefreshAuthorized(requestWithSecret(""), "")).toBe(false);
    expect(isInternalRefreshAuthorized(requestWithSecret(), undefined)).toBe(
      false,
    );
  });
});

describe("resolveInternalRefreshKey", () => {
  it("maps the documented per-feed form and raw keys", () => {
    expect(resolveInternalRefreshKey("feed/12")).toBe("feed:12");
    expect(resolveInternalRefreshKey("feed:12")).toBe("feed:12");
    expect(resolveInternalRefreshKey("hackernews")).toBe("hackernews");
    expect(resolveInternalRefreshKey("github")).toBe("github");
    expect(resolveInternalRefreshKey("huggingface")).toBe("huggingface");
  });

  it("rejects an empty path", () => {
    expect(resolveInternalRefreshKey("")).toBeNull();
  });
});
