// Exercise the presentation boundary independently of Solid's rate limits.
// The application journeys use real Solid diagnostics throughout.
import assert from "node:assert/strict";
import { warnings } from "../../vite/warnings.js";
import { open } from "../support.mjs";

export async function notice(browser) {
  const { tab, problems } = await open(browser, { viewport: { width: 360, height: 640 } });
  try {
    await tab.route("http://127.0.0.1/notice", (route) => route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' }));
    await tab.addInitScript({ content: "window.warnings = " + warnings.toString() });
    await tab.goto("http://127.0.0.1/notice");
    const check = await tab.evaluate(async () => {
      const result = {};
      let listeners = 0, emit, dispose, requests = 0, complete;
      const owner = {}, child = {};
      const api = {
        DEV: { getParent: (node) => node === child ? owner : null, guideUrl: () => "javascript:alert(1)" },
        OBSERVE: { diagnostics: { subscribe(fn) { listeners++; emit = fn; return () => listeners--; } } },
        getOwner: () => owner,
      };
      const hot = { on() {}, off() {}, dispose(fn) { dispose = fn; }, prune() {} };
      const host = () => document.querySelector("purs-solid-warning")?.shadowRoot;
      const text = () => host()?.querySelector("aside").innerText;
      const action = () => host()?.querySelector(".primary");
      const event = { severity: "warn", code: "UNSTABLE_MEMO_OUTPUT", message: "<img src=x onerror=alert(1)>", loc: "a" };
      const tick = () => new Promise(queueMicrotask);
      const show = (fields, subject) => {
        emit({ ...event, ...fields }, subject);
        return tick();
      };
      const fallback = async (label, message) => {
        host().querySelector('[aria-label="' + label + '"]').click();
        await tick();
        return text().includes(message) && !!host().querySelector("code");
      };
      const disabled = warnings({}, hot, "/", false);
      warnings(api, null, "/", false);
      result.deactivated = listeners;
      warnings(api, hot, "/", true);
      await show();
      result.full = !!host();
      const slot = document.createElement("div");
      slot.id = "purs-solid-warnings";
      document.body.append(slot);
      await show();
      result.slotted = !!host();
      slot.replaceChildren();
      await show();
      result.reattached = !!host();
      slot.remove();
      dispose();
      const { register, compute } = warnings(api, hot, "/", false);
      const site = { kind: "memo", id: "s", loc: "a", display: "<outside>" };
      const batch = { module: "A", session: "s", revision: 1, sites: [site], local: true };
      register(batch);
      const sum = compute(site, function (x, y) { return this.bias + x + y; });
      result.forwarded = sum.call({ bias: 2 }, 3, 4);
      await show({ severity: "info" }, owner);
      result.info = !!host();
      emit(event, owner);
      await show({}, owner);
      result.literal = text().includes("× 2") && text().includes(event.message) && !host().querySelector("img, a");
      result.width = host().querySelector("aside").getBoundingClientRect().width <= 360;
      action().focus();
      await show({ code: "OTHER" }, child);
      result.focus = host().activeElement?.textContent;
      host().activeElement.blur();
      await show({ code: "OTHER" }, owner);
      result.enclosing = action()?.textContent;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw Error(); } } });
      result.selectable = await fallback("Copy location", "Select the location");
      window.fetch = async () => ({ status: 503, ok: false });
      result.unavailable = await fallback("Open enclosing memo", "Editor unavailable");
      window.fetch = async () => { throw new DOMException("timed out", "TimeoutError"); };
      result.timeout = await fallback("Open enclosing memo", "Open unconfirmed");
      window.fetch = () => { requests++; return new Promise((resolve) => { complete = resolve; }); };
      action().click();
      action().click();
      register({ ...batch, revision: 3, sites: [] });
      register({ ...batch, revision: 2 });
      complete({ ok: true, status: 200 });
      await tick();
      result.expired = !action() && !host().querySelector("code") && !text().includes("Open requested") && requests === 1;
      register({ ...batch, revision: 4, local: false });
      await show({}, owner);
      result.copyOnly = !action() && text().includes("Copy location") && host().querySelector("code").previousElementSibling.textContent === "Memo";
      for (const [label, fields, subject] of [["inherited", {}, child], ["conflict", { loc: "foreign" }, owner], ["missing", {}, undefined]]) {
        register({ ...batch, revision: 5 });
        await show(fields, subject);
        result[label] = action()?.textContent ?? null;
      }
      await show({}, owner);
      action().click();
      await show({ code: "SAME_SITE" }, owner);
      complete({ ok: false, status: 410 });
      await tick();
      result.sharedExpired = !action() && text().includes("Location expired");
      for (const nodeName of ["first", "second"]) emit({ ...event, ownerPath: ["Panel"], nodeName });
      await tick();
      result.distinct = text().includes("Panel › second") && !text().includes("× 2");
      host().querySelector('[aria-label="Previous"]').click();
      await tick();
      result.distinct &&= text().includes("Panel › first");
      for (let i = 0; i < 1000; i++) emit({ ...event, message: "Finding " + i });
      await tick();
      result.cap = text().includes("20 / 20") && text().includes("Finding 999");
      emit(event, owner);
      dispose();
      await tick();
      result.disposed = !host() && listeners === 0;
      try { result.inactive = disabled.compute(site, () => 42)(); } catch { result.inactive = false; }
      warnings(api, hot, "/", false);
      document.createElement = () => { throw Error("notice failure"); };
      await show();
      dispose();
      return result;
    });
    assert.deepEqual(check, {
      deactivated: 0, full: false, slotted: true, reattached: true, forwarded: 9, info: false, literal: true, width: true, focus: "Open memo",
      enclosing: "Open enclosing memo", selectable: true, unavailable: true, timeout: true, expired: true, copyOnly: true, inherited: "Open enclosing memo",
      conflict: null, missing: null, sharedExpired: true, distinct: true, cap: true, disposed: true, inactive: 42,
    });
    assert.deepEqual(problems, []);
    await interactions(tab);
  } finally {
    await tab.context().close();
  }
}

