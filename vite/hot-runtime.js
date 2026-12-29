// Runs in the browser under `vite dev`, for the modules changed by `hot.mjs`.
// Solid's own refresh runtime replaces the components.
import { createComponent } from "solid-js";
import { $$component, $$refresh, $$registry } from "solid-js/refresh";

// A module that ran again is a new object, with the values that didn't change.
const same = (a, b) => a === b || (Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => a[key] === b[key]));

export const hotModule = (hot) => {
  const data = hot.data;
  data.bindings ??= new Map();
  data.components ??= new Map();
  const registry = $$registry();

  // Keeps the value from the last run, unless its source or an import changed.
  const define = (kind, name, signature, imports, create, exported) => {
    const old = data.bindings.get(name);
    if (old && old.kind === kind && old.signature === signature && old.imports.every((module, i) => same(module, imports[i]))) return old;
    if (old && exported && (kind === "value" || old.kind !== kind)) data.changed = true;
    const binding = { kind, signature, imports, value: create(), version: (old?.version ?? 0) + 1 };
    data.bindings.set(name, binding);
    return binding;
  };

  const component = (kind, toView) => (...args) => {
    const [name, , , , , site] = args;
    const { value, version } = define(kind, ...args);
    const options = { signature: String(version) };
    if (site) options.location = site.loc;
    const proxy = $$component(registry, name, ({ props }) => {
      // Solid has installed the component owner here. Tag it before setup can emit a diagnostic.
      site?.enter?.();
      return (kind === "setup" ? value : value(props))();
    }, options);
    // Solid updates the first proxy. Keep the view too, but let future
    // mounts read the location from the latest evaluation of this module.
    let saved = data.components.get(name);
    if (saved?.kind !== kind) {
      saved = { kind };
      saved.view = toView((props) => createComponent(proxy, props, saved.name, saved.loc));
      data.components.set(name, saved);
    }
    saved.name = site && name;
    saved.loc = site?.loc;
    return saved.view;
  };

  return {
    value: (...args) => define("value", ...args).value,
    setup: component("setup", (mount) => () => mount({})),
    component: component("component", (mount) => (props) => () => mount({ props })),
    accept() {
      $$refresh("vite", hot, registry);
      // The modules that import a changed value have to run again too.
      return () => {
        if (data.changed) hot.invalidate();
        data.changed = false;
      };
    },
  };
};
