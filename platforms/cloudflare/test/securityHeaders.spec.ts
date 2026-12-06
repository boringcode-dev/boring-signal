import { describe, expect, it } from "vitest";
import {
  applyCspHeaders,
  applyBaseSecurityHeaders,
  booleanFlag,
  buildContentSecurityPolicy,
  buildTrustedTypesCsp,
  generateCspNonce,
  sha256Base64,
  withBaseSecurityHeaders,
} from "../src/securityHeaders.ts";

describe("sha256Base64", () => {
  it("matches known SHA-256 vectors", async () => {
    expect(await sha256Base64("alert(1)")).toBe(
      "bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=",
    );
    expect(await sha256Base64("")).toBe(
      "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    );
  });
});

describe("buildContentSecurityPolicy", () => {
  it("locks scripts to the inline hash plus self", () => {
    const csp = buildContentSecurityPolicy({
      nonce: "nonce-value",
      scriptHashes: ["abc123"],
    });
    expect(csp).toContain(
      "script-src 'self' 'sha256-abc123'",
    );
  });

  it("locks style elements to the nonce while allowing SVG style attributes", () => {
    const csp = buildContentSecurityPolicy({
      nonce: "nonce-value",
      scriptHashes: [],
    });
    expect(csp).toContain("style-src 'self' 'nonce-nonce-value'");
    expect(csp).toContain("style-src-elem 'self' 'nonce-nonce-value'");
    expect(csp).toContain("style-src-attr 'unsafe-inline'");
  });

  it("locks down framing, objects, bases, and forms", () => {
    const csp = buildContentSecurityPolicy({
      nonce: "n",
      scriptHashes: [],
    });
    for (const directive of [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "frame-src 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
  });

  it("allows the external images article previews show", () => {
    const csp = buildContentSecurityPolicy({
      nonce: "n",
      scriptHashes: [],
    });
    expect(csp).toContain("img-src 'self' data: https: http:");
  });
});

describe("buildTrustedTypesCsp", () => {
  it("requires Trusted Types and allowlists the first-party + DOMPurify policies", () => {
    expect(buildTrustedTypesCsp()).toBe(
      "require-trusted-types-for 'script'; trusted-types signal signal-notifications dompurify 'allow-duplicates'",
    );
  });
});

describe("applyCspHeaders", () => {
  it("uses the report-only header while the rollout flag is on", () => {
    const headers = new Headers();
    applyCspHeaders(headers, "default-src 'self'", { reportOnly: true });
    expect(headers.get("Content-Security-Policy")).toBeNull();
    expect(headers.get("Content-Security-Policy-Report-Only")).toBe(
      "default-src 'self'",
    );
  });

  it("uses the enforcing header once the rollout flips", () => {
    const headers = new Headers();
    applyCspHeaders(headers, "default-src 'self'", { reportOnly: false });
    expect(headers.get("Content-Security-Policy")).toBe("default-src 'self'");
    expect(headers.get("Content-Security-Policy-Report-Only")).toBeNull();
  });

  it("adds a separate Trusted Types report-only policy without disturbing enforcement", () => {
    const headers = new Headers();
    applyCspHeaders(headers, "default-src 'self'", {
      reportOnly: false,
      trustedTypesReportOnly: true,
    });
    expect(headers.get("Content-Security-Policy")).toBe("default-src 'self'");
    expect(headers.get("Content-Security-Policy-Report-Only")).toContain(
      "require-trusted-types-for 'script'",
    );
  });

  it("can stack both report-only policies", () => {
    const headers = new Headers();
    applyCspHeaders(headers, "default-src 'self'", {
      reportOnly: true,
      trustedTypesReportOnly: true,
    });
    const reportOnly = headers.get("Content-Security-Policy-Report-Only") ?? "";
    expect(reportOnly).toContain("default-src 'self'");
    expect(reportOnly).toContain("require-trusted-types-for 'script'");
  });
});

describe("booleanFlag", () => {
  it("defaults when the var is unset or unrecognized", () => {
    expect(booleanFlag(undefined, true)).toBe(true);
    expect(booleanFlag("", true)).toBe(true);
    expect(booleanFlag("maybe", true)).toBe(true);
    expect(booleanFlag("maybe", false)).toBe(false);
  });

  it("parses common truthy and falsy spellings", () => {
    for (const value of ["true", "TRUE", "1", "yes", "on"]) {
      expect(booleanFlag(value, false)).toBe(true);
    }
    for (const value of ["false", "False", "0", "no", "off"]) {
      expect(booleanFlag(value, true)).toBe(false);
    }
  });
});

describe("withBaseSecurityHeaders", () => {
  it("adds the baseline headers and preserves route headers and the body", async () => {
    const response = new Response("<html></html>", {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy-Report-Only": "default-src 'self'",
      },
    });
    const hardened = withBaseSecurityHeaders(response);
    expect(hardened.status).toBe(200);
    expect(hardened.headers.get("Content-Type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(hardened.headers.get("Cache-Control")).toBe("private, no-store");
    expect(hardened.headers.get("Content-Security-Policy-Report-Only")).toBe(
      "default-src 'self'",
    );
    expect(hardened.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(hardened.headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(hardened.headers.get("Permissions-Policy")).toContain("camera=()");
    expect(hardened.headers.get("Permissions-Policy")).not.toContain(
      "clipboard-write",
    );
    expect(hardened.headers.get("Cross-Origin-Opener-Policy")).toBe(
      "same-origin",
    );
    expect(await hardened.text()).toBe("<html></html>");
  });

  it("rebuilds null-body statuses without a body", async () => {
    const hardened = withBaseSecurityHeaders(
      new Response(null, { status: 204 }),
    );
    expect(hardened.status).toBe(204);
    expect(hardened.body).toBeNull();
    expect(hardened.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("applyBaseSecurityHeaders", () => {
  it("can be applied directly to a Headers instance", () => {
    const headers = new Headers();
    applyBaseSecurityHeaders(headers);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("generateCspNonce", () => {
  it("returns a new nonce per call", () => {
    const first = generateCspNonce();
    const second = generateCspNonce();
    expect(first).not.toBe("");
    expect(first).not.toBe(second);
  });
});
