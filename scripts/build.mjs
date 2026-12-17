// Static distribution and the notices shared with the integrated PCS launcher.
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { build } from "vite";

const read = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const outputs = [await build({ configLoader: "native", envDir: false, publicDir: false })].flat();
// CSS imports, external SVGs, the Hono gateway and injected helpers may not appear as JS modules.
const packages = new Set([
  "@heroui/styles", "tailwindcss", "tw-animate-css", "@lobehub/icons-static-svg",
  "@hono/node-server", "hono", "smol-toml", "vite", "rolldown",
].map(name => "node_modules/" + name));
for (const { output } of outputs) {
  for (const chunk of output) {
    if (chunk.type !== "chunk") continue;
    for (const id of chunk.moduleIds) {
      const path = relative(process.cwd(), id).replaceAll("\\", "/");
      const match = path.match(/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)+/);
      if (match) packages.add(match[0].slice(0, -1));
    }
  }
}

const groups = new Map();
for (const dir of [...packages].sort()) {
  const pkg = JSON.parse(read(join(dir, "package.json")));
  const files = readdirSync(dir).filter(file =>
    /^(?:licen[cs]e|notice|copyright(?:notice)?|third-party-license)(?:\.(?:txt|md))?$/i.test(file)
  ).sort().map(file => join(dir, file));
  // The SVG-only npm tarball omits the license present at the upstream release commit.
  if (pkg.name === "@lobehub/icons-static-svg" && pkg.version === "1.107.0") {
    files.push("licenses/LobeIcons-MIT.txt");
  }
  if (!files.length || !pkg.license) throw new Error("Missing license for " + dir);
  const texts = files.map(file => read(file).trimEnd());
  if (pkg.name === "vite") {
    // Only Vite's generated preload/runtime helpers ship, not the bundled build tools.
    const section = texts[0].indexOf("# Licenses of bundled dependencies");
    if (section > 0) texts[0] = texts[0].slice(0, section).trimEnd();
  }
  if (texts.some(text => !text.trim())) throw new Error("Empty notice for " + dir);
  const body = texts.join("\n\n");
  if (!groups.has(body)) groups.set(body, []);
  groups.get(body).push(pkg.name + " " + pkg.version + " (" + pkg.license + ")");
}
const notices = [
  "PCS WebUI — third-party notices for the static files and matching gateway",
  "Provider trademarks belong to their respective owners. No endorsement is implied.",
  ...Array.from(groups, ([body, labels]) => labels.join("\n") + "\n\n" + body),
].join("\n\n") + "\n";
if (process.argv.includes("--refresh-notices")) writeFileSync("THIRD-PARTY.txt", notices);
if (read("THIRD-PARTY.txt") !== notices) throw new Error("Run npm run notices and review the diff");
for (const file of ["LICENSE", "THIRD-PARTY.txt"]) copyFileSync(file, join("dist", file));
