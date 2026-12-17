import { expect, isolatedMockURL, test } from "./fixtures.mjs";

async function authorize(page) {
  await page.getByRole("button", { name: "令牌设置", exact: true }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  await expect(page.getByRole("button", { name: "已授权", exact: true })).toBeVisible();
}

async function choose(page, field, option) {
  await page.locator(".select").filter({ has: page.getByText(field, { exact: true }) }).getByRole("button").click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.describe("telemetry analysis", () => {
  test.use({ baseURL: isolatedMockURL });

  test("wave drilldown distinguishes receipt dots and historical durations, with memory evidence", async ({ page }) => {
    await page.goto("/");
    await authorize(page);
    await page.getByRole("button", { name: /wave-12/ }).click();
    await page.getByRole("link", { name: "分析此波次" }).click();
    await expect(page).toHaveURL(/\/telemetry\?wave=wave-12/);
    const chart = page.getByRole("region", { name: "执行时间轴" });
    await expect(chart.getByText("接收时间", { exact: true })).toBeVisible();
    await expect(chart.locator('[data-span="true"]')).toHaveCount(0);
    await choose(page, "时间范围", "最近 24 小时");
    await expect(chart.getByText("源端时间")).toBeVisible();
    await expect(chart.locator('[data-span="true"]')).toHaveCount(1);
    await chart.getByRole("button", { name: /规划记忆/ }).click();
    const drawer = page.getByRole("dialog", { name: "规划记忆详情" });
    await expect(drawer).toContainText("编入规划");
    await expect(drawer.getByRole("link", { name: "查看波次记忆" })).toHaveAttribute("href", /memory\?wave=wave-12&run=.+&arena=public/);
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "清除定位" }).click();
    await expect(page).toHaveURL(/\/telemetry$/);
    await page.getByRole("tab", { name: "调用树" }).click();
    await expect(page.locator(".trace-attempt").first()).toBeVisible();
    await page.getByRole("searchbox", { name: "定位事件" }).fill("claude_sonnet");
    await expect(page.locator(".trace-attempt").first()).toContainText("claude_sonnet");
    await page.getByRole("button", { name: "暂停跟随" }).click();
    await expect(page.getByRole("button", { name: "恢复跟随" })).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test("settings require authorization and explicit confirmation before clearing detail", async ({ page }) => {
    const writes = [];
    page.on("request", request => {
      if (request.method() === "PUT" && request.url().endsWith("/telemetry/settings")) writes.push(request.postDataJSON());
    });
    await page.goto("/telemetry");
    await expect(page.getByRole("button", { name: "保留设置" })).toHaveCount(0);
    await authorize(page);
    await page.getByRole("button", { name: "保留设置" }).click();
    const drawer = page.getByRole("dialog", { name: "保留设置" });
    await drawer.getByText("保留历史摘要", { exact: true }).click();
    const save = drawer.getByRole("button", { name: "删除并保存" });
    await expect(save).toBeDisabled();
    expect(writes).toEqual([]);
    await drawer.getByText("确认删除这些记录", { exact: true }).click();
    await save.click();
    await expect(drawer).toBeHidden();
    expect(writes).toEqual([{ revision: 1, retention_hours: 0 }]);
    await choose(page, "时间范围", "最近 24 小时");
    await expect(page.getByText("历史保留已关闭，可在保留设置中开启。")).toBeVisible();
  });
});
