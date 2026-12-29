import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";
import solid from "purs-solid/vite";
import { freePort, launch, open } from "../support.mjs";
import { notice } from "./notice.mjs";

const base = "/check/";
const fixture = {
  name: "locations-test",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url.split("?")[0] !== base) return next();
      response.setHeader("Content-Type", "text/html");
      response.end(`<!doctype html><div id="main"></div><input><script type=module src="${base}test/dev/locations-client.js"></script>`);
    });
  },
};

const source = resolve("test/dev/Locations.purs");
const original = readFileSync(source, "utf8");
const tmp = mkdtempSync(join(tmpdir(), "purs-warning-"));
let browser;
// Capture the file, line and column Vite passes to the editor without opening one.
const recorder = join(tmp, "record");
const calls = () => existsSync(recorder + ".calls") ? readFileSync(recorder + ".calls", "utf8").trim().split("\n") : [];
writeFileSync(recorder, '#!/usr/bin/env sh\nprintf "%s:%s:%s\\n" "$1" "$2" "$3" >> "$0.calls"\n', { mode: 0o700 });
process.env.LAUNCH_EDITOR = recorder;

const read = "STRICT_READ_UNTRACKED", unstable = "UNSTABLE_MEMO_OUTPUT";
const at = (line) => "test/dev/Locations.purs:" + line;
async function click(tab, times, id = "increment") {
  for (let i = 0; i < times; i++) await tab.evaluate((id) => { document.getElementById(id).click(); window.flush(); }, id);
}
function assertWarnings(problems, ...codes) {
  assert.deepEqual(problems.map((text) => text.split("]")[0]), codes.map((code) => "[" + code));
}
const action = (tab, name) => tab.getByRole("button", { name, exact: true });
const code = (tab) => tab.locator("aside code").textContent();
async function checkNotice(tab, name, diagnostic, multiple = false) {
  const notice = tab.getByRole("complementary", { name: "Solid diagnostic" });
  assert.equal((await notice.innerText()).split(diagnostic).length, 2);
  assert.equal(await action(tab, "Previous").isVisible(), multiple);
  assert.equal(await action(tab, "Next").isVisible(), multiple);
  for (const [width, height] of [[820, 570], [620, 315], [320, 420], [360, 640]]) {
    await tab.setViewportSize({ width, height });
    const clipped = await notice.evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      const outside = (el) => {
        if (el.closest("nav[hidden]")) return false;
        const rect = el.getBoundingClientRect();
        return rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight ||
          rect.bottom > bounds.bottom || rect.top < bounds.top ||
          !el.contains(panel.getRootNode().elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      };
      return [...panel.querySelectorAll("code,button")].filter(outside).map((el) => el.textContent);
    });
    assert.deepEqual(clipped, [], name + " at " + width + "x" + height);
    assert.equal(await action(tab, name).isVisible(), true);
  }
}
async function launched(line, file = source) {
  const count = expected.push(file + ":" + line);
  for (let i = 0; i < 100 && calls().length < count; i++) await delay(20);
  assert.deepEqual(calls(), expected);
}
const expected = [];

async function withPage(config, run, viewport) {
  const port = await freePort();
  const server = await createServer({
    configFile: false, logLevel: "warn", ...config,
    server: { host: "127.0.0.1", port, strictPort: true },
  });
  let tab, problems;
  try {
    ({ tab, problems } = await open(browser, { timeout: 30000, viewport }));
    await server.listen();
    await run(tab, problems, "http://127.0.0.1:" + port + (config.base ?? ""));
  } catch (error) {
    if (tab) console.error(problems.map((text) => text.slice(0, 130)), await tab.evaluate(() => window.revisions?.map((b) => [b.module, b.revision, b.sites.length])).catch(() => undefined));
    throw error;
  } finally {
    await Promise.all([tab?.context().close(), server.close()]);
  }
}

