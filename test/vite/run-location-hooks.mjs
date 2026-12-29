// Isolate the arguments passed to Solid. The browser suite uses the real
// development runtime and tests what happens to owners and diagnostics.
import assert from "node:assert/strict";
import { createServer } from "vite";

const doubles = {
  "@solidjs/vite-plugin": "export const forwarded = []; export default (options) => { forwarded.push(options); };",
  "solid-js": "export const createComponent = (proxy, props, name, loc) => ({ proxy, props, name, loc });",
  "solid-js/refresh": `
    export const $$registry = () => ({});
    export const $$refresh = () => {};
    export const $$component = (_, name, render, options) => ({ name, render, options });
  `,
};

const server = await createServer({
  configFile: false,
  logLevel: "error",
  ssr: { noExternal: ["@solidjs/vite-plugin", "solid-js"] },
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  plugins: [{
    name: "test-solid-hooks",
    enforce: "pre",
    resolveId(id) { if (Object.hasOwn(doubles, id)) return "\0" + id; },
    load(id) { if (id.startsWith("\0")) return doubles[id.slice(1)]; },
  }],
});
try {
  const { default: solid } = await server.ssrLoadModule("/vite/index.mjs");
  const { forwarded } = await server.ssrLoadModule("@solidjs/vite-plugin");
  for (const warningLocations of [false, "metadata", "editor"]) {
    solid({ warningLocations, observe: true, diagnostics: false, start: { devtools: false } });
    const options = forwarded.at(-1);
    assert.ok(!("warningLocations" in options));
    assert.deepEqual([options.observe, options.diagnostics, options.start.devtools], [true, false, false]);
  }

  const { hotModule } = await server.ssrLoadModule("/vite/hot-runtime.js");
  for (const kind of ["setup", "component"]) {
    const hot = { data: {} };
    const evaluate = (signature, loc) => hotModule(hot)[kind]("panel", signature, [], () => () => null, true, loc && { loc });
    const first = evaluate("a", "App.purs:9:4");
    const mount = () => kind === "setup" ? first() : first("value")();
    const old = mount();
    assert.equal(old.proxy.options.location, "App.purs:9:4");
    assert.equal(evaluate("b", "App.purs:11:4"), first);
    const fresh = mount();
    assert.equal(fresh.proxy, old.proxy);
    assert.deepEqual(fresh.props, kind === "setup" ? {} : { props: "value" });
    assert.equal(fresh.name, "panel");
    assert.equal(fresh.loc, "App.purs:11:4");
    assert.equal(old.loc, "App.purs:9:4");
    assert.equal(evaluate("c"), first);
    assert.equal(mount().loc, undefined);
  }
} finally {
  await server.close();
}
console.log("Private settings and retained views passed");
