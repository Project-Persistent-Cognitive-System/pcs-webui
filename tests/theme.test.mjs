import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";

const source = new URL("../src/", import.meta.url);

test("UI styles source palette values from the shared theme", async () => {
  const files = await readdir(source, { recursive: true });
  const localPalette = /#[\da-f]{3,4}\b|#[\da-f]{6}(?:[\da-f]{2})?\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\s*\(|(?:bg|text|border|fill|stroke|outline|ring)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/i;
  for (const file of files.filter(name => /\.(css|tsx)$/.test(name) && name !== "theme.css")) {
    const contents = await readFile(new URL(file.replaceAll("\\", "/"), source), "utf8");
    assert.doesNotMatch(contents, localPalette, file + " declares a local palette value");
  }
});
