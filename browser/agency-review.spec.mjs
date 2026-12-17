import { randomUUID } from "node:crypto";
import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({ baseURL:isolatedMockURL });
const button = (page, name) => page.getByRole("button", { name });
async function openReview(page) {
  await page.emulateMedia({ reducedMotion:"reduce" });
  await page.goto("/");
  await button(page, "令牌设置").click();
  await button(page, "使用演示令牌").click();
  await button(page, /关切与实践/).click();
  await page.getByRole("link", { name:"回看这项关切" }).click();
  await expect(page.getByRole("heading", { name:"联调记录", exact:true })).toBeVisible();
  return page.getByRole("complementary", { name:"当时的记录" });
}

test("从关切回看复核、后续观察和静默采纳，历史摘要无原文，注销清除记录", async ({ page }) => {
  const queries = [];
  page.on("request", request => {
    if (request.url().endsWith("/telemetry/query")) queries.push(request.postDataJSON());
  });
  const detail = await openReview(page);
  await expect(page.locator(".review-moment")).toHaveCount(4);
  await expect(detail).toContainText("已核对广播记录");
  await expect(detail).toContainText("记录动作 0 项");
  await expect(detail).toContainText("暂无可核对的完成证据");
  await expect(detail).toContainText("当前范围没有可核对的结果事件");
  await detail.getByText("当时如何分配注意力").click();
  await expect(detail).toContainText("选中净值0.24");
  const location = new URL(page.url());
  const concern_id = location.searchParams.get("concern");
  expect(queries[0]).toMatchObject({ kind:"AgencyDecision", concern_id, arena_key:"private" });
  expect(queries.some(row => row.wave_id && row.run_id && row.arena_key === "private")).toBe(true);
  expect(queries.some(row => row.goal_id && row.kind === "GoalEvidenceApplied" && !row.wave_id)).toBe(true);
  expect(page.url()).not.toContain(encodeURIComponent("联调记录"));
  const history = await page.request.post("/api/v1/telemetry/query", { headers:{ Authorization:"Bearer pcs-demo" },
    data:{ concern_id } });
  expect(await history.text()).not.toMatch(/延迟|切换|联调记录/);
  await button(page, /明确搁置/).click();
  await expect(detail).toContainText("当前快照没有可唯一匹配的模型原文");
  await expect(detail).not.toContainText("几次延迟");
  await button(page, /记录了关切.*#5/).click();
  await expect(detail).toContainText("新的一轮测量也在切换之后出现延迟");
  await page.getByRole("tab", { name:"本次会话" }).click();
  await expect(page.locator(".review-moment")).toHaveCount(4);
  await expect(page.getByText(/按浏览器接收时间/)).toBeVisible();
  await button(page, "已授权").click();
  await button(page, "清除令牌").click();
  await expect(page.getByRole("tab", { name:"行为回看" })).toHaveCount(0);
  await expect(page.locator(".review-record")).toHaveCount(0);
  await expect(page.getByText(/几次延迟|联调记录/)).toHaveCount(0);
});

test("独立的结果与撤回保留各自版本，不能覆盖当时的采纳记录", async ({ page }) => {
  const evidence = randomUUID();
  await page.route("**/api/v1/telemetry/query", async route => {
    const input = route.request().postDataJSON();
    if (input.kind !== "GoalEvidenceApplied") return route.continue();
    const row = { kind:input.kind, arena_key:input.arena_key, event_id:randomUUID(), run_id:randomUUID(),
      wave_id:null, task_id:null, trigger_seq:null, logical_id:null, attempt_id:null, at_ms:Date.now(),
      started_ms:null, duration_ms:null, details:{ goal_id:input.goal_id, concern_id:null,
        evidence_id:evidence, goal_revision:2, result:"fulfilled", status:"completed" } };
    const after = { ...row, event_id:randomUUID(), details:{ ...row.details, evidence_id:randomUUID(),
      goal_revision:3, result:{ retract:evidence }, status:"active" } };
    await route.fulfill({ json:{ events:[after,row], next_cursor:null, gaps:[], retention_hours:24 } });
  });
  const detail = await openReview(page);
  await expect(detail).toContainText("采纳了新目的");
  const changes = detail.getByRole("region", { name:"独立目标证据" });
  await expect(changes).toContainText("v2 · 确认达成 · 已完成");
  await changes.getByText("v3 · 撤回证据 · 跟进中").click();
  await expect(changes).toContainText("撤回 " + evidence);
  await detail.getByRole("link", { name:"跟踪这个目标" }).click();
  await expect(page.locator(".review-moment")).toHaveCount(1);
  await expect(changes).toContainText("撤回证据");
});

test("明暗主题下回看可用键盘选择，窄屏原位展开，文字和焦点保持对比", async ({ page }) => {
  const detail = await openReview(page);
  const choice = button(page, /明确搁置/);
  for (const theme of ["light","dark"]) {
    if (theme === "dark") await button(page, "切换夜间模式").click();
    for (const width of [1440,390,320]) {
      await page.setViewportSize({ width, height:860 });
      await choice.focus();
      await page.keyboard.press("Enter");
      await expect(choice).toHaveAttribute("aria-pressed","true");
      await expect(detail).toContainText("明确搁置只针对这次复核");
      const result = await page.evaluate(() => {
        const pick = selector => document.querySelector(selector);
        const rect = selector => pick(selector).getBoundingClientRect();
        const selected = rect(".review-moment[aria-pressed=true]");
        const record = rect(".review-record");
        const ctx = document.createElement("canvas").getContext("2d");
        function light(color) {
          ctx.fillStyle = color; ctx.fillRect(0,0,1,1);
          const [r,g,b] = Array.from(ctx.getImageData(0,0,1,1).data, v => v/255)
            .map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
          return .2126*r + .7152*g + .0722*b;
        }
        function contrast(selector, backdrop, key="color") {
          const a = light(getComputedStyle(pick(selector))[key]), b = light(getComputedStyle(pick(backdrop)).backgroundColor);
          return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        }
        const active = ".review-moment[aria-pressed=true]";
        return {
          overflow:document.documentElement.scrollWidth-innerWidth,
          focus:parseFloat(getComputedStyle(pick(active)).outlineWidth),
          ring:contrast(active, ".review-journal", "outlineColor"),
          text:Math.min(contrast(active+" small",active), contrast(".review-limit",".review-limit"),
            contrast(".review-state b",".review-state b"), contrast(".review-record h3",".review-record")),
          position:innerWidth > 1000 ? record.left > selected.right : record.top >= selected.bottom-1,
        };
      });
      expect(result.overflow).toBeLessThanOrEqual(1);
      expect(result.position).toBe(true);
      expect(result.focus).toBeGreaterThanOrEqual(2);
      expect(result.ring).toBeGreaterThanOrEqual(3);
      expect(result.text).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("账本的回执缓存区分生成模型和 Jev 的未知样本，单页筛选不冒充全量", async ({ page }) => {
  await page.goto("/usage");
  await button(page, "令牌设置").click();
  await button(page, "使用演示令牌").click();
  await page.getByRole("tab", { name:"费用明细" }).click();
  const summary = page.getByRole("region", { name:"回执缓存占比" });
  await expect(summary).toContainText("29.95%");
  await expect(summary).toContainText("有效回执 1 / 5");
  await expect(summary).toContainText("Jev暂无样本有效回执 0 / 2");
  await page.getByPlaceholder("模型、币种、请求或尝试 ID").fill("claude_sonnet");
  await expect(summary).toHaveCount(0);
});
