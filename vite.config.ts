import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  // cf dev / cf build delegate to Vite when @cloudflare/vite-plugin is
  // installed. web-static/ becomes the client build output, which the
  // plugin feeds to the ASSETS binding configured in cloudflare.config.ts.
  plugins: [cloudflare()],
  publicDir: "web-static",
  build: {
    minify: true,
  },
  // Local `cf dev` host/port. 0.0.0.0 exposes the dev server on the LAN so
  // real phones/tablets can load it; restrict with --host 127.0.0.1 when
  // that isn't needed.
  server: {
    host: "0.0.0.0",
    port: 8788,
    // The Worker loads inline assets through its ASSETS binding using this
    // synthetic RFC 2606 host. In dev the Vite plugin routes those fetches
    // through Vite's server, whose Host check rejects unknown hosts unless
    // explicitly allowed.
    allowedHosts: ["signal-internal.invalid"],
  },
});
