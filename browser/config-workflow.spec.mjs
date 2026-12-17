import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({ baseURL: isolatedMockURL });

const button = (page, name) => page.getByRole("button", { name, exact: true });
const nav = (page, name) => page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name, exact: true }).click();
const section = (page, name) => page.getByRole("tab", { name: new RegExp("^" + name) }).click();
const bundle = async page => (await (await page.request.get("/api/v1/config/bundle", {
  headers: { Authorization: "Bearer pcs-demo" },
})).json());

async function login(page) {
  await page.goto("/");
  await button(page, "令牌设置").click();
  await button(page, "使用演示令牌").click();
  await expect(button(page, "已授权")).toBeVisible();
  await nav(page, "在线配置与模型路由");
  await section(page, "模型目录");
}

async function rename(page, id, name) {
  await button(page, "编辑模型 " + id).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型 " + id });
  await dialog.getByLabel("显示名称（可选）").fill(name);
  await button(dialog, "应用到草稿").click();
}

async function save(page) {
  const response = page.waitForResponse(r => r.url().endsWith("/api/v1/config/models") && r.request().method() === "PUT");
  await button(page, "保存模型目录").click();
  expect((await response).ok()).toBe(true);
  await expect(button(page, "保存模型目录")).toHaveCount(0);
}

test("catalog drafts survive workspace changes and previews do not publish", async ({ page }) => {
  await login(page);
  const before = await bundle(page);
  await button(page, "补全资料 gpt4o").click();
  const dialog = page.getByRole("dialog", { name: "补全模型资料" });
  await expect(dialog).toContainText("上下文窗口");
  await button(dialog, "应用到草稿").click();
  await nav(page, "用量管理");
  await nav(page, "在线配置与模型路由");
  await button(page, "查看差异").click();
  await expect(page.getByRole("region", { name: "完整配置差异" })).toContainText("context_window");
  await button(page, "返回编辑").click();
  expect((await bundle(page)).version).toBe(before.version);
  await save(page);
  const after = (await bundle(page)).parsed.models;
  expect(after.routes).toEqual(before.parsed.models.routes);
  const { metadata, ...row } = after.models.find(model => model.id === "gpt4o");
  expect(metadata.context_window).toBeGreaterThan(0);
  const original = { ...before.parsed.models.models.find(model => model.id === "gpt4o") };
  delete original.metadata;
  expect(row).toEqual(original);
});

test("two tabs keep independent edits, resolve a conflict into a draft before publishing", async ({ page, context }) => {
  const other = await context.newPage();
  await login(page);
  await login(other);
  await rename(page, "gpt4o", "窗口 A 的主模型");
  await rename(other, "gpt4o_mini", "窗口 B 的轻量模型");
  await save(page);
  await save(other);
  const names = async () => Object.fromEntries((await bundle(page)).parsed.models.models.map(row => [row.id, row.display_name]));
  expect(await names()).toMatchObject({ gpt4o: "窗口 A 的主模型", gpt4o_mini: "窗口 B 的轻量模型" });
  await rename(page, "gpt4o", "我的新名称");
  await rename(other, "gpt4o", "对方的新名称");
  await save(other);
  await button(page, "保存模型目录").click();
  const dialog = page.getByRole("dialog", { name: "同一项配置有不同修改" });
  await expect(dialog).toContainText("对方的新名称");
  await dialog.getByText("使用草稿", {exact:true}).click();
  await expect(dialog.getByRole("radio", {name: "使用草稿"})).toBeChecked();
  await button(dialog, "合并到草稿").click();
  expect((await names()).gpt4o).toBe("对方的新名称");
  await save(page);
  expect(await names()).toMatchObject({ gpt4o: "我的新名称", gpt4o_mini: "窗口 B 的轻量模型" });
  await other.close();
});

test("the half-life matrix preserves numeric data and unrelated tuple positions", async ({ page }) => {
  await login(page);
  await section(page, "人格与稳态先验");
  const field = page.getByRole("spinbutton", {name:"精力半衰期（秒）"});
  await expect(field).toHaveValue("46.209812037329684");
  await field.fill("60");
  const pending = page.waitForRequest(r => r.url().endsWith("/api/v1/config/validate"));
  await button(page, "干跑校验").click();
  const motivation = (await pending).postDataJSON().structured.dynamics_prior.motivation;
  expect(motivation.half_life_seconds).toEqual([60, 7200, 3600, 14400]);
  expect(motivation.weights).toEqual([1, 2, 4, 4]);
  await expect(page.getByText("干跑校验通过", {exact:true})).toBeVisible();
});

test("image-only memory recall keeps attachment order, supports removal and does not return all mock rows", async ({ page }) => {
  await login(page);
  await nav(page, "记忆与实体");
  await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await page.locator('input[type="file"]').setInputFiles(["a.png","b.png"].map(name => ({ name, mimeType: "image/png", buffer: bytes })));
  await button(page, "移除第 1 张图片 a.png").click();
  await expect(button(page, "移除第 1 张图片 b.png")).toBeVisible();
  const pending = page.waitForResponse(r => r.url().endsWith("/api/v1/memory/recall"));
  await button(page, "召回").click();
  const response = await pending;
  expect(response.request().postDataJSON()).toMatchObject({ query: "", attachments: [{media_type:"image/png", data_base64:bytes.toString("base64")}] });
  expect((await response.json()).hits).toEqual([]);
});

test("deleting one published model never publishes a separate draft in the same section", async ({ page }) => {
  await login(page);
  await rename(page, "gpt4o", "保留在草稿");
  await button(page, "删除模型 gpt4o_mini").click();
  await button(page, "确认删除并保存").click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  const models = (await bundle(page)).parsed.models.models;
  expect(models.some(model => model.id === "gpt4o_mini")).toBe(false);
  expect(models.find(model => model.id === "gpt4o").display_name).not.toBe("保留在草稿");
  await expect(page.getByText("保留在草稿", { exact: true })).toBeVisible();
  await save(page);
  expect((await bundle(page)).parsed.models.models.find(row => row.id === "gpt4o").display_name).toBe("保留在草稿");
});

test("the saved provider split action opens discovery and comma typing commits separate tags", async ({ page }) => {
  await login(page);
  await section(page, "供应商");
  await button(page, "编辑 openai_main").click();
  await button(page, "更多保存方式").click();
  await page.getByRole("menuitem", { name: "保存并获取模型" }).click();
  const discovery = page.getByRole("dialog", { name: "添加模型" });
  await expect(discovery.getByText("gpt-4o", {exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  await button(page, "编辑模型 gpt4o").click();
  const dialog = page.getByRole("dialog", {name:"编辑模型 gpt4o"});
  await dialog.getByRole("button", {name:/元数据/}).click();
  const tags = dialog.getByRole("textbox", {name:/输入模态/});
  await tags.pressSequentially("text,image");
  await tags.press("Enter");
  await button(dialog, "应用到草稿").click();
  await save(page);
  const model = (await bundle(page)).parsed.models.models.find(row => row.id === "gpt4o");
  expect(model.metadata.input_modalities).toEqual(["text", "image"]);
});
