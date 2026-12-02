import { describe, expect, it } from "vitest";
import {
  rateLimitKey,
  takeBindingRateLimit,
  type RateLimitBinding,
} from "../src/rateLimitBinding.ts";

interface RecordingBinding extends RateLimitBinding {
  keys: string[];
}

function recordingBinding(allow: boolean): RecordingBinding {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      return { success: allow };
    },
  };
}

describe("rateLimitKey", () => {
  it("namespaces the client IP per route", () => {
    expect(rateLimitKey("preview", "203.0.113.7")).toBe(
      "preview:203.0.113.7",
    );
    expect(rateLimitKey("preview", "203.0.113.7")).not.toBe(
      rateLimitKey("personalize", "203.0.113.7"),
    );
  });
});

describe("takeBindingRateLimit", () => {
  it("allows a request the binding counts under the limit", async () => {
    const binding = recordingBinding(true);
    expect(
      await takeBindingRateLimit(binding, "preview:203.0.113.7"),
    ).toBe(true);
    expect(binding.keys).toEqual(["preview:203.0.113.7"]);
  });

  it("blocks a request once the binding rejects it", async () => {
    const binding = recordingBinding(false);
    expect(
      await takeBindingRateLimit(binding, "personalize:203.0.113.7"),
    ).toBe(false);
  });

  it("fails open when the binding is not configured", async () => {
    expect(await takeBindingRateLimit(undefined, "preview:unknown")).toBe(true);
  });

  it("fails open when the binding throws", async () => {
    const binding: RateLimitBinding = {
      async limit() {
        throw new Error("rate limiter unavailable");
      },
    };
    expect(await takeBindingRateLimit(binding, "preview:unknown")).toBe(true);
  });
});
