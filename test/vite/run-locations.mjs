// The positive cases use purs products, including the dictionary specializations
// shared by multiple applications. Run after spago build.
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseAst } from "vite";
import { devServer } from "../../vite/dev.mjs";
import solid from "purs-solid/vite";
import { readBindings, makeHot } from "../../vite/hot.mjs";
import { instrument, matchSites, position } from "../../vite/sites.mjs";
import { categories, snapshotReader, locations } from "../../vite/locations.mjs";
import { findViews } from "../../vite/views.mjs";

const settings = (mode, sourceNames) => categories(mode, { solid: { sourceNames } });
for (const value of ["true", true, null, {}, "console"])
  assert.throws(() => solid({ warningLocations: value }), /false, "metadata" or "editor"/);
assert.equal(categories("editor", { dev: false }), undefined);
assert.equal(settings(false), undefined);
assert.equal(settings("metadata").editor, false);
for (const disabled of [false, { locations: false }, { components: false, primitives: false }])
  assert.equal(settings("editor", disabled), undefined);
assert.equal(settings("editor", { components: false }).primitives, true);
assert.equal(settings("editor", { primitives: false }).components, true);
const plugins = (options) => solid(options).map((plugin) => plugin.name);
assert.deepEqual(plugins({}), plugins({ warningLocations: false }));
const plugin = solid({ warningLocations: "editor" }).find((p) => p.name === "purs-solid:warnings");
assert.equal(plugin.apply({}, { command: "serve", isPreview: true }), false);
assert.equal(plugin.apply({}, { command: "build" }), false);

// Save again while the first compile is running. Even if it finishes before
// the second save's timer fires, only the second compile may publish locations.
async function compiler(mode, enabled) {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const done = Promise.withResolvers(), results = [];
  const runs = [], publications = [];
  let notify;
  const locations = enabled && {
    start() {}, invalidate() {}, product() {},
    refresh(success) { publications.push(success); done.resolve(); },
  };
  const ok = { code: 0, output: '{"warnings":[],"errors":[]}' };
  const run = async (command, args) => {
    if (command === "spago") return { code: 0, output: "dev/**/*.purs" };
    runs.push(args);
    if (runs.length === 1) return ok;
    const pending = Promise.withResolvers();
    results.push(pending);
    (runs.length === 2 ? first : second).resolve();
    return pending.promise;
  };
  const { plugin } = devServer(() => ({ dir: resolve("test"), backend: true }), /index\.js$/, locations || undefined, run);
  await plugin.config({}, { mode });
  const flags = enabled && mode !== "test" ? ["--codegen", "js,corefn,sourcemaps"] : [];
  assert.deepEqual(runs[0], ["compile", "--json-errors", ...flags, "dev/**/*.purs"]);
  if (!flags.length) return;
  plugin.configureServer({
    config: { logger: console },
    watcher: { add() {}, on(_, callback) { notify = callback; } },
    environments: { client: { hot: { on() {} } } },
  });
  const save = () => notify("change", resolve("test/dev/Locations.purs"));
  save();
  await first.promise;
  save();
  results[0].resolve(ok);
  await second.promise;
  assert.deepEqual(publications, []);
  results[1].resolve(ok);
  await done.promise;
  assert.deepEqual(publications, [true]);
  assert.deepEqual(runs, [runs[0], runs[0], runs[0]]);
}
await compiler("development", false);
await compiler("test", true);
await compiler("development", true);

const files = JSON.parse(readFileSync("output/cache-db.json"));
const text = (file) => readFileSync(file, "utf8");
const fixture = (name) => {
  const file = Object.keys(files[name]).find((file) => file.endsWith(".purs"));
  const dir = resolve("output", name);
  const id = join(dir, "index.js");
  const input = text(id), source = text(file), core = JSON.parse(text(join(dir, "corefn.json")));
  return { id, file, input, source, core, ...matchSites(input, core, source) };
};

