import { defineConfig } from "@playwright/test";

const mockPort = 18789;
export default defineConfig({
  testDir: "./browser",
  timeout: 35_000,
  use: { baseURL: "http://127.0.0.1:" + mockPort, viewport: { width: 1440, height: 980 } },
  webServer: {
    command: "node server/index.mjs --mock --port " + mockPort,
    url: "http://127.0.0.1:" + mockPort + "/_webui/runtime",
    reuseExistingServer: false,
  },
});
