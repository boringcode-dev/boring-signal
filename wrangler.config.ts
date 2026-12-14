import { defineWranglerConfig } from "wrangler/experimental-config";

export default defineWranglerConfig({
  // Local `cf dev` host/port (delegated to Wrangler's dev server because this
  // project uses the Wrangler bundler). 8787 is Wrangler's own default but is
  // already taken by another local service on this machine — override here
  // (or per-run with `--ip`/`--port`, e.g. `npm run dev -- -- --port 8789`).
  // 0.0.0.0 exposes the dev server on the LAN so real phones/tablets can load
  // it; restrict with --ip 127.0.0.1 when that isn't needed.
  dev: {
    ip: "0.0.0.0",
    port: 8788,
  },
  assetsDirectory: "web-static",
});
