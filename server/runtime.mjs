import { Agent, request } from "node:http";
import { Readable } from "node:stream";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import workspacePaths from "../workspace-paths.json" with { type: "json" };
import { createMock } from "./mock.mjs";

const readPaths = new Set([
  "/api/v1/health", "/api/v1/state", "/api/v1/events/stream", "/api/v1/config/bundle", "/api/v1/memory/overview",
  "/api/v1/auth/status",
]);
const writePaths = new Set([
  "/api/v1/control/reload", "/api/v1/control/percept", "/api/v1/control/interrupt", "/api/v1/config/validate", "/api/v1/config/providers/test",
  "/api/v1/config/providers/models", "/api/v1/memory/recall",
  "/api/v1/auth/pair/begin", "/api/v1/auth/pair/confirm", "/api/v1/auth/login", "/api/v1/auth/logout",
]);
const cancelPath = /^\/api\/v1\/control\/tasks\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/cancel$/i;
const configTargetPath = /^\/api\/v1\/config\/(runtime|models|persona|seeds)$/;
const evidencePaths = new Set(["/api/v1/control/feedback", "/api/v1/control/goals/evidence"]);
const invalidatePath = /^\/api\/v1\/memory\/episodes\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/invalidate$/i;
const disclosurePath = /^\/api\/v1\/memory\/episodes\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/disclosure$/i;
// MC-1 §7.3: the only GET route that carries a query string, which is validated here and forwarded verbatim.
const releasesPath = "/api/v1/memory/releases";
const releasesQuery = /^(?:\?limit=\d{1,3})?$/;
const entityPath = /^\/api\/v1\/memory\/entities\/(?![^/]*\.\.)[a-zA-Z0-9_-][a-zA-Z0-9._~-]*$/;

// Keep each new operation explicit. Instance identifiers follow the package validator.
const settingsPath = /^\/api\/v1\/plugins\/instances\/[a-z][a-z0-9_-]{0,23}\/settings$/;
const settingsWrite = /^\/api\/v1\/plugins\/instances\/[a-z][a-z0-9_-]{0,23}\/(?:settings\/validate|credentials|resources)$/;
const connectionPath = /^\/api\/v1\/plugins\/instances\/[a-z][a-z0-9_-]{0,23}\/(status|access|interactions)(?:\/([a-zA-Z0-9_-]{1,128})(\/respond)?)?$/;
const revisionPath = /^\/api\/v1\/memory\/episodes\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/revisions$/i;
const preferences = new Set(["/api/v1/telemetry/settings", "/api/v1/billing/rates"]);
const operations = new Set(["/api/v1/telemetry/query", "/api/v1/billing/query", "/api/v1/memory/graph", "/api/v1/memory/episodes"]);
function allowsWorkspaceOperation(method, path) {
  const connection = connectionPath.exec(path);
  if (connection) {
    const [, operation, session, response] = connection;
    if (operation !== "interactions") return !session && method === (operation === "status" ? "GET" : "PUT");
    return !session || response ? method === "POST" : method === "GET" || method === "DELETE";
  }
  if (method === "GET" || method === "PUT") {
    return preferences.has(path) || settingsPath.test(path) || (method === "GET" && path === "/api/v1/plugins/instances");
  }
  return method === "POST" && (operations.has(path) || settingsWrite.test(path) || revisionPath.test(path));
}

const directAgent = new Agent({ keepAlive: true });
const ssePath = "/api/v1/events/stream";

export function readPort(input) {
  if (!/^\d+$/.test(input) || Number(input) < 1 || Number(input) > 65535) {
    throw new Error("PCS WebUI port must be in 1–65535");
  }
  return Number(input);
}

export function readAddress(input) {
  const url = new URL(input);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username || url.password || url.href !== url.origin + "/"
  ) {
    throw new Error("PCS upstream must be a plain loopback HTTP origin");
  }
  return url;
}

