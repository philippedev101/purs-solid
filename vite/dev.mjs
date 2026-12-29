// `vite dev`: compiles PureScript when it's saved, and updates the server and
// the browser once `purs` has written all its output.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { normalizePath } from "vite";

const spawnCommand = (command, args, cwd, showProgress) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: process.platform === "win32", stdio: ["ignore", "pipe", showProgress ? "inherit" : "ignore"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => reject(error.code === "ENOENT" ? new Error(`${command} isn't on the PATH`) : error));
    child.on("close", (code) => resolve({ code, output }));
  });

const describe = ({ filename, position, errorCode, message }) => {
  const place = [filename, position?.startLine, position?.startColumn].filter(Boolean).join(":");
  return `${place} ${errorCode}\n\n${message.trimEnd()}`;
};

// Vite removes the comment before the code gets here.
export const withoutSourceMap = (code) => code.replace(/^\/\/# sourceMappingURL=.*/m, "").trimEnd();
export const under = (parent, file) => file.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

export const devServer = (findWorkspace, compiledOutput, locations, run = spawnCommand) => {
  let workspace;
  let sources = [];
  let sourcesChanged = true;
  let logger;
  let server;
  let failure;
  let failureShown = false;
  let successful = false;
  let queued = false;

  // `purs` itself, because `spago build` takes twice as long.
  const compile = async (showProgress) => {
    // A failed process can leave old output on disk without reporting a type error.
    successful = false;
    if (sourcesChanged) {
      const { code, output } = await run("spago", ["sources", "--quiet"], workspace, showProgress);
      if (code !== 0) throw new Error(`spago sources failed:\n${output}`);
      sources = output.trim().split(/\r?\n/);
      const missing = () => sources.some((glob) => glob.startsWith(".spago") && !existsSync(path.resolve(workspace, glob.split("*")[0])));
      if (missing()) {
        // Downloads the packages, and then fails if the app has a type error.
        const install = await run("spago", ["install"], workspace, showProgress);
        if (missing()) throw new Error(`spago install failed:\n${install.output}`);
      }
      if (existsSync(path.join(workspace, ".spago/BuildInfo.purs"))) sources.push(".spago/BuildInfo.purs");
      sourcesChanged = false;
      server?.watcher.add([...folders(), ...configFiles()]);
    }
    const targets = locations?.active ? ["--codegen", "js,corefn,sourcemaps"] : [];
    const { output, code } = await run("purs", ["compile", "--json-errors", ...targets, ...sources], workspace, showProgress);
    const { warnings, errors } = JSON.parse(output.slice(output.indexOf("{")));
    for (const warning of warnings) if (!warning.filename?.startsWith(".spago")) logger.warn(`\n${describe(warning)}`);
    const [first] = errors;
    failure = first && {
      message: errors.map(describe).join("\n\n"),
      stack: "",
      plugin: "purs",
      loc: { file: path.resolve(workspace, first.filename ?? ""), line: first.position?.startLine ?? 1, column: first.position?.startColumn ?? 1 },
    };
    if (failure) logger.error(`\n${failure.message}`);
    successful = code === 0 && !failure;
  };
  const folders = () => sources.filter((glob) => !glob.startsWith(".spago")).map((glob) => path.resolve(workspace, glob.split("*")[0]));
  const configFiles = () => [...new Set([
    path.join(workspace, "spago.yaml"),
    ...folders().map((folder) => path.join(path.dirname(folder), "spago.yaml")).filter(existsSync),
  ])];
  const isSource = (source, removed) =>
    source.endsWith(".purs") && (removed || existsSync(source)) && folders().some((folder) => under(folder, source));

  // Vite's client reloads the page at the first update after an error. An empty
  // update before the error counts as the first one, which keeps the page.
  const showFailure = (channel) => {
    channel.send({ type: "update", updates: [] });
    channel.send({ type: "error", err: failure });
    failureShown = true;
  };

  // The code that each environment was last given, or null if it couldn't be.
  const loaded = {};

  const refresh = (compiled = false) => {
    // A blank line can move a warning even when no JS module needs reloading.
    locations?.refresh(compiled);
    const { client, ...others } = server.environments;
    const findChanges = ({ name, moduleGraph }) => {
      const changes = [...(loaded[name] ?? [])].filter(([file, code]) => existsSync(file) && code !== withoutSourceMap(readFileSync(file, "utf8")));
      for (const [file] of changes) {
        loaded[name].delete(file);
        moduleGraph.onFileChange(normalizePath(file));
      }
      return changes;
    };
    const changes = findChanges(client);
    const changedFiles = new Set(changes.map(([file]) => file));
    let reload = changes.some(([, code]) => code === null);
    for (const environment of Object.values(others)) {
      const serverChanges = findChanges(environment);
      if (serverChanges.length > 0) environment.hot.send({ type: "full-reload" });
      // The page may show data from code that only runs on the server.
      if (serverChanges.some(([file]) => !changedFiles.has(file) && !loaded.client?.has(file))) reload = true;
    }
    if (reload) return client.hot.send({ type: "full-reload" });
    for (const file of changedFiles) for (const module of client.moduleGraph.getModulesByFile(normalizePath(file)) ?? []) client.reloadModule(module);
  };

  let compiling = false;
  let again = false;
  const update = async () => {
    queued = false;
    again = compiling;
    if (compiling) return;
    compiling = true;
    await compile().catch((error) => logger.error(`purs-solid/vite: ${error.message}`));
    compiling = false;
    if (again) return update();
    // If a newer save's timer hasn't fired yet, `again` is still false.
    // Leave locations expired until that save finishes compiling.
    if (locations?.active && queued) return;
    if (failure) return showFailure(server.environments.client.hot);
    if (failureShown) server.environments.client.hot.send({ type: "update", updates: [] });
    failureShown = false;
    refresh(successful);
  };

  // Runs once a burst of changes is over.
  const settled = (action, delay) => {
    let timer;
    return () => {
      clearTimeout(timer);
      timer = setTimeout(action, delay);
    };
  };
  const updateSoon = settled(update, 20);
  const refreshSoon = settled(() => compiling || refresh(), 100);

  return {
    // `load` checks the code and throws if it can't be used.
    load(environment, file, code, check) {
      loaded[environment] ??= new Map();
      loaded[environment].set(file, null);
      check();
      loaded[environment].set(file, withoutSourceMap(code));
    },
    plugin: {
      name: "purs-solid:dev",
      apply: (_, { command, isPreview }) => command === "serve" && !isPreview,
      enforce: "pre",
      async config({ root = ".", customLogger = console }, env) {
        workspace = findWorkspace(root)?.dir;
        if (locations) locations.active = !!workspace && env.mode !== "test";
        logger = customLogger;
        if (workspace) await compile(true).catch((error) => logger.warn(`purs-solid/vite: can't compile when a file is saved: ${error.message}`));
      },
      configureServer(devServer) {
        server = devServer;
        logger = server.config.logger;
        if (sourcesChanged) return;
        if (locations?.active) locations.start(server, workspace, folders, !successful);
        server.watcher.add([...folders(), ...configFiles()]);
        server.watcher.on("all", (event, file) => {
          const resolved = path.resolve(file);
          const source = resolved.replace(/\.js$/, ".purs");
          const removed = locations?.active && event === "unlink" && resolved.endsWith(".purs");
          if (path.basename(resolved) === "spago.yaml" && under(workspace, resolved) && !/[\\/](node_modules|\.spago)[\\/]/.test(resolved)) sourcesChanged = true;
          else if (!isSource(source, removed)) {
            if (locations?.product(resolved)) refreshSoon();
            return;
          }
          if (locations?.active) {
            queued = true;
            locations.invalidate(sourcesChanged ? undefined : source, removed);
          }
          updateSoon();
        });
        server.environments.client.hot.on("vite:client:connect", (_, client) => failure && showFailure(client));
      },
      // Something else compiled: `spago build` in a terminal, or an editor.
      hotUpdate({ file }) {
        if (!compiledOutput.test(file) && !locations?.product(file)) return;
        refreshSoon();
        return [];
      },
    },
  };
};
