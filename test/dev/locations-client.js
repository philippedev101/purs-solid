import { render } from "@solidjs/web";
import { OBSERVE, flush } from "solid-js";
import { attribution } from "solid-js/attribution";
import { panel, badWrite } from "../../output/Test.Locations/index.js";

window.runs = { badges: 0, filtered: 0 };
window.events = [];
window.flush = flush;
window.revisions = [];
import.meta.hot.on("purs-solid:locations", (batch) => window.revisions.push(batch));
const stop = OBSERVE.diagnostics.subscribe(({ code, loc, severity, ownerPath, message }) => {
  if (severity !== "info") window.events.push({ code, loc, severity, ownerPath, message, runs: window.runs.badges });
});
// The app opts into attribution. The quiet run checks that the plugin
// leaves it off while ordinary diagnostics still work.
const release = location.search.includes("quiet") ? null : attribution.enable({ log: false, values: "none", hotTime: false, wastedRecompute: false });
const dispose = render(panel, document.getElementById("main"));
flush();
window.badWrite = () => render(badWrite, document.createElement("div"));
window.cleanup = () => { dispose(); stop(); release?.(); };

import { createEffect, createMemo, createRoot, createSignal, resolve } from "solid-js";
import { asynchronous, withCleanup } from "../../output/Test.LocationMemos/index.js";

window.lazy = async () => {
  const modules = await Promise.all([import("../../output/Test.LazyOne/index.js"), import("../../output/Test.LazyTwo/index.js")]);
  for (const { make } of modules) {
    const [count, write] = createSignal(0);
    const dispose = createRoot((stop) => {
      const memo = make(() => [count() % 2])();
      createEffect(memo, () => {});
      return stop;
    });
    flush();
    for (let i = 1; i <= 4; i++) { write(i * 2); flush(); }
    dispose();
  }
};

window.semantics = async () => {
  let reads = 0, cleanups = 0, initial;
  const dispose = createRoot((stop) => {
    const memo = withCleanup(() => { cleanups++; })(() => ++reads)();
    initial = reads;
    createEffect(memo, () => {});
    return stop;
  });
  flush();
  dispose();
  flush();
  const deferred = Promise.withResolvers();
  let resolveValue, fail, settled = false;
  const error = new Error("expected");
  const release = createRoot((stop) => {
    const source = createMemo(() => deferred.promise);
    resolveValue = resolve(asynchronous(source)()).then((value) => { settled = true; return value; });
    fail = resolve(asynchronous(() => { throw error; })()).catch((e) => e === error);
    return stop;
  });
  flush();
  const pending = !settled;
  deferred.resolve(42);
  const value = await resolveValue;
  const threw = await fail;
  release();
  return { initial, reads, cleanups, pending, value, threw };
};
