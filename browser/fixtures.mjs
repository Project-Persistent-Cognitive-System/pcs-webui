import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { expect, test as base } from "@playwright/test";
import { createApp } from "../server/runtime.mjs";

// Each correction scenario gets its own data, including when retried or repeated.
export async function isolatedMockURL({}, use) {
  let app;
  const server = serve({ hostname: "127.0.0.1", port: 0, fetch: (request, env) => app.fetch(request, env) });
  try {
    await once(server, "listening");
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    app = createApp({ mode: "mock", port, upstream: new URL(origin), dist: fileURLToPath(new URL("../dist/", import.meta.url)) });
    await use(origin);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

export { expect };
export const test = base.extend({
  // Negative HTTP tests may opt in to one specific browser network diagnostic.
  allowedNetworkErrors: async ({}, use) => { await use([]); },
  browserChecks: [async ({ page, context, baseURL, allowedNetworkErrors }, use) => {
    const issues = [];
    context.on("request", request => {
      const url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin) issues.push("External request: " + url.origin + url.pathname);
    });
    page.on("pageerror", error => issues.push(error.message));
    page.on("console", message => {
      if (message.type() !== "error") return;
      const url = message.location().url;
      const expected = allowedNetworkErrors.findIndex(([path, status]) =>
        url === new URL(path, baseURL).href && message.text().startsWith("Failed to load resource: the server responded with a status of " + status + " "));
      if (expected >= 0) allowedNetworkErrors.splice(expected, 1);
      else issues.push(message.text() + " " + url);
    });
    await page.exposeFunction("recordPolicyViolation", directive => issues.push("CSP: " + directive));
    await page.addInitScript(() => document.addEventListener("securitypolicyviolation", event =>
      window.recordPolicyViolation(event.effectiveDirective + " " + event.blockedURI)));
    await use();
    if (page.url() !== "about:blank") {
      expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, ""]);
      expect(await context.cookies()).toEqual([]);
    }
    expect(issues).toEqual([]);
  }, { auto: true }],
});
