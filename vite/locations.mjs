import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFileLoadingAllowed, normalizePath } from "vite";
import { under, withoutSourceMap } from "./dev.mjs";
import { instrument, matchSites, runtime } from "./sites.mjs";
import { canOpen, editor } from "./editor.mjs";

const client = fileURLToPath(new URL("./warnings.js", import.meta.url));
const products = ["externs.cbor", "corefn.json", "index.js", "index.js.map"];
const productFiles = (id) => products.map((part) => path.join(path.dirname(id), part));
function stamp(file) {
  try { return statSync(file, { bigint: true, throwIfNoEntry: false })?.ctimeNs; }
  catch { return undefined; }
}
const productStamp = (id) => productFiles(id).map(stamp).join(":");
const hash = (bytes) => createHash("sha512").update(bytes).digest("hex");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));

// A JS-only compile can update the source hash while leaving old CoreFn
// and source maps on disk. Check the outputs together before matching calls.
export function snapshotReader(workspace, roots, config) {
  const output = path.join(workspace, "output");
  const database = path.join(output, "cache-db.json");
  let cache, version;
  function lookup(name) {
    const current = stamp(database);
    if (!cache || !current || version !== current) {
      cache = json(database);
      version = current;
    }
    const record = cache[name];
    const paths = Object.keys(record ?? {}).filter((key) => key.endsWith(".purs"));
    if (paths.length === 1) return { source: paths[0], sourceHash: record[paths[0]][1] };
  }

  return (id) => {
    try {
      const dir = path.dirname(id), name = path.basename(dir);
      if (id !== path.join(output, name, "index.js") || realpathSync(dir) !== dir) return { reason: "output" };
      const record = lookup(name);
      if (!record) return { reason: "cache" };
      const { source, sourceHash } = record;
      const file = path.resolve(workspace, source);
      const relative = normalizePath(path.relative(workspace, file));
      if (!under(workspace, file) || realpathSync(file) !== file || !statSync(file).isFile() ||
          !roots().some((root) => under(root, file)) || /(^|\/)(node_modules|\.spago|output(-es)?|generated)(\/|$)/.test(relative) ||
          /[:?#\x00-\x1f]/.test(relative) || !isFileLoadingAllowed(config, normalizePath(file))) return { reason: "source" };
      const bytes = readFileSync(file);
      if (hash(bytes) !== sourceHash) return { reason: "digest" };
      const times = productFiles(id).map((product) => {
        if (realpathSync(product) !== product) throw new Error("linked output");
        return statSync(product, { bigint: true }).mtimeNs;
      });
      // None of the outputs may predate externs.cbor, and the map must
      // be at least as recent as the JS it describes.
      if (times.some((time) => time < times[0]) || times[3] < times[2]) return { reason: "stale" };
      const raw = readFileSync(id, "utf8");
      if (!/^\/\/# sourceMappingURL=index\.js\.map\r?$/m.test(raw)) return { reason: "javascript" };
      const code = withoutSourceMap(raw);
      // The map checks source identity. CoreFn supplies the call positions.
      const map = json(path.join(dir, "index.js.map"));
      if (map.version !== 3 || map.file !== "index.js" || map.sourceRoot || !Array.isArray(map.sources) ||
          map.sources.length !== 1 || path.resolve(dir, map.sources[0]) !== file ||
          typeof map.mappings !== "string" || !/^[A-Za-z0-9+/;,]+$/.test(map.mappings)) return { reason: "map" };
      const coreText = readFileSync(path.join(dir, "corefn.json"), "utf8");
      const core = JSON.parse(coreText);
      if (core.builtWith !== "0.15.17" || !Array.isArray(core.decls) || core.moduleName.join(".") !== name ||
          core.modulePath !== source || Object.values(core.reExports).some((names) => names.includes("useServer")))
        return { reason: "corefn" };
      const { sites } = matchSites(code, core, bytes.toString("utf8"));
      // One shared database changes on unrelated compiles too. Reuse this
      // module's parsed products as long as its source record still matches.
      const current = () => {
        try {
          const row = lookup(name);
          return row?.source === source && row.sourceHash === sourceHash;
        } catch { return false; }
      };
      return { file, relative, sites, code, current, digest: hash(JSON.stringify([sourceHash, coreText, code, map])) };
    } catch {
      return { reason: "unreadable" };
    }
  };
}

export function categories(mode, options) {
  if (![false, "metadata", "editor"].includes(mode))
    throw new TypeError('warningLocations must be false, "metadata" or "editor"');
  const names = options.solid?.sourceNames;
  if (!mode || options.dev === false || names === false || names?.locations === false) return;
  const components = names?.components !== false;
  const primitives = names?.primitives !== false;
  if (components || primitives) return { components, primitives, editor: mode === "editor", fullDocument: !!options.start };
}

// Track the server's client graph, including Vite's warmup requests.
// A site ID can survive a move. A click belongs to one displayed revision,
// which expires as soon as the edit starts.
export function locations(settings) {
  const entries = new Map();
  let server, read, session, output;
  let revision = 0, pending = false, databaseChanged = false;
  const send = (data) => server.environments.client.hot.send({ type: "custom", event: "purs-solid:locations", data });
  const invalidateModule = (id) => server.environments.client.moduleGraph.onFileChange(normalizePath(id));
  function forget(id) {
    entries.delete(id);
    invalidateModule(id);
  }
  function expire(entry) {
    if (entry.dirty) return;
    entry.dirty = true;
    if (entry.batch) send({ ...entry.batch, revision: ++revision, sites: [] });
  }
  function publish(id, snapshot) {
    const previous = entries.get(id);
    if (previous?.batch) expire(previous);
    if (!previous) server.watcher?.add(productFiles(id));
    const entry = { ...snapshot, sites: [], stamp: productStamp(id) };
    entries.set(id, entry);
    if (snapshot.reason) return entry;
    const module = path.basename(path.dirname(id));
    // Solid resolves loc from the Vite root. The notice shows paths from
    // the workspace root, which can be several directories above it.
    const native = normalizePath(path.relative(server.config.root, snapshot.file));
    if (settings.editor) entry.batch = { session, module, revision: ++revision, local: canOpen(server), sites: [] };
    const prior = entry.batch && previous?.file === entry.file ? new Map(previous.sites.map((s) => [s.key, s])) : null;
    for (const site of snapshot.sites) {
      const kind = site.dict ? "memo" : "component";
      if (site.dict ? !settings.primitives : !settings.components) continue;
      const suffix = ":" + site.line + ":" + site.column;
      const location = { loc: native + suffix };
      // A retained owner can follow the same call to a new line. A different
      // expression in the same binding needs a fresh ID.
      const expression = snapshot.code.slice(site.node.start, site.node.end);
      if (entry.batch) {
        const old = prior?.get(site.key);
        location.id = old?.expression === expression ? old.location.id : randomUUID();
        entry.batch.sites.push({ ...location, kind, display: snapshot.relative + suffix });
      }
      entry.sites.push({ ...site, expression, location });
    }
    // A transform in a second tab can win the race with the debounced
    // refresh. In either case all clients need the same replacement.
    if (previous && entry.batch) send(entry.batch);
    return entry;
  }
  function close(environment) {
    if (environment && environment !== server?.environments.client) return;
    entries.clear();
    server = read = session = undefined;
    pending = databaseChanged = false;
  }

  // Keep the last check and the middleware handoff synchronous. Even if a
  // file watcher hasn't fired, a changed source or sidecar expires this click.
  function resolveTarget(token, id, rev) {
    if (session !== token) return;
    for (const [file, entry] of entries) {
      if (entry.dirty || entry.batch?.revision !== rev) continue;
      const site = entry.sites.find((candidate) => candidate.location.id === id);
      if (!site) return;
      // Another module may be compiling. Keep this reference usable once
      // the build finishes, but don't dispatch or buffer the request.
      if (pending) return false;
      const current = read(file);
      if (current.file !== entry.file || current.digest !== entry.digest || entry.stamp !== productStamp(file)) return;
      return entry.file + ":" + site.line + ":" + site.column;
    }
  }

  return {
    active: false,
    start(devServer, workspace, roots, failed) {
      // Vite restarts inline configurations with the same plugin objects.
      // It configures the next server before closing the previous one.
      close();
      server = devServer;
      output = path.join(workspace, "output");
      read = snapshotReader(workspace, roots, server.environments.client.config);
      server.watcher?.add(path.join(output, "cache-db.json"));
      pending = failed;
      session = randomUUID();
      const client = server.environments.client;
      if (settings.editor) {
        editor(server, resolveTarget);
        server.httpServer?.once("listening", () => {
          if (client !== server?.environments.client || !canOpen(server)) return;
          // A warmup transform cannot yet verify the bound socket. Evict
          // those cached responses before the first browser request.
          for (const [id, entry] of entries) {
            if (entry.batch?.local === false) forget(id);
          }
        });
      }
      server.httpServer?.once("close", () => close(client));
    },
    invalidate(file, removed = false) {
      pending = true;
      for (const [id, entry] of entries) {
        if (file && entry.file && entry.file !== file) continue;
        expire(entry);
        if (removed && entry.file === file) forget(id);
      }
    },
    product(file) {
      if (!server || !under(output, file)) return false;
      if (file === path.join(output, "cache-db.json")) {
        databaseChanged = true;
        return true;
      }
      const id = path.join(path.dirname(file), "index.js");
      const entry = entries.get(id);
      if (!entry || !products.includes(path.basename(file))) return false;
      if (entry.stamp !== productStamp(id)) expire(entry);
      return true;
    },
    refresh(compiled) {
      if (!server) return;
      // Watchers can fire while purs is writing. After a source edit only
      // a successful compile can make locations available again.
      if (compiled) pending = false;
      if (pending) return;
      for (const [id, entry] of entries) {
        if (databaseChanged && entry.current && !entry.current()) expire(entry);
        if (!entry.dirty && !entry.reason) continue;
        const next = read(id);
        publish(id, next);
        if (entry.digest !== next.digest || entry.dirty) invalidateModule(id);
      }
      databaseChanged = false;
    },
    transform(input, id) {
      if (!server || input.startsWith('"use server"') || !input.includes("../Solid.")) return;
      const candidate = (settings.components && input.includes("../Solid.Component/")) ||
        (settings.primitives && input.includes("../Solid.Reactivity/") && input.includes(".createMemo"));
      if (!candidate || !under(output, id) || /[/\\]Solid(?:\.|[/\\])/.test(id.slice(output.length))) return;
      let entry = entries.get(id);
      const code = withoutSourceMap(input);
      if (!entry || entry.dirty || entry.reason || entry.code !== code || entry.stamp !== productStamp(id) || !entry.current()) {
        if (pending) {
          if (!entry) publish(id, { reason: "compiling" });
          return;
        }
        const next = read(id);
        // A transform started before the rebuild can still carry the old JS.
        if (!next.reason && next.code !== code) return;
        entry = publish(id, next);
      }
      if (entry.reason || (!settings.editor && !entry.sites.length)) return;
      const result = instrument(input, id, entry.sites, entry.batch);
      entry.render = { clean: input, edited: result.code, owners: result.owners };
      return { code: result.code, map: result.map };
    },
    render(id, code) {
      // An earlier transform of this module may still be awaiting JSX
      // lowering when a newer edit arrives. Never mix their owner arguments.
      const render = entries.get(id)?.render;
      if (render?.edited === code) return render;
    },
    resolve(source) {
      if (server && settings.editor && source === runtime) return "\0" + runtime;
    },
    load(id) {
      if (server && settings.editor && id === "\0" + runtime) return `
        import { DEV, OBSERVE, getOwner } from "solid-js";
        import { warnings } from ${JSON.stringify(client)};
        export const { register, compute, component } = warnings(
          { DEV, OBSERVE, getOwner }, import.meta.hot, import.meta.env.BASE_URL, ${settings.fullDocument}
        );
      `;
    },
    close,
  };
}
