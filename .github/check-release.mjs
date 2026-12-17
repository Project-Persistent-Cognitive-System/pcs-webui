import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const { version } = manifest;
const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?$/.exec(version);
assert(match, "Expected X.Y.Z or X.Y.Z-{alpha,beta,rc}.N");
assert.equal(manifest.license, "Apache-2.0");
assert.equal(lock.packages[""].license, manifest.license);
assert.equal(lock.version, version);
assert.equal(lock.packages[""].version, version);
assert.equal(lock.packages[""].name, manifest.name);
assert.equal(manifest.private, true, "This UI is not published to npm");

const { GITHUB_EVENT_NAME, GITHUB_REF_NAME, GITHUB_REF_TYPE, GITHUB_HEAD_REF, GITHUB_BASE_REF, GITHUB_OUTPUT } = process.env;
const topic = /^(feat|fix|refactor|perf|exp|docs|test|build|ci|chore)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const release = `release/${match[1]}.${match[2]}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

if (GITHUB_EVENT_NAME === "pull_request") {
  assert(GITHUB_BASE_REF === "main" || GITHUB_BASE_REF === release, "Unexpected PR target or maintenance version");
  assert(topic.test(GITHUB_HEAD_REF), "Expected a short topic branch, e.g. fix/session-reset");
} else if (GITHUB_REF_TYPE === "tag") {
  assert.equal(GITHUB_REF_NAME, "v" + version);
  const ref = "refs/tags/" + GITHUB_REF_NAME;
  assert.equal(git("for-each-ref", "--format=%(tag) %(*objecttype)", ref), GITHUB_REF_NAME + " commit",
    "Use a matching annotated tag pointing directly to the release commit");
  assert.equal(git("rev-parse", ref + "^{commit}"), git("rev-parse", "HEAD"), "Wrong checkout");
  const branches = git("for-each-ref", "--format=%(refname)", "--contains=HEAD", "refs/remotes/origin/").split(/\r?\n/);
  assert(["main", release].some(name => branches.includes("refs/remotes/origin/" + name)), "Tag must point to integrated history");
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `tag_object=${git("rev-parse", ref)}\n`);
} else if (GITHUB_REF_TYPE === "branch") {
  assert(GITHUB_REF_NAME === "main" || GITHUB_REF_NAME === release || topic.test(GITHUB_REF_NAME), "Unexpected branch or maintenance version");
}
console.log("WebUI version and ref verified", version, GITHUB_HEAD_REF || GITHUB_REF_NAME || "(local)");
