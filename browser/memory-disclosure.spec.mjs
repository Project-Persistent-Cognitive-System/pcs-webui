import { expect, isolatedMockURL, test } from "./fixtures.mjs";

// MC-1 §8: tiered disclosure, the agent view, the release log and internal turns.
const sealed = "019b6000-2000-7000-8000-000000000003";
const menu = (page, label) => page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: label, exact: true });
async function authorize(page) {
  await page.getByRole("button", { name: "令牌设置", exact: true }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  await expect(page.getByRole("button", { name: "已授权", exact: true })).toBeVisible();
}
async function openMemory(page) {
  await page.goto("/");
  await authorize(page);
  await menu(page, "记忆与实体").click();
  await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
}
async function pick(scope, page, field, option) {
  await scope.locator(".select").filter({ has: page.getByText(field, { exact: true }) }).getByRole("button").click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function recall(page, query) {
  await page.getByRole("searchbox", { name: "检索内容" }).fill(query);
  const [response] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/memory/recall")),
    page.getByRole("button", { name: "召回", exact: true }).click()]);
  expect(response.ok()).toBe(true);
  return { request: response.request().postDataJSON(), body: await response.json() };
}

test.describe("MC-1 memory continuity and tiered disclosure", () => {
  test.use({ baseURL: isolatedMockURL });

  test("a principal tier change is confirmed, written once and persists after reauthorization", async ({ page }) => {
    const writes = [];
    page.on("request", (request) => { if (request.url().endsWith("/disclosure")) writes.push(request.method()); });
    await openMemory(page);
    const tiers = page.getByRole("group", { name: "有效情景的披露分级" });
    const tierCount = (name) => tiers.locator(".metric-card").filter({ hasText: "披露 · " + name }).locator(".metric-reading strong");
    await expect(tierCount("可公开")).toHaveText("3");
    await expect(tierCount("酌情")).toHaveText("1");
    await expect(tierCount("仅原场合")).toHaveText("1");

    await pick(page, page, "召回场域", "private");
    const { body } = await recall(page, "最后一次联调");
    const target = body.hits.find((hit) => hit.episode_id === sealed);
    const episode = page.getByRole("region", { name: "召回结果列表" }).getByRole("article").filter({ hasText: target.content });
    await expect(episode.locator(".tier-chip")).toHaveText("仅原场合");
    await expect(episode.getByText("判定 · 默认", { exact: true })).toBeVisible();

    const dialog = page.getByRole("alertdialog", { name: "调整此情景的披露级别？" });
    await pick(episode, page, "披露级别", "酌情");
    await expect(dialog).toContainText("从「仅原场合」改为「酌情」");
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(episode.locator(".tier-chip")).toHaveText("仅原场合");
    expect(writes).toEqual([]);

    await pick(episode, page, "披露级别", "酌情");
    const [saved] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/episodes/" + sealed + "/disclosure")),
      dialog.getByRole("button", { name: "确认调整" }).click()]);
    expect(saved.request().method()).toBe("PUT");
    expect(saved.request().postDataJSON()).toEqual({ tier: "discretionary" });
    expect(await saved.json()).toMatchObject({ episode_id: sealed, tier: "discretionary", decided_by: "principal" });
    await expect(page.getByText("披露级别已调整为「酌情」。", { exact: true })).toBeVisible();
    await expect(episode.locator(".tier-chip")).toHaveText("酌情");
    await expect(episode.getByText("判定 · 委托人", { exact: true })).toBeVisible();
    await expect(tierCount("酌情")).toHaveText("2");
    await expect(tierCount("仅原场合")).toHaveText("0");
    expect(writes).toEqual(["PUT"]);

    await page.reload();
    await authorize(page);
    await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
    await pick(page, page, "召回场域", "private");
    await recall(page, "最后一次联调");
    await expect(episode.locator(".tier-chip")).toHaveText("酌情");
    await expect(episode.getByText("判定 · 委托人", { exact: true })).toBeVisible();
    await expect(tierCount("酌情")).toHaveText("2");
  });

  test("the agent view labels each release and never renders pointer content", async ({ page }) => {
    await openMemory(page);
    const results = page.getByRole("region", { name: "召回结果列表" });
    const viewer = page.getByText("对方完整性", { exact: true });
    await pick(page, page, "召回场域", "group");
    const strict = await recall(page, "联调");
    expect(strict.request).toEqual({ arena_key: "group", query: "联调", limit: 12, include_invalidated: false });
    await expect(page.getByText("这个场域下没有匹配的情景记忆。")).toBeVisible();
    await expect(viewer).toHaveCount(0);

    await page.getByText("以 agent 视角查看", { exact: true }).click();
    await expect(page.getByRole("switch", { name: "以 agent 视角查看" })).toBeChecked();
    await expect(viewer).toBeVisible();
    const peer = await recall(page, "联调");
    expect(peer.request).toEqual({ ...strict.request, as_agent: true, viewer_integrity: "TrustedPeer" });
    expect(peer.body.hits.map((hit) => hit.release)).toEqual(["discretionary", "pointer"]);
    await expect(page.getByText(/agent 视角 · 对方为群内同伴/)).toBeVisible();
    await expect(results.getByRole("article")).toHaveCount(2);
    const released = results.getByRole("article").filter({ hasText: peer.body.hits[0].content });
    await expect(released.locator(".release-chip")).toHaveText("酌情放行");
    await expect(released.locator(".tier-chip")).toHaveText("酌情");
    await expect(released.getByText("放行自 管理员私域", { exact: true })).toBeVisible();
    const pointer = results.getByRole("article").filter({ hasText: "内容未获授权透露" });
    await expect(pointer).toHaveCount(1);
    await expect(pointer.locator(".release-chip")).toHaveText("仅存在");
    await expect(pointer.locator(".tier-chip")).toHaveText("仅原场合");
    await expect(pointer.getByRole("meter")).toHaveCount(0);
    await expect(pointer.getByText(/^(总分|PPR) /)).toHaveCount(0);
    await expect(results).not.toContainText("最后一次联调");

    await pick(page, page, "对方完整性", "外部访客");
    expect((await recall(page, "联调")).request.viewer_integrity).toBe("UntrustedExternal");
    await expect(page.getByText("这个场域下没有匹配的情景记忆。")).toBeVisible();

    // A public arena never receives discretionary content, so both related records reduce to pointers.
    await pick(page, page, "召回场域", "public");
    await pick(page, page, "对方完整性", "群内同伴");
    const lobby = await recall(page, "联调");
    expect(lobby.body.hits.map((hit) => [hit.release, hit.content])).toEqual([["pointer", ""], ["pointer", ""]]);
    await expect(results.getByText("内容未获授权透露", { exact: true })).toHaveCount(2);
    await expect(results.locator(".release-chip")).toHaveText(["仅存在", "仅存在"]);
    await expect(results).not.toContainText("联调");

    await page.getByText("以 agent 视角查看", { exact: true }).click();
    await expect(viewer).toHaveCount(0);
    const plain = await recall(page, "离线");
    expect(plain.request.as_agent).toBeUndefined();
    await expect(results.getByRole("article")).toHaveCount(2);
    await expect(results.locator(".release-chip")).toHaveCount(0);
    await expect(results.locator(".tier-chip")).toHaveText(["可公开", "可公开"]);
  });

  test("only the principal sees disclosure management and the newest-first release log", async ({ page }) => {
    const requested = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (/^\/api\/v1\/memory\/(releases|episodes\/)/.test(url.pathname)) requested.push(url.pathname + url.search);
    });
    await page.goto("/memory");
    await expect(page.getByText("需要控制令牌", { exact: true })).toBeVisible();
    for (const text of ["跨场合调取记录", "以 agent 视角查看", "对方完整性", "披露级别"]) {
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    }
    await expect(page.getByRole("group", { name: "有效情景的披露分级" })).toHaveCount(0);
    expect(requested).toEqual([]);
    expect((await page.request.get("/api/v1/memory/releases")).status()).toBe(401);
    expect((await page.request.put("/api/v1/memory/episodes/" + sealed + "/disclosure", { data: { tier: "shareable" } })).status()).toBe(401);

    await authorize(page);
    await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
    const log = page.getByRole("list", { name: "跨场合调取记录列表" });
    const rows = log.getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(log.locator(".release-chip")).toHaveText(["仅存在", "酌情放行", "可公开放行"]);
    await expect(rows.first()).toContainText("调取场域 group");
    await expect(rows.first()).toContainText("最后一次联调");
    await expect(rows.first()).toContainText("管理员私域");
    await expect(rows.last()).toContainText("调取场域 public");
    expect(new Set(requested)).toEqual(new Set(["/api/v1/memory/releases?limit=50"]));

    // Inspection, including the agent view, never adds a release record.
    await page.getByText("以 agent 视角查看", { exact: true }).click();
    await pick(page, page, "召回场域", "group");
    await recall(page, "联调");
    const [refreshed] = await Promise.all([page.waitForResponse((r) => r.url().includes("/memory/releases")),
      page.getByRole("button", { name: "刷新记录" }).click()]);
    expect((await refreshed.json()).releases).toHaveLength(3);
    await expect(rows).toHaveCount(3);

    await page.getByRole("button", { name: "已授权", exact: true }).click();
    await page.getByRole("button", { name: "清除令牌" }).click();
    await expect(page.getByText("需要控制令牌", { exact: true })).toBeVisible();
    for (const text of ["跨场合调取记录", "以 agent 视角查看", "对方完整性", "披露级别"]) {
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    }
    await expect(page.locator(".tier-chip, .release-chip")).toHaveCount(0);
  });

  test("an internal stimulus renders as one dimmed line instead of a chat bubble", async ({ page }) => {
    await page.goto("/");
    await authorize(page);
    await menu(page, "对话与场域").click();
    await page.locator(".conversation-controls .select__trigger").click();
    await page.getByRole("option", { name: /^private/ }).click();
    const thread = page.getByRole("list", { name: "最近对话" });
    const line = thread.locator('[data-internal="true"]');
    await expect(line).toHaveCount(1);
    await expect(line).toContainText("内部自省：静下来核对一件尚未确认的事");
    await expect(line.locator(".turn-body")).toHaveCount(0);
    expect(await line.evaluate((element) => element.classList.contains("turn"))).toBe(false);
    const summary = thread.locator('.turn[data-role="summary"] .turn-body');
    await expect(summary).toHaveText("记录一次离线联调的约定。");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const style = await line.evaluate((element) => {
        const text = getComputedStyle(element.querySelector(".turn-internal-text"));
        const own = getComputedStyle(element);
        return { whiteSpace: text.whiteSpace, textOverflow: text.textOverflow, lineHeight: parseFloat(own.lineHeight),
          height: element.getBoundingClientRect().height, opacity: Number(own.opacity), color: own.color };
      });
      expect(style.whiteSpace).toBe("nowrap");
      expect(style.textOverflow).toBe("ellipsis");
      expect(style.height).toBeLessThan(style.lineHeight * 1.5);
      expect(style.opacity).toBeLessThan(1);
      expect(style.color).not.toBe(await summary.evaluate((element) => getComputedStyle(element).color));
    }
  });
});
