import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The Worker entrypoint transitively imports `cloudflare:workers` through the
// maintenance Workflow class. Node cannot resolve workerd's module scheme, so
// tests that exercise the entrypoint get a minimal stub; production never
// uses this alias.
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": fileURLToPath(
        new URL(
          "./platforms/cloudflare/test/stubs/cloudflareWorkers.ts",
          import.meta.url,
        ),
      ),
    },
  },
});
