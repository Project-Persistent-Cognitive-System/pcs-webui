import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({ baseURL: isolatedMockURL });
const demo = "/memory?wave=wave-12&run=019b6000-5000-7000-8000-000000000001&arena=public";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const tab = (page, name) => page.getByRole("tab", { name, exact: true }).click();
async function login(page, path = "/memory") {
  await page.goto(path);
  await button(page, "令牌设置").click();
  await button(page, "使用演示令牌").click();
  await expect(page.getByRole("group", { name: "记忆星图关系网络" })).toBeVisible();
}
async function pick(page, label, value) {
  await page.locator(".select").filter({ has: page.getByText(label, { exact: true }) }).getByRole("button").click();
  await page.getByRole("option", { name: value, exact: true }).click();
}

test("memory workbench only marks matching compiled evidence, scopes selection and preserves chart controls", async ({ page }) => {
  await login(page, demo);
  const chart = page.getByRole("group", { name: "记忆星图关系网络" });
  const inspector = page.getByRole("complementary", { name: "记忆详情" });
  await expect(chart.locator('[data-evidence="broadcast"]')).toHaveCount(1);
  await expect(inspector).toContainText("已编入规划 · 波次已广播");
  await chart.locator('[data-evidence="context"]').press("Enter");
  await expect(inspector).toContainText("已召回");
  await expect(inspector).not.toContainText("波次已广播");
  await button(page, "放大星图").click();
  await expect(button(page, "星图复位")).toHaveText("125%");
  await chart.press("Home");
  await expect(button(page, "星图复位")).toHaveText("100%");
  await page.getByText("向量相似", { exact: true }).click();
  await expect(chart.locator('[data-type="similarity"]')).not.toHaveCount(0);
  await tab(page, "记忆管理");
  await expect(page.getByRole("region", { name: "记忆列表" })).toContainText("已编入规划");
  await page.getByRole("searchbox", { name: "筛选本页记忆" }).fill("运行笔记");
  await expect(page.locator(".memory-row")).toHaveCount(1);
  await pick(page, "记忆场域", "private");
  await expect(page.getByRole("region", { name: "记忆列表" })).not.toContainText("运行笔记");
  await expect(page.getByRole("searchbox", { name: "筛选本页记忆" })).toHaveValue("");
  await expect(button(page, "查看波次")).toHaveCount(0);
});

test("paging is cursor based and resets when a relationship is focused", async ({ page }) => {
  await page.route("**/api/v1/memory/graph", async route => {
    const response = await route.fetch({ postData: { ...route.request().postDataJSON(), limit: 1 } });
    await route.fulfill({ response });
  });
  await login(page);
  await tab(page, "记忆管理");
  await expect(button(page, "上一页记忆")).toBeDisabled();
  const first = await page.locator(".memory-row").textContent();
  await button(page, "下一页记忆").click();
  await expect(button(page, "下一页记忆")).toBeDisabled();
  await expect(page.locator(".memory-row")).not.toHaveText(first);
  await button(page, "上一页记忆").click();
  await expect(page.locator(".memory-row")).toHaveText(first);
  await button(page, "下一页记忆").click();
  await button(page, "聚焦关联").click();
  await expect(button(page, "上一页记忆")).toBeDisabled();
  await expect(button(page, "退出聚焦")).toBeVisible();
});

test("manual memory lifecycle keeps old contents, reason and links and only writes after confirmation", async ({ page }) => {
  await login(page);
  await button(page, "新增记忆").click();
  const create = page.getByRole("dialog", { name: "新增记忆" });
  await expect(button(create, "保存记忆")).toBeDisabled();
  await create.getByRole("textbox", { name: "情景正文" }).fill("第一次会议约在周二");
  await create.locator(".checkbox").filter({ hasText: "示例联系人 A" }).click();
  await expect(create.getByRole("checkbox", { name: /示例联系人 A/ })).toBeChecked();
  const [created] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/memory/episodes")),
    button(create, "保存记忆").click()]);
  expect(created.request().postDataJSON()).toEqual({ content: "第一次会议约在周二", arena_key: "public",
    entity_ids: ["demo-contact-a"], disclosure: "sealed" });
  const id = (await created.json()).episode_id;
  const detail = page.getByRole("complementary", { name: "记忆详情" });
  await expect(detail).toContainText("第一次会议约在周二");
  await button(detail, "修订记忆").click();
  const edit = page.getByRole("dialog", { name: "修订记忆" });
  await edit.getByRole("textbox", { name: "情景正文" }).fill("会议改在周三");
  await expect(button(edit, "提交修订")).toBeDisabled();
  await edit.getByRole("textbox", { name: "修订原因" }).fill("收到新的日历邀请");
  const [revised] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/episodes/" + id + "/revisions")),
    button(edit, "提交修订").click()]);
  expect(revised.ok()).toBe(true);
  await expect(detail).toContainText("收到新的日历邀请");
  await detail.getByRole("button", { name: /上一版/ }).click();
  await expect(detail).toContainText("已过期");
  await expect(button(detail, "修订记忆")).toHaveCount(0);
  await detail.getByRole("button", { name: /修订版/ }).click();
  await expect(detail).toContainText("会议改在周三");
  await pick(page, "披露级别", "酌情");
  await button(page.getByRole("alertdialog"), "确认调整").click();
  await expect(detail.getByRole("button", { name: /披露级别/ })).toContainText("酌情");
  await button(detail, "标记过期").click();
  await button(page.getByRole("alertdialog"), "确认标记过期").click();
  await expect(detail).toContainText("已过期");
  await expect(button(detail, "标记过期")).toHaveCount(0);
  expect(page.url()).toBe(new URL("/memory", page.url()).href);
});

test("graph, list and editor fit both themes on narrow screens without leaking stored data", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await login(page);
  for (const label of ["记忆星图", "记忆管理", "实体管理", "召回与审计"]) {
    await tab(page, label);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await tab(page, "记忆星图");
  await button(page, "切换夜间模式").click();
  await button(page, "新增记忆").click();
  const dialog = page.getByRole("dialog", { name: "新增记忆" });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await button(dialog, "取消").click();
  await button(page, "已授权").click();
  await button(page, "清除令牌").click();
  await expect(page.getByText("需要控制令牌", { exact: true })).toBeVisible();
  await expect(page.locator(".atlas-map, .memory-inspector")).toHaveCount(0);
});
