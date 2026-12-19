import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({ baseURL: isolatedMockURL });
const dialog = page => page.getByRole("dialog", { name: "访问授权" });
const pairing = page => dialog(page).getByLabel("本机配对码");
const dynamic = page => dialog(page).getByLabel("6 位动态码");
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const qr = page => page.getByRole("img", { name: "PCS 验证器绑定二维码" });
const pair = "p".repeat(43);
const enrollment = { enrollment_id: "e".repeat(43), qr: Array(21).fill("01".repeat(10) + "0") };

async function status(page, mode = "totp", bound = false) {
  await page.route("**/api/v1/auth/status", route =>
    route.fulfill({ json: { mode, bound, authenticated: false } }));
}

for (const theme of ["light", "dark"]) test("first binding guides paste and confirmation in " + theme, async ({ page }) => {
  await status(page);
  await page.addInitScript(value => history.replaceState({ pcsTheme: value }, ""), theme);
  await page.setViewportSize({ width: theme === "dark" ? 320 : 1280, height: 740 });
  let begin = 0, confirm = 0;
  await page.route("**/api/v1/auth/pair/begin", route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ pairing_code: pair });
    begin++;
    return route.fulfill({ json: enrollment });
  });
  await page.route("**/api/v1/auth/pair/confirm", route => {
    expect(route.request().postDataJSON()).toEqual({ enrollment_id: enrollment.enrollment_id, code: "013420" });
    confirm++;
    return route.fulfill({ json: { token: "t".repeat(43), expires_in: 1800 } });
  });
  await page.goto("/telemetry/settings");
  await expect(pairing(page)).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.getByLabel("本机配对码")).toHaveCount(1);
  await dialog(page).locator("summary").click();
  await expect(dialog(page).getByText(/pcs-app auth pair/)).toBeVisible();
  await pairing(page).fill(pair + "x");
  await expect(button(dialog(page), "显示二维码")).toBeDisabled();
  await expect(dialog(page).getByText(/请完整复制/)).toBeVisible();
  expect(begin).toBe(0);
  await pairing(page).fill("  " + pair + " ");
  await pairing(page).press("Enter");
  await expect(qr(page)).toBeVisible();
  await expect(dynamic(page)).toBeFocused();
  await expect(dialog(page).getByRole("timer")).toContainText(/二维码剩余 [45]:/);
  expect(begin).toBe(1);
  expect(await dialog(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dynamic(page).fill("013 420");
  await dynamic(page).press("Enter");
  await expect(dialog(page)).toBeHidden();
  await expect(qr(page)).toHaveCount(0);
  expect(confirm).toBe(1);
  expect(new URL(page.url()).search).toBe("");
  expect(await page.evaluate(() => Object.keys(history.state))).toEqual(["pcsTheme"]);
});

test("expired QR and rejected pairing restart without reusing secrets", async ({ page, allowedNetworkErrors }) => {
  await page.clock.install();
  await status(page);
  allowedNetworkErrors.push(["/api/v1/auth/pair/begin", 401]);
  let count = 0;
  await page.route("**/api/v1/auth/pair/begin", route =>
    count++ ? route.fulfill({ json: enrollment }) : route.fulfill({ status: 401, json: {} }));
  await page.goto("/");
  await pairing(page).fill(pair);
  await pairing(page).press("Enter");
  await expect(dialog(page).getByRole("alert")).toContainText(":pair");
  await expect(pairing(page)).toHaveValue("");
  await pairing(page).fill("q".repeat(43));
  await pairing(page).press("Enter");
  await expect(qr(page)).toBeVisible();
  await dynamic(page).fill("123");
  await page.clock.fastForward(301000);
  await expect(qr(page)).toHaveCount(0);
  await expect(dialog(page).getByRole("alert")).toContainText("二维码已过期");
  await expect(pairing(page)).toHaveValue("");
  await pairing(page).fill("r".repeat(43));
  await pairing(page).press("Enter");
  await button(dialog(page), "重新配对").click();
  await expect(pairing(page)).toHaveValue("");
  await expect(qr(page)).toHaveCount(0);
  expect(count).toBe(3);
});

test("closing the setup aborts pending work, keeps read-only navigation and reopens cleanly", async ({ page }) => {
  await status(page);
  let pending;
  await page.route("**/api/v1/auth/pair/begin", route => { pending = route; });
  await page.goto("/plugins");
  await pairing(page).fill(pair);
  const aborted = page.waitForEvent("requestfailed", request => request.url().endsWith("/auth/pair/begin"));
  await pairing(page).press("Enter");
  await expect.poll(() => Boolean(pending)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await aborted;
  await pending.fulfill({ json: enrollment });
  await button(page, "绑定验证器").click();
  await expect(pairing(page)).toHaveValue("");
  await expect(qr(page)).toHaveCount(0);
});

test("returning users and read-only entrances do not start setup", async ({ page }) => {
  for (const [mode, bound, action] of [["totp", true, "动态码登录"], ["legacy", false, "令牌设置"], ["public", false, "令牌设置"]]) {
    await status(page, mode, bound);
    await page.goto("/telemetry/settings");
    await expect(page.getByText(mode === "totp" ? "动态码登录" : mode === "legacy" ? "控制令牌" : "当前入口用于匿名观察。", { exact: true }).last()).toBeVisible();
    await expect(button(page, action)).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByLabel("本机配对码")).toHaveCount(0);
  }
});