async function interactions(tab) {
  // Start with keyboard focus in the app. Its shortcuts should stay quiet
  // while a user navigates or operates the diagnostic controls.
  await tab.reload();
  await tab.setViewportSize({ width: 320, height: 420 });
  await tab.evaluate(() => {
    const input = document.createElement("input");
    document.getElementById("app").append(input);
    input.focus();
    window.pageEvents = [];
    for (const type of ["click", "keydown", "keyup"]) document.addEventListener(type, () => window.pageEvents.push(type));
    const owner = {};
    const site = { id: "s", loc: "a", display: "packages/long-name/src/UserInterface/Components/Counter.purs:18:9", kind: "component" };
    const api = {
      DEV: { getParent: () => null }, getOwner: () => owner,
      OBSERVE: { diagnostics: { subscribe(fn) {
        window.emit = (message) => fn({ severity: "error", code: "EXAMPLE", message, loc: site.loc }, owner);
      } } },
    };
    const runtime = warnings(api, { on() {}, off() {}, dispose() {}, prune() {} }, "/", false);
    runtime.register({ module: "A", session: "s", revision: 1, local: true, sites: [site] });
    runtime.component(site).enter();
    window.fetch = () => new Promise((resolve) => { window.complete = () => resolve({ status: 409, ok: false }); });
    window.emit("First");
    window.long = "[EXAMPLE] " + "Long message. ".repeat(100);
    window.emit(window.long);
  });
  const control = (name) => tab.getByRole("button", { name, exact: true });
  const panel = tab.locator("purs-solid-warning aside");
  assert.equal(await tab.locator("input").evaluate((el) => el === document.activeElement), true);
  assert.ok((await panel.innerText()).includes("…"));
  const details = panel.locator("section");
  await details.focus();
  await details.evaluate((el) => { el.scrollTop = 90; window.emit(window.long); });
  assert.equal(await details.evaluate((el) => el.scrollTop), 90);
  // A redraw between mouse-down and mouse-up can swallow a click.
  // Exercise that timing here and on the minimized notice below.
  await control("Open enclosing component").hover();
  await tab.mouse.down();
  await tab.evaluate(() => window.emit(window.long));
  await tab.mouse.up();
  await panel.getByText("Requesting editor…").waitFor();
  await tab.evaluate(() => window.complete());
  await panel.getByText(/Build in progress/).waitFor();
  assert.ok(await control("Copy location").evaluate((el) => {
    const text = document.createRange();
    text.selectNodeContents(el);
    return text.getClientRects().length === 1;
  }));
  await control("Open enclosing component").focus();
  await tab.keyboard.press("Enter");
  await panel.getByText("Requesting editor…").waitFor();
  await tab.evaluate(() => window.complete());
  await tab.keyboard.press("Escape");
  await control("Show diagnostics").waitFor();
  assert.deepEqual(await tab.evaluate(() => window.pageEvents), []);
  await control("Show diagnostics").hover();
  await tab.mouse.down();
  await tab.evaluate(() => window.emit("Third"));
  assert.equal(await panel.locator("button").count(), 1);
  await tab.mouse.up();
  await panel.getByText("Third", { exact: true }).waitFor();
  await control("Previous").click();
  await panel.getByText(/Long message/).waitFor();
  for (let i = 0; i < 3; i++) await control("Dismiss").click();
  assert.equal(await panel.count(), 0);
  assert.equal(await tab.locator("input").evaluate((el) => el === document.activeElement), true);
}
