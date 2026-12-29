// The browser sends a site reference. Only the server chooses the file.
// Pass the request on to Vite's launcher without redirecting the browser.
const local = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function localConfig(server) {
  const { host, middlewareMode, proxy, origin } = server.config.server;
  return !!server.httpServer && !middlewareMode && !proxy && !origin &&
    (!host || host === "localhost" || local.has(host));
}

export function canOpen(server) {
  return localConfig(server) && local.has(server.httpServer.address()?.address);
}

export function editor(server, resolve) {
  if (!localConfig(server)) return;
  const base = server.config.base;
  const endpoint = base + "__purs-solid/open";
  server.middlewares.use((request, response, next) => {
    if (request.url.split("?")[0] !== endpoint) return next();
    const { headers, socket } = request;
    const reject = (code) => response.writeHead(code).end();
    const host = headers.host;
    if (request.url !== endpoint || request.method !== "POST" || headers["transfer-encoding"] ||
        Number(headers["content-length"] ?? 0) !== 0 || !canOpen(server) ||
        !local.has(socket.remoteAddress) || !local.has(socket.localAddress) ||
        !["localhost", "127.0.0.1", "[::1]"].some((name) => host === name + ":" + socket.localPort) ||
        headers.origin !== (socket.encrypted ? "https://" : "http://") + host ||
        (headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin") ||
        Object.keys(headers).some((key) => /^(?:forwarded|x-forwarded-|x-real-ip|via)/.test(key))) return reject(403);
    const ref = headers["x-purs-site"];
    if (typeof ref !== "string" || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[1-9]\d{0,14}$/.test(ref)) return reject(400);
    const [session, id, revision] = ref.split("/");
    const target = resolve(session, id, Number(revision));
    // A busy compile permits a later retry. A stale reference must be retired.
    if (target === false) return reject(409);
    if (!target) return reject(410);
    // Vite strips the base after this hook, before dispatching to the editor.
    request.url = base + "__open-in-editor?file=" + encodeURIComponent(target);
    next();
  });
}