async function exercise(warningLocations, options = {}, compiled = true) {
  const plugins = solid({ strict: { allow: ["Test.Locations"] }, warningLocations, ...options });
  let edit;
  try {
    await withPage({
      base, cacheDir: join(tmp, "node_modules/.vite-client"),
      optimizeDeps: { entries: ["test/dev/locations-client.js"] },
      plugins: [fixture, ...plugins.filter((plugin) => compiled || plugin.name !== "purs-solid:views")],
    }, run, { width: 360, height: 640 });
  } finally {
    if (edit && existsSync(source) && readFileSync(source, "utf8") === edit) writeFileSync(source, original);
  }

  async function run(tab, problems, url) {
    const posts = [];
    tab.on("request", (req) => { if (req.url() === url + "__purs-solid/open") posts.push(req.headers()["x-purs-site"]); });
    await tab.goto(url);
    await tab.waitForSelector("#increment");
    const editor = warningLocations === "editor";
    const names = options.solid?.sourceNames;
    const owner = warningLocations && compiled && names?.components !== false ? at("18:9") : undefined;
    const memo = warningLocations && names?.primitives !== false ? at("23:13") : owner;
    if (editor) {
      const served = await (await fetch(url + "output/Test.LocationMemos/index.js")).text();
      assert.match(served, /test\/dev\/LocationMemos\.purs:22:49/);
      assert.match(served, /test\/dev\/LocationMemos\.purs:22:16/);
      const inline = served.match(/sourceMappingURL=data:[^,]+,([A-Za-z0-9+/=]+)/);
      assert.ok(inline);
      const map = JSON.parse(Buffer.from(inline[1], "base64"));
      assert.ok(map.sources.some((path) => path.endsWith("LocationMemos.purs")));
      const segments = map.mappings.split(";");
      const registration = served.split("\n").findIndex((line) => line.includes(".register("));
      assert.ok(registration >= 0);
      assert.equal(segments[registration], "");
      assert.ok(segments.slice(registration + 1).some(Boolean));
      assert.equal(await code(tab), owner);
      await checkNotice(tab, "Open enclosing component", read);
      await action(tab, "Open enclosing component").focus();
      await tab.keyboard.press("Enter");
      await launched("18:9");
      await action(tab, "Dismiss").click();
    }
    await click(tab, 6);
    const [runs, events] = await tab.evaluate(() => [window.runs, window.events]);
    assert.deepEqual(runs, { badges: 7, filtered: 1 });
    assert.deepEqual(events.map((e) => [e.code, e.severity, e.loc]), [[read, "warn", owner], [unstable, "warn", memo]]);
    assert.equal(events[1].runs, 4);
    assertWarnings(problems, read, unstable);
    if (editor) {
      assert.equal(await code(tab), memo);
      await checkNotice(tab, "Open memo", unstable);
      assert.equal(posts.length, 1);
      const button = action(tab, "Open memo");
      await button.hover();
      await tab.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await action(tab, "Copy location").click();
      await tab.getByText("Copied", { exact: true }).waitFor();
      assert.equal(await tab.evaluate(() => navigator.clipboard.readText()), memo);
      assert.equal(posts.length, 1);
      await button.click();
      await launched("23:13");
      assert.equal(posts.length, 2);
      const headers = { origin: new URL(url).origin, "X-Purs-Site": posts[1] };
      const post = (extra = {}, method = "POST", query = "") =>
        fetch(url + "__purs-solid/open" + query, { method, headers: { ...headers, ...extra } }).then((res) => res.status);
      assert.equal(await post({}, "GET"), 403);
      assert.equal(await post({ origin: "http://example.org" }), 403);
      assert.equal(await post({ forwarded: "for=127.0.0.1" }), 403);
      assert.equal(await post({}, "POST", "?file=App.purs"), 403);
      assert.equal(await post({ "X-Purs-Site": crypto.randomUUID() + posts[1].slice(36) }), 410);
      assert.equal(await post({ "X-Purs-Site": "file" }), 400);
      await tab.fill("input", "preserved");
      const other = await tab.context().newPage();
      await other.goto(url + "?quiet");
      assert.equal(await code(other), owner);
      const js = resolve("output/Test.Locations/index.js");
      const before = readFileSync(js, "utf8");
      assert.equal(readFileSync(source, "utf8"), original);
      // Move the memo without changing the JS. Both tabs must retire the
      // old links while the mounted memo keeps running.
      const moved = original.replace("  badges <-", "\n\n\n  badges <-");
      writeFileSync(source, moved);
      edit = moved;
      assert.equal(await post(), 410);
      await tab.waitForFunction(() => window.revisions.some((b) => b.sites.some((site) => site.loc.endsWith(":26:13"))));
      await other.locator("purs-solid-warning aside").getByText("Location expired after an edit.", { exact: true }).waitFor();
      assert.match(await other.locator("purs-solid-warning").getByRole("status").textContent(), /Location expired/);
      assert.equal(await other.locator("aside code").count(), 0);
      await other.close();
      assert.equal(await post(), 410);
      assert.equal(await button.count(), 0);
      assert.equal(await tab.locator("aside code").count(), 0);
      assert.equal(readFileSync(js, "utf8"), before);
      assert.equal(await tab.inputValue("input"), "preserved");
      assert.equal(await tab.evaluate(() => window.runs.badges), 7);
      // Change parity to break the streak, then produce four fresh arrays
      // with equal contents to trigger a new warning from the same memo.
      await click(tab, 1, "odd");
      await click(tab, 4);
      assert.equal(await code(tab), at("26:13"));
      await button.click();
      await launched("26:13");
      await tab.reload();
      await tab.waitForSelector("#increment");
      await click(tab, 4);
      assert.equal(await tab.evaluate(() => window.events.at(-1).loc), at("26:13"));
      assertWarnings(problems, read, unstable, unstable, read, unstable);
      // The lazy modules share a filename, memo name and coordinates.
      // Only their directories distinguish the two displayed locations.
      await tab.evaluate(() => window.lazy());
      assert.equal(await code(tab), "test/dev/Space Two/App.purs:11:21");
      await checkNotice(tab, "Open memo", unstable, true);
      await button.click();
      await launched("11:21", resolve("test/dev/Space Two/App.purs"));
      await action(tab, "Previous").click();
      assert.equal(await code(tab), "test/dev/Space One/App.purs:11:21");
      assertWarnings(problems.slice(5), unstable, unstable);
    } else {
      assert.equal(await tab.locator("purs-solid-warning").count(), 0);
      assert.equal(posts.length, 0);
      await tab.goto(url + "?quiet");
      await tab.waitForSelector("#increment");
      await click(tab, 6);
      assert.deepEqual(await tab.evaluate(() => [window.runs.badges, window.events.map((e) => e.code)]), [7, [read]]);
    }
    assert.deepEqual(await tab.evaluate(() => window.semantics()), { initial: 0, reads: 1, cleanups: 1, pending: true, value: 42, threw: true });
    const [error, writes] = await tab.evaluate(() => {
      const start = window.events.length;
      try { window.badWrite(); } catch (e) { return [e.message.slice(0, 60), window.events.slice(start).map((e) => [e.code, e.loc, e.severity])]; }
    });
    assert.match(error, /^\[REACTIVE_WRITE_IN_OWNED_SCOPE\]/);
    const codes = compiled ? ["REACTIVE_WRITE_IN_OWNED_SCOPE", "REACTIVITY_HALTED"] : ["REACTIVE_WRITE_IN_OWNED_SCOPE"];
    assert.deepEqual(writes, codes.map((code) => [code, owner && at(editor ? "37:12" : "34:12"), "error"]));
    await tab.evaluate(() => window.cleanup());
    console.log("warning journeys passed", warningLocations, names, compiled);
  }
}

