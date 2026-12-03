// Minifies the hand-written browser assets into content-hashed files and
// writes web-static/static/manifest.json. The Worker and the service worker
// resolve asset URLs through that manifest, so an asset can be cached
// immutably for a year and still be replaced by a deploy.
//
// Run `npm run build:assets` after editing any of the sources below, and
// `npm run check:assets` to verify the checked-in output is current.

import { createHash } from "node:crypto";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const staticDir = path.join(rootDir, "web-static", "static");
const manifestPath = path.join(staticDir, "manifest.json");

// mermaid.min.js and purify.min.js are already minified and lazy-loaded, so
// they stay out of this pipeline.
const SOURCES = [
  { name: "app.js", loader: "js" },
  { name: "notifications.js", loader: "js" },
  { name: "theme-init.js", loader: "js" },
  { name: "style.css", loader: "css" },
];

const HASH_LENGTH = 10;
const GENERATED_PATTERN = new RegExp(
  `^(${SOURCES.map((source) => escapeRegExp(stem(source.name))).join("|")})-[0-9a-f]{${HASH_LENGTH}}\\.(js|css)$`,
);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stem(name) {
  return name.replace(/\.(js|css)$/, "");
}

function extension(name) {
  const ext = path.extname(name);
  return ext === ".css" ? "css" : "js";
}

async function build() {
  const outputs = [];
  const manifest = {};
  for (const source of SOURCES) {
    const input = await readFile(path.join(staticDir, source.name), "utf8");
    const { code } = await transform(input, {
      loader: source.loader,
      minify: true,
      legalComments: "none",
      charset: "utf8",
    });
    const minified = code.endsWith("\n") ? code : `${code}\n`;
    const hash = createHash("sha256")
      .update(minified)
      .digest("hex")
      .slice(0, HASH_LENGTH);
    const fileName = `${stem(source.name)}-${hash}.${extension(source.name)}`;
    manifest[source.name] = fileName;
    outputs.push({
      fileName,
      content: minified,
      label: `${source.name} ${Buffer.byteLength(input)} -> ${Buffer.byteLength(minified)} bytes`,
    });
  }
  return {
    outputs,
    manifestContent: `${JSON.stringify(manifest, null, 2)}\n`,
  };
}

async function listGenerated() {
  const entries = await readdir(staticDir);
  return entries.filter((entry) => GENERATED_PATTERN.test(entry));
}

async function writeBuild({ outputs, manifestContent }) {
  const expected = new Set(outputs.map((output) => output.fileName));
  for (const fileName of await listGenerated()) {
    if (!expected.has(fileName)) {
      await unlink(path.join(staticDir, fileName));
      console.log(`removed stale ${fileName}`);
    }
  }
  for (const output of outputs) {
    await writeFile(path.join(staticDir, output.fileName), output.content);
    console.log(output.label);
  }
  await writeFile(manifestPath, manifestContent);
  console.log("wrote manifest.json");
}

async function checkBuild({ outputs, manifestContent }) {
  const problems = [];
  const expected = new Set(outputs.map((output) => output.fileName));
  for (const output of outputs) {
    const onDisk = await readFile(
      path.join(staticDir, output.fileName),
      "utf8",
    ).catch(() => null);
    if (onDisk === null) problems.push(`missing ${output.fileName}`);
    else if (onDisk !== output.content)
      problems.push(`outdated ${output.fileName}`);
  }
  const manifestOnDisk = await readFile(manifestPath, "utf8").catch(
    () => null,
  );
  if (manifestOnDisk === null) problems.push("missing manifest.json");
  else if (manifestOnDisk !== manifestContent)
    problems.push("outdated manifest.json");
  for (const fileName of await listGenerated()) {
    if (!expected.has(fileName)) problems.push(`stale ${fileName}`);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error("Run `npm run build:assets` and commit the result.");
    process.exitCode = 1;
    return;
  }
  console.log("generated assets are current");
}

const result = await build();
if (process.argv.includes("--check")) {
  await checkBuild(result);
} else {
  await writeBuild(result);
}
