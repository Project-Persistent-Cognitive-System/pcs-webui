import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp, readAddress, readPort } from "./runtime.mjs";

const { values } = parseArgs({
  options: {
    mock: { type: "boolean" },
    port: { type: "string" },
    upstream: { type: "string" },
  },
});
const port = readPort(values.port ?? process.env.PCS_WEBUI_PORT ?? "8788");
const upstream = readAddress(values.upstream ?? process.env.PCS_WEBUI_UPSTREAM ?? "http://127.0.0.1:8787");
const mode = values.mock ? "mock" : "live";
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const app = createApp({ port, upstream, mode, dist });

serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (address) => {
  console.log("PCS WebUI (" + mode + ") http://127.0.0.1:" + address.port);
});