// Keep the expected positions independent of the matcher. When an example
// moves, check the tokens in the PureScript source before updating the list.
const owners = [], memos = [];
let authoredOwners = 0, plain = 0;
for (const [module, paths] of Object.entries(files)) {
  if (!Object.keys(paths).some((file) => /^(examples|site)\/src\/.*\.purs$/.test(file) && existsSync(file))) continue;
  const { input, source, sites, authored } = fixture(module);
  plain += findViews(parseAst(input)).size;
  authoredOwners += authored.filter(({ op }) => ["component", "setup"].includes(op)).length;
  for (const { op, name, binder, line, column, dict } of sites) {
    assert.equal(source.split("\n")[line - 1].slice(column - 1, column - 1 + op.length), op);
    (dict ? memos : owners).push([module, binder ?? name, line, column].join(":"));
  }
}
assert.deepEqual(memos.sort(), [
  "Examples.Counter:trend:22:12", "Examples.TodoMVC:hasTodos:90:15", "Examples.TodoMVC:remaining:91:16", "Site.Samples:phrase:121:13",
]);
assert.deepEqual(owners.sort(), [
  "Bench.Rows:app:63:7", "Examples.Counter:counterApp:18:14", "Examples.HackerNews.App:notFound:136:12",
  "Examples.Hydration.App:app:25:7", "Examples.SolidSite.Actions:app:37:7", "Examples.SolidSite.Projections:app:25:7",
  "Examples.SolidSite.Sierpinski:app:84:7", "Examples.SolidSite.Stores:app:25:7",
  "Examples.StartMode.App:app:32:7", "Examples.StartMode.App:home:42:8",
  "Site.Samples:counter:33:11", "Site.Samples:stepper:61:11", "Site.Samples:user:76:8", "Site.Samples:app:99:7",
  "Site.Samples:greeter:119:11", "Site.Samples:todoStore:143:13", "Site.Samples:likes:165:9", "Site.Samples:hello:185:9",
].sort());
assert.deepEqual([authoredOwners, plain], [29, 7]);
console.log("Site coverage: 4/4 memos, 18/18 directly replaceable owners, 11/29 other owner shapes and 7 plain views excluded, 0 incorrect");

// The planet in sharedOptions takes two UTF-16 units. The two calls in
// pair share a line and must resolve to different columns.
const extra = fixture("Test.LocationMemos");
assert.deepEqual(extra.sites.map(({ line, column }) => [line, column]).sort(([a],[b]) => a-b),
  [[11,10], [17,21], [18,10], [22,16], [22,49], [25,24], [29,16]]);
assert.equal(extra.sites.find((site) => site.name === "asynchronous").dict.property.name, "trackedAsync");
assert.equal(new Set(extra.sites.map((site) => site.key)).size, 7);
assert.equal(readBindings(extra.input), null);
const lines = ["\t🪐 R.createMemo"];
assert.deepEqual(position(lines, { start: [1, 4], end: [1, 16] }, "createMemo"), { line: 1, column: 7 });
for (const span of [[0, 0, 0, 0], [1, 4, 1, 3], [1, 4, 1, 17], [1, 8, 1, 9], [1, 4, 2, 1]])
  assert.equal(position(lines, { start: span.slice(0, 2), end: span.slice(2) }, "createMemo"), undefined);

const { id, input, core, source, sites } = fixture("Test.Locations");
const matched = (code, data = core) => matchSites(code, data, source.replaceAll("\n", "\r\n")).sites.map((s) => s.binder).filter(Boolean);
assert.deepEqual(matched(input), ["badges", "filtered"]);
assert.deepEqual(matched(input, { ...core, decls: [...core.decls, ...core.decls] }), []);
assert.deepEqual(matched(input.replace("function (badges)", "function (createMemo)")), ["filtered"]);
assert.deepEqual(matched(input.replace("createMemo(parity)", "createMemo")), ["filtered"]);
assert.deepEqual(matched(input.replace("createMemo(parity)", "createMemo(other)")), ["filtered"]);
assert.deepEqual(matched(input.replace("createMemo(parity)", '"createMemo(parity)" /* createMemo(parity) */')), ["filtered"]);
assert.deepEqual(matched(input.replace("../Solid.Reactivity/", "../Foreign.Reactivity/")), []);
assert.deepEqual(matched(input.replace("return bind(createMemo(parity))", "bind(createMemo(parity))(function (badges) {}); return bind(createMemo(parity))")), ["filtered"]);
const recursive = structuredClone(core);
recursive.decls = [{ bindType: "Rec", binds: recursive.decls }];
assert.deepEqual(matched(input, recursive), []);
const clean = readBindings(input);
const withString = input + '\nconst userString = "test/dev/Locations.purs:18:9";';
const edited = instrument(withString, id, sites.map((s) => ({ ...s, location: { loc: "App.purs:" + s.line + ":" + s.column } })), { sites: [] });
const hot = makeHot(edited.code, clean, edited.owners);
assert.ok(hot.includes('const userString = "test/dev/Locations.purs:18:9";'));
assert.ok([...clean.bindings.values()].every(({ signature }) => hot.includes(signature)));
assert.ok(edited.map.mappings.startsWith(";;"));
parseAst(hot);