export function createApp({ port, upstream, mode, dist }) {
  const app = new Hono();
  const mock = mode === "mock" ? createMock() : null;
  const host = "127.0.0.1:" + port;
  const origin = "http://" + host;

  app.use("*", async (c, next) => {
    const requestOrigin = c.req.header("Origin");
    if (c.req.header("Host") !== host || (requestOrigin !== undefined && requestOrigin !== origin)) {
      return c.json({ error: "Invalid WebUI host or origin" }, 403);
    }
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
      "connect-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'",
    ].join("; "));
  });

  app.get("/_webui/runtime", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ mode, upstream: mock ? null : upstream.origin });
  });

  app.use("/api/v1/*", async (c, next) => {
    const { path, method } = c.req;
    const rawPath = c.env?.incoming?.url?.split("?", 1)[0] ?? new URL(c.req.url).pathname;
    const memoryRoute = rawPath === path && (
      (method === "POST" && invalidatePath.test(path)) || (method === "PUT" && entityPath.test(path)) ||
      (method === "PUT" && disclosurePath.test(path)) ||
      (method === "GET" && path === releasesPath && releasesQuery.test(new URL(c.req.url).search))
    );
    const workspaceRoute = rawPath === path && !new URL(c.req.url).search && allowsWorkspaceOperation(method, path);
    if (!memoryRoute && !workspaceRoute &&
      !(method === "GET" && readPaths.has(path)) &&
      !(method === "POST" && (writePaths.has(path) || cancelPath.test(path))) &&
      !(method === "PUT" && (configTargetPath.test(path) || (rawPath === path && evidencePaths.has(path))))
    ) {
      const entityKey = mock && method === "PUT" && /^\/api\/v1\/memory\/entities\/([^/]*)$/.exec(rawPath);
      if (entityKey) {
        try {
          if (!entityKey[1] || /[\s\p{Cc}]/u.test(decodeURIComponent(entityKey[1]))) {
            return c.json({ errors: ["实体标识不能为空或包含空白、控制字符"] }, 422);
          }
        } catch { /* Invalid percent encoding is outside the allowlist. */ }
      }
      return c.json({ error: "PCS WebUI route not found" }, 404);
    }

    if (["POST", "PUT", "DELETE"].includes(method)) {
      const type = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
      if (type !== "application/json") return c.json({ error: "JSON required" }, 415);
    }
    return next();
  });
  const controlLimit = bodyLimit({ maxSize: 128 * 1024 });
  const authLimit = bodyLimit({ maxSize: 4 * 1024 });
  const mediaLimit = bodyLimit({ maxSize: 14 * 1024 * 1024 });
  app.use("/api/v1/*", (c, next) => {
    const path = c.req.path;
    if (path.startsWith("/api/v1/auth/")) return authLimit(c, next);
    const limit = ["/api/v1/control/percept", "/api/v1/memory/recall"].includes(path) || (settingsWrite.test(path) && path.endsWith("/resources")) ? mediaLimit : controlLimit;
    return limit(c, next);
  });
  app.all("/api/v1/*", async (c) => {
    const { path } = c.req;
    c.header("Cache-Control", path === ssePath ? "no-store, no-transform" : "no-store");
    if (mock) return mock(c);
    try {
      return await forward(c, upstream);
    } catch (error) {
      if (error.code === "PCS_TIMEOUT") return c.json({ error: "PCS response timed out" }, 504);
      return c.json({ error: "PCS upstream is unavailable" }, 502);
    }
  });

  app.get("/assets/*", serveStatic({ root: dist }));
  const document = serveStatic({ root: dist, path: "index.html" });
  for (const path of Object.values(workspacePaths)) app.get(path, document);
  app.notFound((c) => c.text("Not found. Run npm run build before starting the WebUI.", 404));
  return app;
}

async function forward(c, upstream) {
  const { path, method } = c.req;
  const target = path === releasesPath ? path + new URL(c.req.url).search : path;
  const headers = {};
  for (const name of ["authorization", "content-type", "accept"]) {
    const value = c.req.header(name);
    if (value !== undefined) headers[name] = value;
  }
  // Preserve the browser's verified same-origin intent at the upstream authority.
  if (c.req.header("Origin") !== undefined) headers.origin = upstream.origin;
  const body = ["POST", "PUT", "DELETE"].includes(method) ? Buffer.from(await c.req.arrayBuffer()) : undefined;
  if (body) headers["content-length"] = String(body.byteLength);

  const response = await new Promise((resolve, reject) => {
    const upstreamRequest = request(new URL(target, upstream), {
      method, headers, agent: directAgent, signal: c.req.raw.signal,
    }, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    const timer = setTimeout(() => {
      upstreamRequest.destroy(Object.assign(new Error("PCS response timed out"), { code: "PCS_TIMEOUT" }));
    }, path === ssePath ? 20_000 : 12_000);
    upstreamRequest.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    upstreamRequest.end(body);
  });

  const status = response.statusCode ?? 502;
  if (status >= 300 && status < 400) {
    response.destroy();
    return c.json({ error: "Unexpected PCS redirect" }, 502);
  }
  if (response.headers["content-type"]) c.header("Content-Type", response.headers["content-type"]);
  if (status === 429 && response.headers["retry-after"]) c.header("Retry-After", response.headers["retry-after"]);
  if (status === 204 || status === 205) {
    response.resume();
    return c.body(null, status);
  }
  return c.body(Readable.toWeb(response), status);
}