async function nested() {
  const root = mkdtempSync(resolve("test/dev/host-"));
  try {
    await withPage({
      root, cacheDir: join(tmp, "node_modules/.vite-start"),
      plugins: [solid({ warningLocations: "editor", strict: { allow: ["Test.Locations"] }, start: { app: "Test.Locations", nodeServer: true }, ssr: true })],
    }, run);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  async function run(tab, problems, url) {
    await tab.addInitScript(() => { window.runs = { badges: 0, filtered: 0 }; });
    const response = await tab.goto(url, { waitUntil: "networkidle" });
    assert.ok((await response.text()).includes("increment"));
    assert.equal(await code(tab), at("18:9"));
    await action(tab, "Open enclosing component").click();
    await launched("18:9");
    await tab.click("#increment");
    await tab.waitForFunction(() => document.getElementById("increment").textContent === "2");
    assertWarnings(problems, read);
  }
}

try {
  browser = await launch();
  await notice(browser);
  await exercise("editor");
  await nested();
  await exercise("metadata");
  await exercise(false);
  await exercise("metadata", { solid: { sourceNames: { primitives: false } } });
  await exercise("metadata", { solid: { sourceNames: { components: false } } });
  await exercise("metadata", {}, false);
} finally {
  rmSync(tmp, { recursive: true, force: true });
  await browser?.close();
}
