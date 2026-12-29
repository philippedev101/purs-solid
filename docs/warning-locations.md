# Warning locations

During development, the Vite plugin can show where a Solid warning came from in your PureScript source. Use purs 0.15.17 and Solid's development runtime. No PureScript annotations are required.

```js
import { defineConfig } from "vite";
import solid from "purs-solid/vite";

export default defineConfig({
  plugins: [solid({ warningLocations: "editor" })],
});
```

- `"editor"` adds a notice to the page. Open a verified location in your editor, copy its workspace-relative path and coordinates, or follow the link to Solid's guide. The browser still controls links in its own console.
- `"metadata"` supplies Solid's native `loc` without the notice or editor endpoint. Use it with the console, the Start toolbar or your own diagnostics listener.
- `false` is the default. Builds and preview skip the feature in every mode.

## Where the notice appears

The notice sits beside a top-level `#app`, `#main` or `#root`. For another host or a full-document Start app, reserve an empty `<div id="purs-solid-warnings"></div>` in the document. Without a safe place to mount, native locations still work.

Use the arrows to move between findings. Choose **Minimize** or press Escape while the notice has focus to get it out of the way. Select the diagnostic count to bring it back. **Dismiss** removes the current finding.

## Where a warning takes you

### An untracked read

A call to `liftSetup (get count)` during setup can trigger `STRICT_READ_UNTRACKED`. **Open enclosing component** takes you to the owning `setup` or `component` call. The read can be anywhere inside that owner. If you meant to take a snapshot, use `sample count`.

This warning works without attribution. **Open enclosing memo** likewise identifies the surrounding memo. If the plugin can't verify a location, the notice shows the message without an editor action.

### A memo that keeps returning equal arrays

Consider an observed memo in a `setup` block.

```purescript
  let parity = (\n -> [ n `mod` 2 ]) <$> count
  badges <- createMemo parity
```

Increase the counter by two on each update. The array has the same contents each time, but each evaluation creates a new array. Solid's optional attribution checks can report `UNSTABLE_MEMO_OUTPUT` after four such updates.

To try it, enable attribution in the client before creating the reactive graph. The plugin leaves attribution up to you.

```js
if (import.meta.env.DEV) {
  const { attribution } = await import("solid-js/attribution");
  const release = attribution.enable({ values: "none", log: false });
  import.meta.hot?.dispose(release);
  // Call release() when you finish profiling this graph.
}
```

**Open memo** takes you to the `createMemo` call. If equal arrays should skip updates, try `createMemoWith { equals: eqEquality } parity` for an `Array Int`. The plugin preserves existing names, comparators and lazy options.

## Troubleshooting

- **The editor doesn't open.** Vite launches the editor on the development machine. Set `LAUNCH_EDITOR` before starting Vite if automatic detection fails. **Open requested** confirms the request. Some editors interpret one-based UTF-16 columns differently or ignore them. You can also copy the location.
- **Only Copy is available.** Exposed servers and proxy configurations get copy only. Use `"metadata"` on a forwarded port because forwarding can look local.
- **A location expired after an edit.** Old actions expire on save. A new warning from a retained memo can point to its moved line while Solid still prints the original location. Reload to refresh native locations. Nested Vite roots can produce native paths like `../App.purs`.
- **A warning has no location.** The plugin recognizes direct top-level component forms supported by hot replacement and calls to `createMemo` and `createMemoWith`. Nested factories, plain element views and unusual compiler output may have no location. Only workspace files permitted by Vite can be opened.
- **Locations are missing throughout the app.** Check that `dev`, `solid.sourceNames`, its `locations` flag and the relevant `components` or `primitives` category are enabled. The plugin asks purs for JS, CoreFn and source maps under `output` even when production uses purs-backend-es. After a JS-only external compile, save the source in Vite or run a complete Spago build to restore matching artifacts. Keep strict checks and filesystem restrictions in place.
