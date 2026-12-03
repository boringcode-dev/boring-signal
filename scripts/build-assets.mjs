// Minifies the hand-written browser assets and writes content-hashed copies
// plus static/manifest.json. The worker and service worker resolve those names
// through the manifest; the originals stay the readable source of truth.
//
// Output is deterministic: the same sources and esbuild version always produce
// the same bytes and therefore the same hashes, so `npm run check:assets` can
// use a clean working tree as its drift gate.

import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const STATIC_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "web-static",
  "static",
);

// Only these files are built. mermaid.min.js and purify.min.js are already
// minified and lazy-loaded; status.js is a few KB and is fetched only on
// /status, so it keeps its manual ?v= stamp.
const BUILT_ASSETS = [
  { name: "app.js", loader: "js" },
  { name: "notifications.js", loader: "js" },
  { name: "style.css", loader: "css" },
  { name: "theme-init.js", loader: "js" },
];

// Matches the filenames this script writes, so a rebuild can delete outputs
// from an earlier build without touching sources or hand-written assets.
const GENERATED_NAME = /^(?:app|notifications|style|theme-init)-[0-9a-f]{8}\.(?:js|css)$/;

const HASH_LENGTH = 8;

async function build() {
  const manifest = {};
  const written = new Set(["manifest.json"]);

  for (const { name, loader } of BUILT_ASSETS) {
    const source = await readFile(join(STATIC_DIR, name), "utf8");
    const { code } = await transform(source, {
      loader,
      minify: true,
      legalComments: "none",
    });
    const extension = name.slice(name.lastIndexOf("."));
    const stem = name.slice(0, name.lastIndexOf("."));
    const hash = createHash("sha256").update(code).digest("hex").slice(0, HASH_LENGTH);
    const filename = `${stem}-${hash}${extension}`;
    manifest[name] = filename;
    written.add(filename);
    await writeFile(join(STATIC_DIR, filename), code);
  }

  await writeFile(
    join(STATIC_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  for (const entry of await readdir(STATIC_DIR)) {
    if (GENERATED_NAME.test(entry) && !written.has(entry)) {
      await rm(join(STATIC_DIR, entry));
    }
  }
}

await build();
