// Same-origin guard for feed mutations. This pins the documented posture:
// browsers sending a foreign Origin are rejected; non-browser clients (no
// Origin) are allowed.

import { describe, expect, it } from "vitest";
import { isSameOriginWrite } from "../src/originCheck.ts";

const URL_UNDER_TEST = "https://signal.example/api/feeds";

function requestWithOrigin(origin?: string): Request {
  const headers = new Headers();
  if (origin !== undefined) headers.set("Origin", origin);
  return new Request(URL_UNDER_TEST, { method: "POST", headers });
}

describe("isSameOriginWrite", () => {
  it("allows non-browser clients that omit Origin", () => {
    expect(isSameOriginWrite(requestWithOrigin())).toBe(true);
  });

  it("allows the app's own origin", () => {
    expect(isSameOriginWrite(requestWithOrigin("https://signal.example"))).toBe(
      true,
    );
  });

  it("rejects a foreign origin", () => {
    expect(isSameOriginWrite(requestWithOrigin("https://evil.example"))).toBe(
      false,
    );
  });

  it("rejects a malformed origin", () => {
    expect(isSameOriginWrite(requestWithOrigin("not a url"))).toBe(false);
  });

  it("treats scheme differences as cross-origin", () => {
    expect(isSameOriginWrite(requestWithOrigin("http://signal.example"))).toBe(
      false,
    );
  });
});
