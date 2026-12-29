// Compare the complete bundle, including maps and module IDs. Existing Solid
// tooling and user-requested source maps are allowed on both sides.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import solid from "purs-solid/vite";
import { freePort } from "../support.mjs";

async function bundle(options, ssr, warningLocations) {
  const input = resolve(process.env.OUTPUT ?? "output", "Test.Locations/index.js");
  const { output } = await build({
    configFile: false, logLevel: "error",
    plugins: [solid({ warningLocations, strict: { allow: ["Test.Locations"] }, ...options })],
    build: { ssr, write: false, sourcemap: true, minify: false,
      rollupOptions: { input, preserveEntrySignatures: "strict" } },
  });
  return output.map((chunk) => chunk.type === "asset"
    ? [chunk.fileName, chunk.source]
    : [chunk.fileName, chunk.moduleIds, chunk.code]);
}

for (const options of [{}, { dev: true }, { observe: true }]) {
  for (const ssr of [false, true]) {
    const before = await bundle(options, ssr, false);
    const after = await bundle(options, ssr, "editor");
    assert.ok(JSON.stringify(after).includes("Test.Locations"));
    assert.doesNotMatch(JSON.stringify(after), /__purs-solid\/open|virtual:purs-solid\/warnings|purs-solid:locations|vite\/warnings\.js/);
    assert.deepEqual(after, before);
  }
}

const root = mkdtempSync(join(tmpdir(), "purs-preview-"));
try {
  writeFileSync(join(root, "index.html"), "<main>preview</main>");
  const port = await freePort();
  const server = await preview({
    configFile: false, root, logLevel: "error", plugins: [solid({ warningLocations: "editor", dev: true })],
    build: { outDir: root }, preview: { host: "127.0.0.1", port, strictPort: true },
  });
  try {
    assert.ok(!server.config.plugins.some((plugin) => plugin.name === "purs-solid:warnings"));
    const url = "http://127.0.0.1:" + port;
    assert.equal(await (await fetch(url)).text(), "<main>preview</main>");
    assert.equal((await fetch(url + "/__purs-solid/open", { method: "POST" })).status, 404);
  } finally { await server.close(); }
} finally { rmSync(root, { force: true, recursive: true }); }
console.log("Identical client and SSR output with ordinary, dev and observe builds. Preview inactive.");
