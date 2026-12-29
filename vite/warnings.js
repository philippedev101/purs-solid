// One instance per Vite page. Keep all owner references weak.
export function warnings({ DEV, OBSERVE, getOwner }, hot, base, fullDocument) {
  const diagnostics = hot && OBSERVE?.diagnostics;
  const owners = new WeakMap();
  // Solid sets the current owner when it runs the callback. Tagging it
  // while wrapping the callback would mark the parent.
  function mark(site) {
    if (disposed || !diagnostics?.subscribe) return;
    const owner = getOwner?.();
    if (owner) owners.set(owner, site);
  }

  const component = (site) => ({ loc: site.loc, enter: () => mark(site) });
  const compute = (site, fn) => function (...args) {
    mark(site);
    return Reflect.apply(fn, this, args);
  };

  const modules = new Map(), targets = new Map();
  let session, disposed = false;

  // Module evaluation and hot updates can arrive out of order. Each batch
  // replaces one module's sites. An empty batch expires all of them.
  function register(batch) {
    if (disposed || (session && session !== batch.session)) return;
    session = batch.session;
    const previous = modules.get(batch.module);
    if (previous?.revision >= batch.revision) return;
    for (const site of previous?.sites ?? []) targets.delete(site.id);
    modules.set(batch.module, batch);
    const local = batch.local && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    for (const site of batch.sites) targets.set(site.id, { ...site, revision: batch.revision, local });
    if (previous && groups.size) schedule();
  }

  function resolve(event, subject) {
    if (!event.loc || !DEV?.getParent) return;
    for (let node = subject, depth = 0; node && depth < 128; node = DEV.getParent(node), depth++) {
      const tag = owners.get(node);
      if (!tag) continue;
      const target = targets.get(tag.id);
      // Match the nearest tagged owner's original loc, then use its ID to
      // follow a move. A mismatch rules out falling back to an ancestor.
      if (!target || tag.loc !== event.loc) return;
      const direct = depth === 0 && target.kind === "memo" && event.code === "UNSTABLE_MEMO_OUTPUT";
      return { ...target, role: direct ? "memo" : "enclosing " + target.kind };
    }
  }

  const groups = new Map();
  let selected, queued = false, ui, minimized = false;
  const short = (text, length) => typeof text !== "string" ? "" :
    text.length > length ? text.slice(0, length - 1) + "…" : text;
  const current = (target) => target && targets.get(target.id)?.revision === target.revision;
  const focused = () => ui?.host.shadowRoot.activeElement;

  function receive(event, subject) {
    try {
      if (disposed || !["warn", "error"].includes(event.severity)) return;
      const { severity } = event;
      const code = short(event.code, 96), message = short(event.message, 800);
      const path = (event.ownerPath ?? []).slice(-8).map((part) => short(part, 80));
      const node = short(event.nodeName ?? event.ownerName, 80);
      if (node && node !== path.at(-1)) path.push(node);
      const owner = path.join(" › ");
      const target = resolve(event, subject);
      const key = JSON.stringify([severity, code, message, owner, target]);
      const finding = groups.get(key) ?? { severity, code, message, owner, target, count: 0 };
      finding.count++;
      // Map order tracks the latest occurrence. Keep a focused finding
      // selected so a new warning can't redirect a keyboard action.
      groups.delete(key);
      groups.set(key, finding);
      const focus = focused();
      if (groups.size > 20) {
        const oldest = groups.keys();
        const first = oldest.next().value;
        groups.delete(first === selected && focus ? oldest.next().value : first);
      }
      if (minimized || !focus || !groups.has(selected)) selected = key;
      schedule();
    } catch {
      // Observers run synchronously inside Solid. Never interfere with delivery.
    }
  }

  function schedule() {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (disposed) return;
      try { draw(); } catch { unmount(); }
    });
  }

  async function act(finding, copy) {
    const { target } = finding;
    if (!current(target) || finding.pending || disposed) return;
    finding.pending = true;
    finding.status = copy ? "Copying…" : "Requesting editor…";
    schedule();
    try {
      if (copy) {
        await navigator.clipboard.writeText(target.display);
        finding.status = "Copied";
      } else {
        const response = await fetch(base + "__purs-solid/open", {
          method: "POST",
          headers: { "X-Purs-Site": [session, target.id, target.revision].join("/") },
          mode: "same-origin", redirect: "error", signal: AbortSignal.timeout(5000),
        });
        if (response.status === 410 && current(target)) targets.delete(target.id);
        if (response.status === 409) finding.status = "Build in progress. Try again shortly.";
        else finding.status = response.ok ? "Open requested" : "Editor unavailable. Copy the location instead.";
      }
    } catch {
      finding.status = copy ? "Select the location to copy it." : "Open unconfirmed. Copy the location instead.";
    } finally {
      finding.pending = false;
      // Another finding may now be displaying the same expired site.
      schedule();
    }
  }

  const css = `
  :host { all: initial; position: fixed; bottom: 12px; right: 12px; z-index: 2147483600; direction: ltr; }
  aside { --accent: #ffce75; box-sizing: border-box; width: min(440px, 100vw - 24px);
    max-height: min(460px, max(64dvh, min(320px, 82dvh)), 100dvh - 24px); display: flex; flex-direction: column;
    border: 1px solid #425168; border-radius: 12px; background: #152034; color: #eef4ff;
    box-shadow: 0 6px 24px #08152938; overflow-wrap: anywhere; font: 14px/1.45 system-ui, sans-serif; }
  aside.error { --accent: #ff9a94; }
  aside.compact { width: auto; overflow: hidden; }
  .compact button { color: var(--accent); background: transparent; padding: 9px 14px; }
  header, nav, .actions { display: flex; align-items: center; gap: 6px; }
  header { padding: 6px 8px 6px 14px; border-bottom: 1px solid #344057; color: var(--accent); gap: 2px; }
  header strong { margin-right: auto; font-size: 13px; }
  header strong::before { content: "!"; display: inline-block; margin-right: 7px; color: #152034;
    background: var(--accent); border-radius: 50%; width: 16px; text-align: center; font: bold 12px/16px system-ui; }
  nav { color: #c3cee0; font-size: 13px; font-variant-numeric: tabular-nums; gap: 2px; white-space: nowrap; }
  nav[hidden] { display: none; }
  section { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 12px 14px; white-space: pre-wrap;
    background: linear-gradient(transparent, #152034 60%) bottom/100% 20px no-repeat local,
      linear-gradient(transparent, #040b19aa) bottom/100% 10px no-repeat; }
  h2, code { margin: 0; font: 13px/1.45 ui-monospace, monospace; }
  h2 { font-weight: bold; color: var(--accent); }
  p { margin: 6px 0 0; }
  .context { color: #bac8de; font-size: 13px; }
  a { color: #9cdaff; font: 13px/1.45 system-ui; text-underline-offset: 3px; }
  .heading { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  footer { padding: 12px 14px; border-top: 1px solid #344057; font-size: 13px; }
  code { display: block; user-select: all; color: #b7e0fb; max-height: 4.5em; overflow: auto; white-space: pre-wrap; }
  code span { display: inline-block; vertical-align: bottom; max-width: 100%; }
  code span:first-child { white-space: pre; overflow: hidden; text-overflow: ellipsis; }
  .actions { margin-top: 9px; }
  .actions button:last-child { white-space: nowrap; }
  button[aria-disabled=true] { cursor: progress; opacity: .8; }
  button { cursor: pointer; color: #f7fafc; background: #30425f; font: 600 13px/1.3 system-ui;
    padding: 7px 10px; min-height: 34px; border: 0; border-radius: 6px; }
  header button { font: 20px/1 system-ui; color: #d7e1ef; background: transparent; padding: 0; width: 32px; min-height: 32px; }
  button:hover, .compact button:hover { background: #405573; }
  button.primary { color: #102135; background: #a6e2fc; }
  button.primary:hover { background: #c6eeff; }
  :focus-visible { outline: 2px solid #ffd585; outline-offset: 1px; }
  section:focus-visible, .compact button:focus-visible { outline-offset: -3px; }
  [role=status] { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  @media (max-width: 355px) {
    header { padding-inline: 9px 5px; }
    header button { width: 28px; }
    .actions button { padding-inline: 6px; font-size: 12px; }
  }
  @media (max-height: 400px) {
    header { padding-block: 3px; }
    footer, section { padding-block: 7px; }
    .actions { margin-top: 6px; }
    code { max-height: 3em; }
  }
  `;

  function setMinimized(value) {
    minimized = value;
    schedule();
  }

  function go(n) {
    const keys = [...groups.keys()];
    selected = keys[(keys.indexOf(selected) + n + keys.length) % keys.length];
    schedule();
  }

  function add(parent, tag, text, label) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (label) node.setAttribute("aria-label", label);
    parent.append(node);
    return node;
  }

  function button(parent, label, action, text = label) {
    const el = add(parent, "button", text, label);
    el.type = "button";
    if (text !== label) el.title = label;
    el.onclick = action;
    return el;
  }

  function mount() {
    // A full-document hydration owns the whole page. Only use a dedicated
    // empty host there, never insert a sibling into the hydration tree.
    const slot = document.querySelector("#purs-solid-warnings");
    if (!slot && (fullDocument || !document.querySelector("body > :is(#app,#main,#root)"))) return;
    if (slot && (slot.hasChildNodes() || slot.shadowRoot)) return;
    const host = document.createElement("purs-solid-warning");
    const shadow = host.attachShadow({ mode: "open" });
    const view = { host };
    shadow.addEventListener("focusin", (event) => {
      if (event.relatedTarget && !shadow.contains(event.relatedTarget)) view.returnFocus = event.relatedTarget;
    });
    // Keep activations inside the notice out of page-level shortcuts.
    for (const type of ["click", "keydown", "keypress", "keyup"]) {
      shadow.addEventListener(type, (event) => {
        event.stopPropagation();
        if (type === "keydown" && event.key === "Escape" && !minimized) setMinimized(true);
      });
    }
    // Keep the live region mounted between messages. A passive notification
    // should never have to take keyboard focus to announce itself.
    add(shadow, "style", css);
    const status = add(shadow, "span");
    status.setAttribute("role", "status");
    view.announce = (text) => {
      if (status.textContent !== text) status.textContent = text;
    };
    view.panel = add(shadow, "aside", null, "Solid diagnostic");
    (slot ?? document.body).append(host);
    return view;
  }

  function unmount() {
    ui?.host.remove();
    ui = undefined;
  }

  function navigation(panel, finding, title) {
    const header = add(panel, "header");
    const heading = add(header, "strong");
    const nav = add(header, "nav");
    button(nav, "Previous", () => go(-1), "‹");
    const position = add(nav, "span");
    button(nav, "Next", () => go(1), "›");
    function counters() {
      heading.textContent = title + (finding.count > 1 ? " × " + finding.count : "");
      nav.hidden = groups.size === 1;
      position.textContent = ([...groups.keys()].indexOf(selected) + 1) + " / " + groups.size;
    }
    counters();
    const minimize = button(header, "Minimize", () => setMinimized(true), "−");
    button(header, "Dismiss", () => {
      groups.delete(selected);
      selected = [...groups.keys()].at(-1);
      schedule();
    }, "×");
    return { counters, minimize };
  }

  function describe(panel, { code, message, owner }) {
    // Keep the destination and actions visible, even for long messages.
    const details = add(panel, "section", null, "Diagnostic details");
    const prefix = "[" + code + "] ";
    const heading = add(details, "div");
    heading.className = "heading";
    add(heading, "h2", code);
    const guide = DEV?.guideUrl?.(code);
    if (guide?.startsWith("https://docs.solidjs.com/reference/solid-js/diagnostics/")) {
      const link = add(heading, "a", "Solid guide", "Solid guide");
      link.href = guide;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    add(details, "p", message.startsWith(prefix) ? message.slice(prefix.length) : message);
    if (owner) add(details, "p", owner).className = "context";
    if (code === "UNSTABLE_MEMO_OUTPUT") add(details, "p", "To skip equal results with an Eq instance, try createMemoWith { equals: eqEquality }.").className = "context";
    return details;
  }

  function destination(panel, finding, active) {
    const { target, status } = finding;
    const footer = add(panel, "footer");
    if (!active) {
      const feedback = target ? "Location expired after an edit." : "No verified PureScript location.";
      add(footer, "span", feedback);
      return feedback;
    }
    if (!target.local) add(footer, "span", target.role === "memo" ? "Memo" : "Enclosing " + target.kind);
    const path = add(footer, "code");
    const split = target.display.lastIndexOf("/") + 1;
    add(path, "span", target.display.slice(0, split));
    add(path, "span", target.display.slice(split));
    path.title = target.display;
    path.scrollTop = path.scrollHeight;
    if (status) add(footer, "p", status);
    const actions = add(footer, "div");
    actions.className = "actions";
    if (target.local) button(actions, "Open " + target.role, () => act(finding, false)).className = "primary";
    button(actions, "Copy location", () => act(finding, true), target.local ? "Copy" : "Copy location");
    if (finding.pending) for (const el of actions.children) el.setAttribute("aria-disabled", "true");
    return status;
  }

  function draw() {
    const finding = groups.get(selected);
    if (!finding) {
      if (focused()) ui.returnFocus?.focus?.({ preventScroll: true });
      minimized = false;
      return unmount();
    }
    if (!ui?.host.isConnected) ui = mount();
    if (!ui) return;
    const { panel, shown, announce } = ui;
    const focus = focused()?.getAttribute("aria-label");
    const { code, severity, target, status } = finding;
    // Replacing a button between pointer-down and pointer-up loses the
    // click. Update counters in place during a burst of diagnostics.
    if (minimized) {
      if (!shown?.expand) {
        panel.replaceChildren();
        const expand = button(panel, "Show diagnostics", () => setMinimized(false));
        ui.shown = { expand };
        if (focus) expand.focus({ preventScroll: true });
      }
      panel.className = severity + " compact";
      const label = groups.size + (groups.size === 1 ? " Solid diagnostic" : " Solid diagnostics");
      ui.shown.expand.textContent = label + "  ↑";
      return announce(label);
    }
    const title = severity === "error" ? "Error" : "Warning";
    const same = shown?.finding === finding;
    const active = current(target);
    if (same && shown.active === active && shown.status === status) return shown.counters();
    const scroll = same ? shown.details.scrollTop : 0;
    panel.replaceChildren();
    panel.className = severity;
    const { counters, minimize } = navigation(panel, finding, title);
    const details = describe(panel, finding);
    const feedback = destination(panel, finding, active);
    ui.shown = { finding, active, status, details, counters };
    announce([title, code, active && target.display, feedback].filter(Boolean).join(". "));
    if (details.scrollHeight > details.clientHeight) details.tabIndex = 0;
    details.scrollTop = scroll;
    if (focus) {
      const controls = panel.querySelectorAll("button,a,[tabindex]");
      ([...controls].find((el) => el.getAttribute("aria-label") === focus) ?? minimize).focus({ preventScroll: true });
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe?.();
    hot.off("purs-solid:locations", register);
    hot.off("vite:ws:disconnect", dispose);
    modules.clear();
    targets.clear();
    groups.clear();
    unmount();
  }

  let unsubscribe;
  if (diagnostics?.subscribe) {
    hot.on("purs-solid:locations", register);
    hot.on("vite:ws:disconnect", dispose);
    hot.dispose(dispose);
    hot.prune(dispose);
    unsubscribe = diagnostics.subscribe(receive);
  }
  return { register, compute, component };
}