const root = mkdtempSync(join(tmpdir(), "purs-solid locations "));
try {
  const dir = join(root, "output/Test.Locations"), js = join(dir, "index.js");
  const file = join(root, "test/dev/Locations.purs"), db = join(root, "output/cache-db.json");
  const map = js + ".map", corefn = join(dir, "corefn.json");
  const records = { "Test.Locations": files["Test.Locations"] };
  const ambiguous = { "Test.Locations": { ...files["Test.Locations"], "Other.purs": [] } };
  const config = { server: { fs: { strict: true, allow: [root] } }, fsDenyGlob: () => false, safeModulePaths: new Set() };
  let roots = [join(root, "test")];
  const read = snapshotReader(root, () => roots, config);
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(dir, { recursive: true });
  const restore = () => {
    writeFileSync(db, JSON.stringify(records));
    writeFileSync(file, source);
    for (const part of ["externs.cbor", "corefn.json", "index.js", "index.js.map"])
      writeFileSync(join(dir, part), readFileSync(join(dirname(id), part)));
  };
  restore();
  assert.equal(read(js).sites.length, 4);
  for (const [bad, value, reason] of [
    [file, source + " ", "digest"], [js, input.replace("index.js.map", "other.map"), "javascript"], [corefn, "{", "unreadable"],
    [db, JSON.stringify(ambiguous), "cache"],
    [db, "{}", "cache"], [map, "{}", "map"], [corefn, JSON.stringify({ ...core, moduleName: ["Wrong"] }), "corefn"],
    [corefn, JSON.stringify({ ...core, builtWith: "unknown" }), "corefn"],
    [corefn, JSON.stringify({ ...core, reExports: { Server: ["useServer"] } }), "corefn"],
  ]) {
    writeFileSync(bad, value);
    if (bad === js) writeFileSync(map, text(map));
    assert.equal(read(js).reason, reason);
    restore();
  }
  utimesSync(map, 1, 1);
  assert.equal(read(js).reason, "stale");
  rmSync(map);
  assert.equal(read(js).reason, "unreadable");
  restore();
  rmSync(file);
  symlinkSync(resolve("test/dev/Locations.purs"), file);
  assert.equal(read(js).reason, "source");
  rmSync(file);
  restore();
  config.fsDenyGlob = () => true;
  assert.equal(read(js).reason, "source");
  config.fsDenyGlob = () => false;
  roots = [join(root, "tests")];
  assert.equal(read(js).reason, "source");
  roots = [join(root, "test")];
  assert.equal(read(js).sites.length, 4);

  const sent = [], changes = [];
  let middleware;
  const server = {
    config: { root: join(root, "test/dev/Host"), base: "/", server: {} },
    environments: { client: { config, hot: { send: ({ data }) => sent.push(data) }, moduleGraph: { onFileChange: (path) => changes.push(path) } } },
    middlewares: { use: (fn) => { middleware = fn; } },
    httpServer: { once() {}, address: () => ({ address: "127.0.0.1" }) },
  };
  const registry = locations(settings("editor"));
  registry.start(server, root, () => roots, false);
  assert.equal(registry.transform('"use server";' + input, js), undefined);
  const transformed = registry.transform(input, js).code;
  assert.equal(registry.render(js, transformed).owners.size, 2);
  assert.equal(registry.render(js, input), undefined);
  assert.ok(transformed.includes("../Locations.purs:18:9"));
  const registration = (code) => JSON.parse(code.match(/\.register\((.*)\);/)[1]);
  const latest = () => registration(registry.transform(input, js).code);
  const batch = registration(transformed);
  const destination = "/__open-in-editor?file=" + file + ":18:9";
  const open = (batch) => {
    const ref = [batch.session, batch.sites[0].id, batch.revision].join("/");
    const request = { method: "POST", url: "/__purs-solid/open", headers: { host: "localhost:3000", origin: "http://localhost:3000", "x-purs-site": ref }, socket: { localPort: 3000, localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" } };
    let status;
    middleware(request, { writeHead(code) { status = code; return { end() {} }; } }, () => { status = decodeURIComponent(request.url); });
    return status;
  };
  assert.equal(open(batch), destination);
  for (let i = 0; i < 20; i++) {
    registry.invalidate(file);
    registry.refresh(false);
    assert.equal(open(batch), 410);
    assert.equal(sent.at(-1).sites.length, 0);
    registry.refresh(true);
    assert.equal(sent.at(-1).sites.length, 4);
    assert.deepEqual(sent.at(-1).sites, batch.sites);
    assert.equal(open(batch), 410);
  }
  // An external build can race a request from another tab. The transform
  // must publish the replacement to clients that already saw expiration.
  writeFileSync(map, text(map) + "\n");
  registry.product(map);
  const secondTab = registry.transform(input, js);
  registry.refresh(false);
  const afterBuild = registration(secondTab.code);
  assert.deepEqual(sent.at(-1), afterBuild);
  assert.equal(open(afterBuild), destination);
  // An out-of-order transform must not replace the current revision.
  assert.equal(registry.transform(input.replace("parity", "stale"), js), undefined);
  assert.equal(open(afterBuild), destination);
  function updateCache(value) {
    writeFileSync(db, JSON.stringify(value));
    registry.product(db);
    registry.refresh(false);
  }
  updateCache({});
  assert.equal(sent.at(-1).sites.length, 0);
  const invalidations = changes.length;
  registry.refresh(false);
  assert.equal(changes.length, invalidations);
  updateCache(records);
  const restored = sent.at(-1);
  assert.equal(open(restored), destination);
  updateCache(ambiguous);
  assert.equal(open(restored), 410);
  assert.equal(sent.at(-1).sites.length, 0);
  updateCache(records);
  const last = sent.at(-1);
  assert.equal(last.sites.length, 4);
  updateCache({ ...records, Other: {} });
  assert.equal(sent.at(-1), last);
  registry.invalidate(join(root, "test/Unrelated.purs"));
  assert.equal(open(last), 409);
  registry.refresh(true);
  assert.equal(open(last), destination);
  server.config.server.host = "0.0.0.0";
  assert.equal(open(last), 403);
  server.config.server.host = "127.0.0.1";
  writeFileSync(file, source + " ");
  assert.equal(open(last), 410);
  restore();
  registry.product(map);
  rmSync(map);
  registry.refresh(false);
  assert.equal(open(last), 410);
  restore();
  registry.refresh(false);
  const next = latest();
  assert.notEqual(next.sites[0].id, batch.sites[0].id);
  const changed = input.replace("createMemo(parity)", "createMemo( parity )");
  registry.invalidate(file);
  writeFileSync(js, changed);
  writeFileSync(map, text(map));
  registry.refresh(true);
  const replaced = sent.at(-1);
  assert.notEqual(replaced.sites.find((site) => site.loc.endsWith(":23:13")).id, next.sites.find((site) => site.loc.endsWith(":23:13")).id);
  assert.equal(open(next), 410);
  registry.invalidate(file, true);
  assert.equal(open(replaced), 410);
  assert.ok(changes.includes(js));
  restore();
  registry.refresh(true);
  const renewed = latest();
  assert.notEqual(renewed.sites[0].id, next.sites[0].id);
  registry.invalidate();
  roots = [];
  registry.refresh(true);
  assert.equal(open(renewed), 410);
  assert.equal(registry.transform(input, js), undefined);
  roots = [join(root, "test")];
  registry.invalidate();
  registry.refresh(true);
  assert.ok(registry.transform(input, js));
  registry.close();
  registry.start(server, root, () => roots, false);
  assert.equal(open(next), 410);
  // Vite can warm the client graph before binding its HTTP socket.
  const callbacks = {};
  let listening = false;
  const warm = { ...server, httpServer: {
    once(event, callback) { callbacks[event] = callback; },
    address: () => listening ? { address: "127.0.0.1" } : null,
  } };
  registry.start(warm, root, () => roots, false);
  assert.equal(latest().local, false);
  const beforeListen = changes.length;
  listening = true;
  callbacks.listening?.();
  assert.equal(changes.length, beforeListen + 1);
  const ready = latest();
  assert.equal(ready.local, true);
  // During an inline Vite restart the new server is configured before the
  // old server finishes closing. Both use the same plugin objects.
  const restarted = { ...server, environments: { client: { ...server.environments.client } } };
  registry.start(restarted, root, () => roots, false);
  const fresh = latest();
  assert.notEqual(fresh.session, ready.session);
  callbacks.close();
  registry.close(warm.environments.client);
  assert.equal(open(ready), 410);
  assert.equal(open(fresh), destination);
  registry.close();
  console.log("Snapshot, transform and revision checks passed");
} finally {
  rmSync(root, { force: true, recursive: true });
}
