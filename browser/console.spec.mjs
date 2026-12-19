import { parse, stringify } from "smol-toml";
import { expect, isolatedMockURL, test } from "./fixtures.mjs";

const auth = { Authorization: "Bearer pcs-demo" };
async function signIn(page) {
  await page.goto("/");
  await page.getByRole("button", { name: "令牌设置", exact: true }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  await expect(page.getByRole("button", { name: "已授权", exact: true })).toBeVisible();
}
async function pick(page, field, option) {
  await page.locator(".select").filter({ has: page.getByText(field, { exact: true }) }).getByRole("button").click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
const menu = (page, label) => page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: label, exact: true });

test.describe("interaction feedback", () => {
  test.use({ baseURL: isolatedMockURL });
  const path = "/api/v1/control/feedback";
  const panel = page => page.getByRole("region", { name: "最近互动反馈" });
  async function selectReception(page, name) {
    // HeroUI Radio uses a visually hidden React Aria input and a visible clickable label.
    await page.getByRole("alertdialog").getByText(name, { exact: true }).click();
    await expect(page.getByRole("radio", { name, exact: true })).toBeChecked();
  }
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  async function open(page) {
    await signIn(page);
    await menu(page, "对话与场域").click();
    await expect(page.getByRole("heading", { name: "对话与场域" })).toBeVisible();
  }

  test("principal corrects and withdraws only the selected interaction after explicit confirmation", async ({ page, request }) => {
    const writes = [];
    page.on("request", req => { if (req.url().endsWith(path)) writes.push(req.postDataJSON()); });
    await page.goto("/arenas");
    await expect(page.getByText("连接到 PCS，开始对话")).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    expect((await request.put(path, { data: {} })).status()).toBe(401);
    expect((await request.put("/api/v1/control/goals/evidence", { data: {} })).status()).toBe(401);
    expect((await request.post(path, { data: {} })).status()).toBe(404);
    expect((await request.put(path, { data: {}, headers: { ...auth, Origin: "http://external.invalid" } })).status()).toBe(403);
    await open(page);
    await expect(panel(page)).toContainText("#42 · peer:alice");
    await expect(panel(page)).toContainText("模型推测 · 愿意继续");
    await button(page, "校正反馈").click();
    await expect(button(page, "确认记录")).toBeDisabled();
    await selectReception(page, "不愿继续本次交流");
    await button(page, "取消").click();
    expect(writes).toHaveLength(0);
    await button(page, "校正反馈").click();
    await selectReception(page, "不愿继续本次交流");
    await button(page, "确认记录").click();
    await expect(panel(page)).toContainText("明确反馈 · 不愿继续");
    expect(writes).toEqual([{ id: expect.stringMatching(/^[\da-f-]{36}$/), task_id: expect.any(String), revision: 1, reception: "decline" }]);
    expect((await request.put(path, { headers: auth, data: writes[0] })).status()).toBe(409);
    await button(page, "校正反馈").click();
    await selectReception(page, "撤回本次反馈，恢复为未知");
    await button(page, "确认撤回").click();
    await expect(panel(page)).toContainText("反馈已撤回");
    await expect(button(page, "记录反馈")).toBeVisible();
    expect(writes[1]).toEqual({ ...writes[0], id: expect.not.stringMatching(writes[0].id), revision: 2, reception: null });
    expect(writes).toHaveLength(2);
    await button(page, "记录反馈").click();
    await expect(page.getByRole("radio", { name: /撤回/ })).toHaveCount(0);
    await selectReception(page, "愿意继续本次交流");
    await button(page, "确认记录").click();
    await expect(panel(page)).toContainText("明确反馈 · 愿意继续");
  });

  test("narrow screens keep the target readable and long anchors inside the confirmation", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 680 });
    const sender = "peer:" + "a".repeat(251);
    await page.route("**/api/v1/state", async route => {
      const response = await route.fetch();
      const json = await response.json();
      if (json.mind) json.mind.interactions.attempts[0].sender = sender;
      await route.fulfill({ response, json });
    });
    await page.goto("/arenas");
    await button(page, "令牌设置").click();
    await button(page, "使用演示令牌").click();
    await expect(panel(page)).toContainText(sender);
    await expect.poll(() => panel(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button(page, "校正反馈").click();
    const dialog = page.getByRole("alertdialog", { name: "对方愿意继续这次交流吗？" });
    await expect(dialog).toContainText(sender);
    await expect.poll(() => dialog.getByText(sender, { exact: false }).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(button(page, "确认记录")).toBeInViewport();
  });

  test("pending or conflicting receipts never claim success", async ({ page, allowedNetworkErrors }) => {
    await open(page);
    allowedNetworkErrors.push([path, 409]);
    for (const [status, notice] of [[409, "记录已变化"], [202, "反馈待核对"]]) {
      await page.route("**" + path, route => route.fulfill({ status, json: { id: route.request().postDataJSON().id, pending: true } }), { times: 1 });
      await button(page, "校正反馈").click();
      await selectReception(page, "不愿继续本次交流");
      await button(page, "确认记录").click();
      await expect(panel(page).getByRole("status")).toContainText(notice);
      await expect(panel(page)).toContainText("模型推测 · 愿意继续");
    }
    await expect(button(page, "校正反馈")).toBeDisabled();
  });

  test("goal evidence is read-only in Mock, and a queued write needs matching state on the real UI path", async ({ page }) => {
    await signIn(page);
    await button(page, "目标详情").click();
    await expect(page.getByText("演示环境仅展示目标，不提交证据。")).toBeVisible();
    await expect(button(page, "核对并提交")).toHaveCount(0);

    // Only this isolated fixture advertises a live gateway. Never dispatch a real write.
    let write, goalId, published = false;
    await page.route("**/_webui/runtime", route => route.fulfill({ json: { mode: "live", upstream: null } }));
    await page.route("**/api/v1/state", async route => {
      const response = await route.fetch();
      const json = await response.json();
      if (json.mind) {
        const p = json.mind.temporal_goals[0].progress;
        goalId = p.id;
        if (published) Object.assign(p, { revision: 2, status: "completed", evidence: write.id, completion: write.id, seen: [write.id] });
      }
      await route.fulfill({ response, json });
    });
    await page.route("**/api/v1/control/goals/evidence", route => {
      expect(route.request().method()).toBe("PUT");
      write = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { id: write.id, pending: true } });
    });
    await page.reload();
    await button(page, "令牌设置").click();
    await page.getByPlaceholder("输入控制令牌").fill("pcs-demo");
    await button(page, "使用令牌").click();
    await button(page, "目标详情").click();
    await button(page, "已完成").click();
    await button(page, "核对并提交").click();
    expect(write).toBeUndefined();
    await button(page, "确认提交").click();
    await expect(page.getByText(/目标记录待核对/)).toBeVisible();
    expect(write).toEqual({ id: expect.stringMatching(/^[\da-f-]{36}$/), goal: goalId, revision: 1, result: "fulfilled" });
    await expect(button(page, "已完成")).toBeDisabled();
    published = true;
    await button(page, "刷新核对").click();
    await expect(page.getByText("已核对本次提交")).toBeVisible();
    await expect(button(page, "撤回证据")).toBeEnabled();
  });

  for (const legacy of [true, false]) test("no operations for " + (legacy ? "legacy snapshots" : "ineligible records"), async ({ page }) => {
    await page.route("**/api/v1/state", async route => {
      const response = await route.fetch();
      const json = await response.json();
      if (json.mind) {
        const [item] = json.mind.interactions.attempts;
        if (legacy) delete json.mind.interactions;
        else json.mind.interactions.attempts = [
          { complete: false }, { sender: null }, { delivered_segments: 0 }, { arena: "private" },
          { observed_at: Date.now() - 31 * 86400000 }, { observed_at: Date.now() + 86400000 },
        ].map(fields => ({ ...item, ...fields }));
      }
      await route.fulfill({ response, json });
    });
    await open(page);
    await expect(button(page, "场域详情")).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });
});

test.describe("v0.6 merged workspaces", () => {
  test.use({baseURL: isolatedMockURL});
  const tab = (page, name) => page.getByRole("tab", {name, exact:true}).click();
  const section = (page, name) => page.getByRole("tab", {name:new RegExp("^" + name)}).click();
  const raw = page => page.getByRole("textbox", {name:"Raw TOML 配置"});

  async function openWorkspace(page, name) {
    await signIn(page);
    await menu(page, name).click();
  }

  test("provider probe explains a legacy endpoint error without revealing draft credentials", async ({ page, allowedNetworkErrors }) => {
    await openWorkspace(page, "在线配置与模型路由");
    await page.getByRole("button", { name: "编辑 gemini_main" }).click();
    const dialog = page.getByRole("dialog", { name: "编辑 gemini_main" });
    await dialog.getByText("直接填写本地 API Key", { exact: true }).click();
    const key = "fixture-inline-secret";
    await dialog.getByLabel("本地 API Key", { exact: true }).fill(key);
    await dialog.getByRole("button", { name: "应用到草稿" }).click();
    const path = "/api/v1/config/providers/test";
    allowedNetworkErrors.push([path, 404]);
    await page.route("**" + path, route => route.fulfill({ status: 404, json: {
      errors: [{ path: "provider", message: "端点不存在 " + key + " pcs-demo" }],
    } }));
    const card = page.locator(".provider-card").filter({ has: page.getByText("gemini_main", { exact: true }) });
    await card.getByRole("button", { name: "测试连接" }).click();
    await expect(card.getByRole("status")).toContainText("请确认 PCS 版本支持连接测试。provider · 端点不存在 [redacted] [redacted]（404）");
  });

  test("entity creation and correction persist baseline style and signed facets, with a visible neutral tick", async ({page}) => {
    await openWorkspace(page,"记忆与实体");
    await page.getByRole("tab", { name: "实体管理", exact: true }).click();
    await page.getByRole("button",{name:"新建实体",exact:true}).click();
    const create = page.getByRole("dialog",{name:"新建实体"});
    await create.getByRole("textbox",{name:"实体标识"}).fill("bad id");
    await create.getByRole("button",{name:"创建实体"}).click();
    await expect(create.getByRole("alert")).toContainText("空白");
    await create.getByRole("textbox",{name:"实体标识"}).fill("review-contact");
    await create.getByRole("textbox",{name:"实体名称"}).fill("校对实体");
    await create.getByRole("textbox",{name:"表达基准"}).fill("  先给结论  ");
    await create.getByRole("button",{name:"添加分片",exact:true}).click();
    const facet = create.getByRole("group",{name:"公开",exact:true});
    await facet.getByRole("spinbutton",{name:/信任/}).fill("-0.6");
    await expect(facet.getByRole("spinbutton",{name:/温暖/})).toHaveValue("0");
    await pick(page,"新分片密级","指定场域");
    await create.getByRole("textbox",{name:"分片场域标识"}).fill("group");
    await create.getByRole("button",{name:"添加分片",exact:true}).click();
    await expect(create.getByRole("button",{name:"添加分片",exact:true})).toBeDisabled();
    await create.getByRole("textbox",{name:"分片场域标识"}).fill("group");
    await expect(create.getByRole("button",{name:"添加分片",exact:true})).toBeDisabled();
    await create.getByRole("button",{name:"创建实体"}).click();
    const card = page.locator(".profile-card").filter({hasText:"校对实体"});
    const meters = card.locator(".svg-meter");
    await expect(meters).toHaveCount(2);
    await expect(meters.locator('line[x1="50%"][x2="50%"]')).toHaveCount(2);
    await expect(meters.first().locator(".meter-fill")).toHaveAttribute("x","20%");
    await expect(meters.first().locator(".meter-fill")).toHaveAttribute("width","30%");
    await expect(meters.last().locator(".meter-fill")).toHaveAttribute("width","0%");
    await card.getByRole("button",{name:"校对实体的画像详情"}).click();
    const edit = page.getByRole("dialog",{name:"校对实体"});
    await expect(edit.getByText("先给结论",{exact:true})).toBeVisible();
    await edit.getByRole("button",{name:"编辑实体与分片"}).click();
    await edit.getByRole("textbox",{name:"表达基准"}).fill("简述");
    await edit.getByRole("button",{name:/移除分片.*group/}).click();
    await edit.getByRole("spinbutton",{name:/温暖/}).fill("0.4");
    await edit.getByRole("button",{name:"保存实体与分片"}).click();
    await expect(edit.getByText("简述",{exact:true})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(meters.last().locator(".meter-fill")).toHaveAttribute("x","50%");
    await expect(meters.last().locator(".meter-fill")).toHaveAttribute("width","20%");
    const data = await (await page.request.get("/api/v1/memory/overview",{headers:auth})).json();
    const profile = data.entities.find(e => e.entity_id === "review-contact");
    expect(profile.baseline_style).toBe("简述");
    expect(profile.scoped_facets.map(f => [f.confidentiality,f.trust,f.warmth])).toEqual([["Public",-0.6,0.4]]);
  });

  test("removing a recall-visible facet keeps the private facet unchanged and displays redacted backend details", async ({page, allowedNetworkErrors}) => {
    await openWorkspace(page,"记忆与实体");
    await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
    const overview = async () => (await (await page.request.get("/api/v1/memory/overview",{headers:auth})).json()).entities.find(e => e.entity_id === "demo-contact-a");
    const privateFacet = (await overview()).scoped_facets.find(f => f.confidentiality === "PrincipalPrivate");
    await page.getByRole("searchbox",{name:"检索内容"}).fill("运行笔记");
    await page.getByRole("button",{name:"召回",exact:true}).click();
    await expect(page.getByRole("region",{name:"召回结果列表"})).toBeVisible();
    await page.getByRole("button",{name:"示例联系人 A的画像详情"}).click();
    const dialog = page.getByRole("dialog",{name:"示例联系人 A"});
    await dialog.getByRole("button",{name:"编辑实体与分片"}).click();
    await expect(dialog.getByRole("textbox",{name:"分片描述"})).toHaveCount(1);
    await dialog.getByRole("button",{name:"移除分片 公开"}).click();
    const path = "/api/v1/memory/entities/demo-contact-a";
    allowedNetworkErrors.push([path,422]);
    await page.route("**"+path, route => route.fulfill({status:422,json:{errors:[{path:"scoped_facets",message:"分片被拒绝 pcs-demo"}]}}),{times:1});
    await dialog.getByRole("button",{name:"保存实体与分片"}).click();
    await expect(dialog.getByRole("alert")).toHaveText("scoped_facets · 分片被拒绝 [redacted]（422）");
    await dialog.getByRole("button",{name:"保存实体与分片"}).click();
    await expect(dialog.getByText("实体与分片已保存。",{exact:true})).toBeVisible();
    expect((await overview()).scoped_facets).toEqual([privateFacet]);
  });

  test("seed and provider dictionaries support adding, renaming and deleting entries, and model removal cleans all route references", async ({page}) => {
    await openWorkspace(page,"在线配置与模型路由");
    await tab(page,"先验记忆 (Seeds)");
    await page.getByRole("button",{name:"添加先验实体",exact:true}).click();
    const seed = page.locator(".record-entry").filter({has:page.getByRole("group",{name:"平台身份锚点"})}).last();
    await seed.getByRole("textbox",{name:"先验记忆标识"}).fill("new_seed");
    await seed.getByRole("textbox",{name:"实体名称"}).fill("新先验实体");
    const map = seed.getByRole("group",{name:"平台身份锚点"});
    async function add(group,key,value) {
      await group.getByRole("textbox",{name:"新键名"}).fill(key);
      await group.getByRole("textbox",{name:"新键值"}).fill(value);
      await group.getByRole("button",{name:"新增条目"}).click();
    }
    await add(map,"platform","test-account");
    await add(map,"obsolete","unused");
    await map.getByRole("textbox",{name:"键名 1"}).fill("cli");
    await map.getByRole("textbox",{name:"键名 1"}).press("Tab");
    await map.getByRole("textbox",{name:"键值 1"}).fill("changed");
    await map.getByRole("button",{name:"移除条目 obsolete"}).click();
    await tab(page,"Raw TOML");
    expect(parse(await raw(page).inputValue()).seed_entities.at(-1).hard_anchors).toEqual({cli:"changed"});
    await tab(page,"模型与认知路由");
    await page.getByRole("button",{name:"编辑 openai_main"}).click();
    const dialog = page.getByRole("dialog",{name:"编辑 openai_main"});
    await dialog.getByRole("button",{name:"高级设置"}).click();
    await add(dialog.getByRole("group",{name:"附加请求头引用",exact:true}).last(),"X-Workspace","PCS_WORKSPACE");
    await dialog.getByRole("button",{name:"应用到草稿"}).click();
    await page.getByRole("button",{name:"保存供应商",exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
    await tab(page,"Raw TOML");
    const before = parse(await raw(page).inputValue());
    expect(before.providers.find(p => p.id === "openai_main").extra_headers).toEqual({"X-Workspace":"PCS_WORKSPACE"});
    await tab(page,"可视化表单");
    await section(page, "模型目录");
    await page.getByRole("button",{name:"删除模型 gpt4o_mini",exact:true}).click();
    await page.getByRole("button",{name:"确认删除并保存",exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
    await tab(page,"Raw TOML");
    const after = parse(await raw(page).inputValue());
    expect(after.models).toEqual(before.models.filter(m => m.id !== "gpt4o_mini"));
    for (const [role, route] of Object.entries(before.routes))
      expect(after.routes[role]).toEqual({...route,models:route.models.filter(id => id !== "gpt4o_mini")});
  });

  test("anonymous chat has no editable anchor and explains Gear 0 silence without a reply", async ({page}) => {
    await page.goto("/arenas");
    await expect(page.getByRole("banner")).toContainText("事件流已连接");
    await expect(page.getByRole("textbox",{name:"发言者锚点"})).toHaveCount(0);
    await page.locator(".composer-identities .select__trigger").click();
    await page.getByRole("option",{name:/外部访客/}).click();
    await expect(page.getByRole("textbox",{name:"发言者锚点"})).toHaveCount(0);
    await page.getByRole("textbox",{name:"感知内容"}).fill("[静默测试]");
    const [accepted] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/control/percept")),page.getByRole("button",{name:"发送感知"}).click()]);
    expect(accepted.status()).toBe(202);
    expect(accepted.request().postDataJSON()).toEqual({arena_key:"public",content:"[静默测试]",as_integrity:"UntrustedExternal"});
    await expect(page.locator(".chat-state")).toHaveText("未触发回应（Gear 0 门控静默）");
    await expect(page.getByRole("log",{name:"实时分句"})).toHaveCount(0);
  });

  test("certainty samples and their unit meter use the lavender palette in each theme", async ({page}) => {
    await signIn(page);
    const tile = page.locator('.drive-tile[data-tone="lavender"]');
    for (const theme of ["light","dark"]) {
      if (theme === "dark") await page.getByRole("button",{name:"切换夜间模式"}).click();
      await expect(tile.locator(".sparkline")).toBeVisible({timeout:10000});
      const colors = await tile.evaluate(el => {
        const probe = document.createElement("span");
        probe.style.color = "var(--plot-lavender)";
        el.append(probe);
        const palette = getComputedStyle(probe).color;
        probe.remove();
        return [palette,getComputedStyle(el.querySelector(".meter-fill")).fill,getComputedStyle(el.querySelector(".sparkline")).stroke];
      });
      expect(colors.slice(1)).toEqual([colors[0],colors[0]]);
      await expect(tile.locator(".meter-fill")).toHaveAttribute("x","0");
      const fraction = await tile.locator(".meter-fill").evaluate(el =>
        el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width);
      expect(fraction).toBeGreaterThan(.5);
      expect(fraction).toBeLessThanOrEqual(1);
    }
  });

  async function manualAdd(page, provider, kind, remote) {
    await section(page, "模型目录");
    await page.getByRole("button", {name:"添加模型", exact:true}).click();
    const dialog = page.getByRole("dialog", {name:"添加模型"});
    await pick(page, "供应商", provider);
    await dialog.getByRole("textbox", {name:"远端模型名"}).fill(remote);
    await pick(page, "模型形态", kind);
    await dialog.getByRole("button", {name:"手动添加", exact:true}).click();
  }
  const published = async page => (await (await page.request.get("/api/v1/config/bundle", {headers:auth})).json()).parsed.models;

  test("manual models carry an explicit kind, per-protocol capabilities and the SQLite dimension lock", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    await section(page, "模型目录");
    await manualAdd(page, "anthropic_main", "对话", "claude-manual-test");
    await manualAdd(page, "openai_main", "嵌入", "text-embedding-manual");
    await page.getByRole("button", {name:"编辑模型 claude_manual_test", exact:true}).click();
    const chat = page.getByRole("dialog", {name:"编辑模型 claude_manual_test"});
    await expect(chat.getByRole("switch", {name:"提示缓存断点"})).toBeChecked();
    await chat.getByRole("button", {name:"关闭"}).first().click();
    await page.getByRole("button", {name:"编辑模型 text_embedding_manual", exact:true}).click();
    const embed = page.getByRole("dialog", {name:"编辑模型 text_embedding_manual"});
    const dimension = embed.getByLabel("向量维度 (dimension)");
    await expect(dimension).toHaveValue("1536");
    await expect(dimension).toHaveAttribute("readonly", "");
    expect(await dimension.evaluate(input => input.required || input.getAttribute("aria-required") === "true")).toBe(true);
    await expect(embed).toContainText("sqlite_path");
    await expect(embed.getByLabel("最大输出 Token")).toHaveCount(0);
    await embed.getByRole("button", {name:"关闭"}).first().click();
    await page.getByRole("button", {name:"保存模型目录", exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
    const models = (await published(page)).models;
    expect(models.find(m => m.id === "claude_manual_test")).toMatchObject({provider:"anthropic_main", kind:"chat", capabilities:["prompt_cache_breakpoint"]});
    expect(models.find(m => m.id === "text_embedding_manual")).toMatchObject({provider:"openai_main", kind:"embedding", dimension:1536});
  });

  test("an unlocked embedding space accepts an explicit positive dimension in the model draft", async ({page}) => {
    // The seeded gateway has an existing SQLite index. Exercise the pre-initialization projection as well.
    await page.route("**/api/v1/state", async route => {
      const response = await route.fetch();
      const state = await response.json();
      if (state.model_routing) state.model_routing.embedding_space.dimension_locked = false;
      await route.fulfill({response, json:state});
    });
    await page.route("**/api/v1/config/bundle", async route => {
      const response = await route.fetch();
      const bundle = await response.json();
      bundle.locked_fields = bundle.locked_fields.filter(path => path !== "memory_embedder.dimension");
      await route.fulfill({response, json:bundle});
    });
    await openWorkspace(page,"在线配置与模型路由");
    await manualAdd(page, "openai_main", "嵌入", "text-embedding-free");
    await page.getByRole("button", {name:"编辑模型 text_embedding_free", exact:true}).click();
    const dialog = page.getByRole("dialog", {name:"编辑模型 text_embedding_free"});
    const dimension = dialog.getByLabel("向量维度 (dimension)");
    await expect(dimension).toBeEditable();
    await dimension.fill("");
    await expect(dimension).toHaveAttribute("aria-invalid","true");
    await dimension.fill("768");
    await expect(dimension).not.toHaveAttribute("aria-invalid","true");
    await dialog.getByRole("button", {name:"应用到草稿"}).click();
    await page.getByRole("button", {name:"保存模型目录", exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
    expect((await published(page)).models.find(model => model.id === "text_embedding_free").dimension).toBe(768);
    // Let pending state polls finish reading their responses before context teardown.
    await page.unrouteAll({behavior:"wait"});
  });
  test("route candidates enforce role and dimension, and quick fill preserves a custom fallback chain", async ({page}) => {
    await openWorkspace(page,"在线配置与模型路由");
    await tab(page,"Raw TOML");
    const draft = parse(await raw(page).inputValue());
    const custom = {...draft.routes.language_speaker, models:["claude_sonnet","gpt4o"]};
    for (const route of Object.values(draft.routes)) route.models = [];
    draft.routes.language_speaker = custom;
    draft.models.push({...draft.models.find(m => m.id === "openai_embed_small"), id:"embed_512",dimension:512});
    await raw(page).fill(stringify(draft));
    await tab(page,"可视化表单");
    await section(page, "任务路由");
    const roles = page.getByRole("listbox",{name:"选择认知模块"});
    async function options(name) {
      await roles.getByRole("option",{name,exact:true}).click();
      const panel = page.getByRole("region",{name:name+"候选链"});
      await panel.locator(".select").filter({hasText:"添加候选"}).getByRole("button").click();
      const choices = page.getByRole("listbox",{name:/添加候选/});
      return {panel, choices};
    }
    const {panel:embed, choices:embedders} = await options("记忆嵌入");
    await expect(embedders.getByRole("option")).toHaveText(["openai_embed_small"]);
    await embedders.getByRole("option",{name:"openai_embed_small",exact:true}).click();
    await embed.getByRole("button",{name:"移除 openai_embed_small"}).click();
    await expect(embed.getByLabel("温度")).toHaveCount(0);
    await expect(embed.getByLabel("最大输出 Token")).toHaveCount(0);
    for (const name of ["执行规划","语言表达","技能规划","内省复核","记忆压缩"]) {
      const {panel,choices} = await options(name);
      await expect(choices.getByRole("option",{name:/jev_latest|embed/})).toHaveCount(0);
      await choices.getByRole("option",{name:"gpt4o_mini",exact:true}).click();
      await panel.getByRole("button",{name:"移除 gpt4o_mini",exact:true}).click();
    }
    for (const name of ["注意门控","记忆筛选"]) {
      const {panel, choices} = await options(name);
      await expect(choices.getByRole("option",{name:/embed/})).toHaveCount(0);
      await choices.getByRole("option",{name:"jev_latest",exact:true}).click();
      await expect(panel.getByLabel("温度")).toHaveCount(0);
      await expect(panel.getByLabel("最大输出 Token")).toHaveCount(0);
      await pick(page,"添加候选","gpt4o · LLM JSON 判别桥接");
      await expect(panel).toContainText("confidence_low");
      await expect(panel.getByText("LLM JSON 判别桥接",{exact:true})).toBeVisible();
      await expect(panel.getByLabel("温度")).toBeVisible();
    }
    await page.getByRole("button",{name:"快速填充基础路由"}).click();
    await pick(page,"通用生成模型","gpt4o · openai_main");
    await pick(page,"向量嵌入模型（可选）","openai_embed_small · openai_main");
    await page.getByRole("button",{name:"填充 5 个空路由"}).click();
    await tab(page,"Raw TOML");
    await page.getByRole("button",{name:"先保存再切换",exact:true}).click();
    const {routes} = parse(await raw(page).inputValue());
    expect(routes.language_speaker).toEqual(custom);
    for (const [role, value] of Object.entries(routes)) {
      if (role === "language_speaker") continue;
      const expected = role === "memory_embedder" ? ["openai_embed_small"] :
        ["attention_judge","memory_retention_judge"].includes(role) ? ["jev_latest","gpt4o"] : ["gpt4o"];
      expect(value.models, role).toEqual(expected);
    }
  });

  async function addPreset(page, title, fill) {
    await section(page, "供应商");
    await page.getByRole("button", {name:"添加供应商", exact:true}).click();
    await page.getByRole("dialog", {name:"选择供应商预设"}).getByRole("button", {name:"添加 " + title, exact:true}).click();
    const form = page.getByRole("dialog", {name:/^添加供应商/});
    await fill?.(form);
    await form.getByRole("button", {name:"保存供应商", exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  }

  test("a provider added from a preset needs only a key and is written sparsely", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    const key = "mock-preset-fixture-do-not-persist";
    await addPreset(page, "DeepSeek", async form => {
      await expect(form.getByLabel("端点")).toHaveValue(/deepseek/);
      await form.locator(".switch__control").click();
      await form.getByLabel("本地 API Key", {exact:true}).fill(key);
    });
    const text = await (await page.request.get("/api/v1/config/bundle", {headers:auth})).text();
    expect(text.includes(key)).toBe(false);
    const row = JSON.parse(text).parsed.models.providers.find(item => item.id === "deepseek");
    expect(row).toMatchObject({preset:"deepseek", api_key:"[redacted]"});
    expect(row).not.toHaveProperty("endpoint");
    expect(row).not.toHaveProperty("protocol");
  });

  test("saving the provider section does not submit the unsaved model catalog draft", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    await manualAdd(page, "openai_main", "对话", "draft-only-model");
    await expect(page.getByRole("tab", {name:/模型目录/}).getByLabel("有未保存草稿")).toBeVisible();
    await addPreset(page, "DeepSeek");
    const doc = await published(page);
    expect(doc.providers.some(item => item.id === "deepseek")).toBe(true);
    expect(doc.models.some(item => item.id === "draft_only_model")).toBe(false);
    await section(page, "模型目录");
    await expect(page.getByRole("button", {name:"编辑模型 draft_only_model", exact:true})).toBeVisible();
    await expect(page.getByRole("button", {name:"保存模型目录", exact:true})).toBeEnabled();
  });

  test("discovery lists kinds, greys out unsupported models and writes explicit kind, dimension and metadata", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    await section(page, "模型目录");
    await page.getByRole("button", {name:"添加模型", exact:true}).click();
    const dialog = page.getByRole("dialog", {name:"添加模型"});
    await pick(page, "供应商", "openai_main");
    await expect(dialog.getByRole("status").filter({hasText:"Mock"}).first()).toBeVisible();
    await expect(dialog.getByLabel("选择 whisper-1")).toBeDisabled();
    await expect(dialog.locator('[data-unsupported="true"]')).toContainText("PCS 暂不支持");
    await dialog.getByRole("tab", {name:"嵌入", exact:true}).click();
    await expect(dialog.locator(".discover-row")).toHaveCount(2);
    await expect(dialog.locator(".discover-row").filter({hasText:"text-embedding-3-large"})).toContainText("可降维");
    await dialog.getByRole("tab", {name:"全部", exact:true}).click();
    await dialog.getByLabel("选择 gpt-4.1").check({force:true});
    await dialog.getByLabel("选择 text-embedding-3-large").check({force:true});
    await dialog.getByRole("button", {name:"添加所选（2）"}).click();
    await page.getByRole("button", {name:"保存模型目录", exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
    const models = (await published(page)).models;
    expect(models.find(m => m.remote_name === "gpt-4.1")).toMatchObject({provider:"openai_main", kind:"chat"});
    expect(models.find(m => m.remote_name === "gpt-4.1").metadata).toBeTruthy();
    expect(models.find(m => m.remote_name === "text-embedding-3-large")).toMatchObject({kind:"embedding", dimension:1536, request_dimension:true});
  });

  test("an unreachable upstream still lists the built-in catalog with a visible warning", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    await addPreset(page, "OpenAI", async form => { await form.getByLabel("端点").fill("https://unreachable.invalid/v1"); });
    await section(page, "模型目录");
    await page.getByRole("button", {name:"添加模型", exact:true}).click();
    const dialog = page.getByRole("dialog", {name:"添加模型"});
    await pick(page, "供应商", "openai");
    await expect(dialog.getByRole("alert").first()).toBeVisible();
    await expect(dialog.locator("[data-mode='live']")).toBeVisible();
    await expect(dialog.locator(".discover-row").first()).toBeVisible();
  });

  test("route candidates are filtered by the kinds a role accepts", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    await section(page, "任务路由");
    const roles = page.getByRole("listbox", {name:"选择认知模块"});
    await roles.getByRole("option", {name:"记忆嵌入", exact:true}).click();
    await expect(page.getByTestId("role-accepts")).toContainText("嵌入");
    await roles.getByRole("option", {name:"语言表达", exact:true}).click();
    await expect(page.getByTestId("role-accepts")).toContainText("对话");
    const panel = page.getByRole("region", {name:"语言表达候选链"});
    await panel.locator(".select").filter({hasText:"添加候选"}).getByRole("button").click();
    await expect(page.getByRole("listbox", {name:/添加候选/}).getByRole("option", {name:/embed/})).toHaveCount(0);
  });

  test("removing a provider that owns models asks for confirmation and saves atomically", async ({page}) => {
    await openWorkspace(page, "在线配置与模型路由");
    await section(page, "供应商");
    await page.getByRole("button", {name:"移除 anthropic_main", exact:true}).click();
    const dialog = page.getByRole("dialog", {name:/^移除 anthropic_main/});
    await expect(dialog.getByRole("list", {name:"将被移除的模型"})).toContainText("claude_sonnet");
    await dialog.getByRole("button", {name:"取消"}).click();
    expect((await published(page)).providers.some(item => item.id === "anthropic_main")).toBe(true);
    await page.getByRole("button", {name:"移除 anthropic_main", exact:true}).click();
    await page.getByRole("button", {name:"确认级联删除并保存", exact:true}).click();
    await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
    const doc = await published(page);
    expect(doc.providers.some(item => item.id === "anthropic_main")).toBe(false);
    expect(doc.models.some(item => item.provider === "anthropic_main")).toBe(false);
    for (const route of Object.values(doc.routes)) expect(route.models).not.toContain("claude_sonnet");
  });
  test("persona budget and behavior predictions respond to text, presets and manual edits", async ({page}) => {
    await openWorkspace(page,"在线配置与模型路由");
    await tab(page,"人格与稳态先验");
    const privateOnly = page.getByRole("switch", {name:"仅在私聊中静默自省"});
    await expect(privateOnly).toBeChecked();
    await page.getByText("仅在私聊中静默自省", {exact:true}).click();
    await expect(privateOnly).not.toBeChecked();
    const meter = page.getByRole("meter",{name:"静态人设前缀预算"});
    const initial = await meter.getAttribute("aria-valuetext");
    await page.getByLabel("身份概述",{exact:true}).fill("预".repeat(400));
    await expect(page.getByText(/超出预算，建议/)).toBeVisible();
    await expect(meter).not.toHaveAttribute("aria-valuetext",initial);
    await page.getByLabel("身份概述",{exact:true}).fill("精简说明");
    await expect(page.getByText(/预算充足/)).toBeVisible();
    const prediction = page.getByRole("region",{name:"稳态行为实时预测"});
    const outputs = prediction.locator("dd");
    for (const [preset,interval] of [["专注克制","5m 0s"],["均衡常驻","3m 0s"],["敏锐高频","1m 30s"]]) {
      await page.getByRole("button",{name:preset}).click();
      await expect(outputs.nth(3)).toHaveText(interval);
    }
    await expect(outputs).toHaveText(["0.423","0.647","9 条","1m 30s"]);
    await expect(privateOnly).not.toBeChecked();
    await expect(prediction.locator("small")).toHaveText(["合并窗 487 ms","合并窗 502 ms"]);
    const energy = page.getByRole("textbox",{name:"精力设定点"});
    await energy.fill("0.68");
    await energy.press("Tab");
    await expect(outputs.first()).toHaveText("0.493");
  });

  test("seed links support selected entities and custom IDs, with serialized confidentiality", async ({page}) => {
    await openWorkspace(page,"在线配置与模型路由");
    await tab(page,"先验记忆 (Seeds)");
    await page.getByRole("button",{name:/^先验情景记忆.*项/}).click();
    const links = page.getByRole("group",{name:"关联先验实体"});
    const chip = links.getByRole("button",{name:"demo_entity",exact:true});
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed","false");
    await chip.click();
    await links.getByRole("textbox",{name:"补充实体 ID"}).fill("manual-id");
    await links.getByRole("button",{name:"添加关联"}).click();
    await expect(links.getByRole("button",{name:"manual-id"})).toHaveAttribute("aria-pressed","true");
    await pick(page,"保密级","管理员私域");
    await expect(page.getByLabel("场域标识")).toHaveCount(0);
    await pick(page,"保密级","指定场域");
    await page.getByLabel("场域标识").fill("group");
    await tab(page,"Raw TOML");
    expect(parse(await raw(page).inputValue()).seed_episodes[0]).toMatchObject({
      linked_seed_entities:["demo_entity","manual-id"], confidentiality:{ArenaScoped:"group"}
    });
  });

  test("PPR graph and chips filter the same hits, and expired episodes stay excluded after reload", async ({page}) => {
    await openWorkspace(page,"记忆与实体");
    await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
    const results = page.getByRole("region",{name:"召回结果列表"});
    const graph = page.getByRole("group",{name:"实体与召回情景关联图"});
    async function recall() {
      await page.getByRole("searchbox",{name:"检索内容"}).fill("离线");
      const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/memory/recall")),
        page.getByRole("button",{name:"召回",exact:true}).click()]);
      expect(response.ok()).toBe(true);
      return response.json();
    }
    const {hits, activated_entities:people} = await recall();
    expect(hits).toHaveLength(2);
    expect(people).toHaveLength(2);
    for (const hit of hits) {
      expect(hit.ppr_score).toBeGreaterThan(0);
      await expect(results.getByRole("article").filter({hasText:hit.content})).toContainText("PPR " + hit.ppr_score.toFixed(2));
    }
    for (const person of people) {
      const chip = results.getByRole("button",{name:person.canonical_name + " · " + person.ppr_score.toFixed(2),exact:true});
      const node = graph.getByRole("button",{name:"筛选实体 " + person.canonical_name,exact:true});
      await node.click();
      await expect(chip).toHaveAttribute("aria-pressed","true");
      const linked = hits.filter(hit => hit.entity_ids.includes(person.entity_id));
      await expect(results.getByRole("article")).toHaveCount(linked.length);
      await expect(results.getByRole("article")).toContainText([linked[0].content]);
      await results.getByRole("button",{name:"清除筛选"}).click();
      await chip.click();
      await expect(node).toHaveAttribute("aria-pressed","true");
      await results.getByRole("button",{name:"清除筛选"}).click();
    }
    const target = hits.find(hit => hit.entity_ids.includes("demo-contact-b"));
    const episode = results.getByRole("article").filter({hasText:target.content});
    await episode.getByRole("button",{name:"标记过期"}).click();
    const [write] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/episodes/"+target.episode_id+"/invalidate")),
      page.getByRole("alertdialog").getByRole("button",{name:"确认标记过期"}).click()]);
    expect(write.request().method()).toBe("POST");
    expect(write.ok()).toBe(true);
    await expect(episode).toHaveCount(0);
    await page.reload();
    await page.getByRole("button",{name:"令牌设置",exact:true}).click();
    await page.getByRole("button",{name:"使用演示令牌"}).click();
    await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
    const fresh = await recall();
    expect(fresh.hits.map(hit => hit.episode_id)).toEqual(hits.filter(hit => hit !== target).map(hit => hit.episode_id));
    await page.getByText("包含已过期",{exact:true}).click();
    await expect(page.getByRole("switch",{name:"包含已过期"})).toBeChecked();
    await recall();
    await expect(episode.getByText("已过期",{exact:true})).toBeVisible();
    await expect(episode.getByRole("button",{name:"标记过期"})).toHaveCount(0);
  });

  test("entity drawer commits profile and facet edits and reads them back after reauthorization", async ({page}) => {
    await openWorkspace(page,"记忆与实体");
    await page.getByRole("tab", { name: "实体管理", exact: true }).click();
    const inspect = page.getByRole("button",{name:"示例联系人 A的画像详情"});
    const dialog = page.getByRole("dialog",{name:"示例联系人 A"});
    await inspect.click();
    await dialog.getByRole("button",{name:"编辑实体与分片"}).click();
    await dialog.getByRole("textbox",{name:"公开画像",exact:true}).fill("已核对公开画像");
    const facets = dialog.getByRole("textbox",{name:"分片描述",exact:true});
    await expect(facets).toHaveCount(2);
    const privateFacet = await facets.nth(1).inputValue();
    await facets.first().fill("已核对公开分片");
    const [saved] = await Promise.all([page.waitForResponse(r => r.request().method()==="PUT" && r.url().endsWith("/memory/entities/demo-contact-a")),
      dialog.getByRole("button",{name:"保存实体与分片"}).click()]);
    expect(saved.ok()).toBe(true);
    await expect(dialog.getByText("已核对公开分片",{exact:true})).toBeVisible();
    await page.reload();
    await page.getByRole("button",{name:"令牌设置",exact:true}).click();
    await page.getByRole("button",{name:"使用演示令牌"}).click();
    await page.getByRole("tab", { name: "实体管理", exact: true }).click();
    await inspect.click();
    await expect(dialog).toContainText("已核对公开画像");
    await expect(dialog).toContainText("已核对公开分片");
    await expect(dialog).toContainText(privateFacet);
  });

  for (const [identity,label,integrity,anchor] of [
    ["TrustedPeer","群内同伴","可信成员","peer:alice"],
    ["UntrustedExternal","外部访客","外部未验证","platform_b:visitor_1"],
  ]) {
    test(identity + " percept keeps its sender and replaces streaming segments with one archived reply", async ({page}) => {
      await openWorkspace(page,"对话与场域");
      await expect(page.getByRole("banner")).toContainText("事件流已连接");
      await page.locator(".composer-identities .select__trigger").click();
      await page.getByRole("option",{name:new RegExp(label)}).click();
      await page.getByRole("textbox",{name:"发言者锚点"}).fill(anchor);
      const content = "核对分句 " + identity;
      await page.getByRole("textbox",{name:"感知内容"}).fill(content);
      const turns = page.getByRole("list",{name:"最近对话"});
      // Record transient renders before sending, even when Playwright polls between two segments.
      await turns.evaluate(list => {
        window.renderedSpeech = [];
        new MutationObserver(() => {
          const log = list.querySelector('[data-streaming="true"] [role="log"]');
          if (log && window.renderedSpeech.at(-1) !== log.textContent) window.renderedSpeech.push(log.textContent);
        }).observe(list,{childList:true,subtree:true,characterData:true});
      });
      const [accepted] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/control/percept")),
        page.getByRole("button",{name:"发送感知"}).click()]);
      expect(accepted.status()).toBe(202);
      expect(accepted.request().postDataJSON()).toEqual({arena_key:"public",as_integrity:identity,sender_anchor:anchor,content});
      expect(await accepted.request().headerValue("authorization")).toBe(auth.Authorization);
      const {arena_seq} = await accepted.json();
      const incoming = turns.getByRole("listitem").filter({hasText:content});
      await expect(incoming).toContainText(anchor);
      await expect(incoming).toContainText(integrity);
      const reply = turns.locator('[data-role="assistant"]:not([data-streaming])').filter({hasText:"#"+arena_seq+" ·"});
      const full = "收到这条测试感知。我正在模拟逐句交付。本次回复已完成。";
      await expect(reply.locator(".turn-body")).toHaveText(full,{timeout:10000});
      await expect(turns.getByRole("log",{name:"实时分句"})).toHaveCount(0);
      expect(await page.evaluate(() => window.renderedSpeech)).toEqual([
        "收到这条测试感知。","收到这条测试感知。我正在模拟逐句交付。",full
      ]);
      await menu(page,"遥测与设置").click();
      await pick(page,"事件类型","分句交付");
      await expect(page.getByRole("gridcell",{name:"分句交付",exact:true})).toHaveCount(3);
    });
  }
});

test("overview reads the configured identity, displays model traces and authorizes the SSE request", async ({ page }) => {
  const errors = [];
  const streamRequests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().endsWith("/api/v1/events/stream")) {
      void request.allHeaders().then((headers) => streamRequests.push(headers.authorization ?? ""));
    }
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "PCS 实例", exact: true })).toBeVisible();
  await expect(page.getByText(/公开视图/)).toBeVisible();
  const expandDock = page.getByRole("button", { name: "展开导航" });
  await expect(expandDock).toHaveAttribute("aria-expanded", "false");
  await expandDock.click();
  await page.getByRole("button", { name: "收起导航" }).click();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("tooltip")).toHaveText("遥测与设置");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "展开导航" }).click();
  await signIn(page);
  await menu(page, "运行概览").click();
  await expect(page.getByRole("heading", { name: "Demo Agent", exact: true })).toBeVisible();
  await expect(page.getByText("用于验证 PCS 控制面和遥测接口的示例配置。")).toBeVisible();
  const sampledDrive = page.getByRole("button", { name: "精力采样详情" });
  await sampledDrive.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "精力采样详情" })).toContainText("外部感知精力阈值");
  await page.keyboard.press("Escape");
  await expect(sampledDrive).toBeFocused();
  for (const label of ["响应活跃", "切换门槛", "推理粒度"]) await expect(page.getByRole("group", { name: "神经调制" }).getByText(label)).toBeVisible();
  await expect(page.getByText("对新观察保持好奇")).toBeVisible();
  await expect(page.getByText("整理离线联调的运行笔记")).toBeVisible();
  await expect.poll(() => streamRequests.includes("Bearer pcs-demo")).toBe(true);
  const pulse = page.getByRole("button", { name: /wave-12/ });
  await pulse.click();
  await expect(page.getByText("claude_sonnet · 164 ms", { exact: true })).toBeVisible();
  await expect(page.getByText("Gear 1 · 反射直通", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("DMN · 静默自省", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("arena workbench submits to the selected arena and interrupts or cancels labeled tasks", async ({ page }) => {
  await signIn(page);
  await menu(page, "对话与场域").click();
  await expect(page.getByText("今天的运行怎么样？")).toBeVisible();
  await expect(page.getByText("管理员已验证", { exact: true }).first()).toBeVisible();
  await page.getByRole("textbox", { name: "感知内容", exact: true }).fill("浏览器测试感知");
  await page.getByRole("button", { name: "发送感知" }).click();
  await expect(page.getByText(/PCS 已接收感知，场域序号/)).toBeVisible();
  await expect(page.getByRole("list", { name: "最近对话" }).getByText("浏览器测试感知")).toBeVisible();
  await page.getByRole("button", { name: "场域详情" }).click();
  await expect(page.getByText("开始于 +31000 ms")).toBeVisible();
  await page.getByRole("article").filter({ hasText: "开始于 +31000 ms" }).getByRole("button", { name: "中断通道" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "确认执行" }).click();
  await expect(page.getByText("PCS 已接受通道中断请求。")).toBeVisible();
  await page.locator(".conversation-controls .select__trigger").click();
  await page.getByRole("option", { name: /^group/ }).click();
  await page.getByRole("button", { name: "场域详情" }).click();
  await expect(page.getByText("可信成员", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "取消任务" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "确认执行" }).click();
  await expect(page.getByText("PCS 已接受任务取消。")).toBeVisible();
  await page.getByRole("button", { name: "场域详情" }).click();
  await expect(page.getByText("当前没有运行中的任务。")).toBeVisible();
});

test("chat keeps arena drafts separate and Enter respects newlines and composition", async ({page}) => {
  await signIn(page);
  await menu(page, "对话与场域").click();
  const message = page.getByRole("textbox", { name: "感知内容" });
  const chooser = page.locator(".conversation-controls .select__trigger");
  const sent = [];
  page.on("request", request => { if (request.url().endsWith("/control/percept")) sent.push(request.postDataJSON()); });
  await message.fill("输入法");
  await message.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await message.press("Shift+Enter");
  await message.press("End");
  await message.press("A");
  const draft = await message.inputValue();
  expect(draft).toContain("\n");
  expect(sent).toHaveLength(0);
  await chooser.click(); await page.getByRole("option", {name:/^group/}).click();
  await expect(message).toHaveValue("");
  await chooser.click(); await page.getByRole("option", {name:/^public/}).click();
  await expect(message).toHaveValue(draft);
  await message.press("Enter");
  await expect(message).toHaveValue("");
  expect(sent).toEqual([{arena_key:"public",content:draft,as_integrity:"PrincipalVerified"}]);
  await page.setViewportSize({width:320,height:700});
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(message).toBeInViewport();
  await chooser.click();
  await expect(page.getByRole("option", {name:/^private/})).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("configuration dry-runs, commits, protects locked fields and preserves a conflicting draft", async ({ page, allowedNetworkErrors }) => {
  allowedNetworkErrors.push(["/api/v1/config/runtime", 409]);
  await signIn(page);
  await menu(page, "在线配置与模型路由").click();
  const jev = 'img[src*="/typesafeai-"]';
  await expect(page.locator(".provider-card").filter({hasText:"jev_main"}).locator(jev)).toBeVisible();
  await page.getByRole("tab", { name: "模型目录", exact: true }).click();
  await expect(page.getByRole("group",{name:"供应商 jev_main"}).locator(jev)).toBeVisible();
  await page.getByRole("tab", { name: "任务路由", exact: true }).click();
  await expect(page.locator(".candidate-list li").filter({hasText:"jev_latest"}).locator(jev)).toBeVisible();
  await page.getByRole("tab", { name: "计费设置", exact: true }).click();
  await expect(page.locator(".billing-rate").filter({hasText:"jev_latest"}).locator(jev)).toBeVisible();
  await page.getByRole("tab", { name: "供应商", exact: true }).click();
  await page.getByRole("button", { name: "添加供应商", exact: true }).click();
  const presets = page.getByRole("dialog", { name: "选择供应商预设" });
  await expect(presets.locator(".preset-card")).toHaveCount(20);
  const marks = presets.locator(".provider-mark img");
  await expect(marks).toHaveCount(18);
  await expect.poll(() => marks.evaluateAll((images) => images.every((image) =>
    new URL(image.currentSrc).origin === location.origin && image.complete && image.naturalWidth > 0))).toBe(true);
  await expect(presets.locator(".preset-card").filter({hasText:"SGLang"}).locator(".provider-mark")).toHaveText("SG");
  await expect(presets.locator(".preset-card").filter({hasText:"离线 Mock"}).locator(".provider-mark")).toHaveText("MK");
  const jevIcon = presets.locator(".preset-card").filter({hasText:"TypeSafe Jev"}).locator(jev);
  await expect(jevIcon).toHaveCSS("filter", "none");
  const openAI = presets.locator('img[src*="/openai-"]').first();
  await expect(openAI).toHaveCSS("filter", "none");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "切换夜间模式" }).click();
  await page.getByRole("button", { name: "浏览预设" }).click();
  await expect(openAI).toHaveCSS("filter", "invert(1)");
  await expect(jevIcon).toHaveCSS("filter", "invert(1)");
  await expect(presets.locator('img[src*="/claude-color-"]')).toHaveCSS("filter", "none");
  await presets.getByRole("tab", { name: "本地推理" }).click();
  await expect(presets.getByRole("button", { name: "添加 Ollama" })).toBeVisible();
  await expect(presets.getByRole("button", { name: "添加 DeepSeek" })).toHaveCount(0);
  await presets.getByRole("tab", { name: "全部", exact: true }).click();
  await presets.getByRole("searchbox", { name: "搜索预设" }).fill("DEEPSEEK_API_KEY");
  await expect(presets.locator(".preset-card")).toHaveCount(1);
  await presets.getByRole("button", { name: "添加 DeepSeek" }).click();
  const form = page.getByRole("dialog", { name: /^添加供应商/ });
  await expect(form.getByLabel("供应商标识")).toHaveValue("deepseek");
  await form.getByRole("button", { name: "保存供应商", exact: true }).click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  await expect(page.locator(".provider-card").filter({ hasText: "deepseek" })).toBeVisible();
  await page.getByRole("tab", { name: "任务路由", exact: true }).click();
  await page.getByRole("option", { name: "执行规划", exact: true }).click();
  await page.getByRole("button", { name: "上移 gpt4o", exact: true }).click();
  await expect(page.locator(".candidate-list:visible li").first().getByText("gpt4o", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存任务路由", exact: true }).click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  await expect(page.getByText("干跑校验通过", { exact: true })).toBeVisible();
  // Catalog and route reviews collapse after saving, unlike raw TOML's inline diff.
  await expect(page.getByRole("region", { name: "配置差异", exact: true })).toHaveCount(0);
  const expandDiff = page.getByRole("button", { name: "展开差异" });
  await expandDiff.focus();
  await page.keyboard.press("Enter");
  const diff = page.getByRole("region", { name: "完整配置差异" });
  await expect(diff).toContainText("gpt4o");
  await expect(diff).toContainText("行相同");
  await page.getByRole("tab", { name: "完整原文" }).click();
  await expect(diff).toContainText("--- 当前配置");
  await page.keyboard.press("Escape");
  await expect(expandDiff).toBeFocused();
  await page.getByRole("tab", { name: "运行与 QoS", exact: true }).click();
  await expect(page.getByLabel(/SQLite 路径/)).toHaveAttribute("readonly", "");
  await expect(page.getByRole("slider", { name: "置信度下限滑块" })).toBeVisible();
  await page.getByRole("tab", { name: "Raw TOML", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Raw TOML 配置" });
  const baseline = await editor.inputValue();
  await editor.fill(baseline.replace(/sqlite_path = [^\n]+/, 'sqlite_path = "blocked.sqlite3"'));
  await page.getByRole("button", { name: "干跑校验", exact: true }).click();
  await expect(page.getByText("干跑校验失败", { exact: true })).toBeVisible();
  await expect(page.getByText(/字段已锁定/)).toBeVisible();

  const pending = baseline.replace(/max_concurrent_requests = [^\n]+/, "max_concurrent_requests = 5");
  await editor.fill(pending);
  await page.getByRole("button", { name: "干跑校验", exact: true }).click();
  await expect(page.getByText("干跑校验通过", { exact: true })).toBeVisible();
  const external = await page.request.post("/api/v1/control/reload", { headers: auth, data: {} });
  expect(external.status()).toBe(200);
  await page.getByRole("button", { name: "保存并热重载", exact: true }).click();
  await expect(page.getByText(/配置版本冲突（409）/)).toBeVisible();
  await expect(editor).toHaveValue(pending);
  await page.getByRole("button", { name: "查看最新配置" }).click();
  await expect(page.getByLabel("最新配置文件")).toContainText("max_concurrent_requests");
  await page.getByRole("button", { name: "按最新版本校验此草稿" }).click();
  await expect(page.getByText("干跑校验通过", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存并热重载", exact: true }).click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  await expect(editor).toHaveValue(pending);
});

test("memory recall renders profiles and linked episodes and respects clearance and invalidation", async ({ page }) => {
  await signIn(page);
  await menu(page, "记忆与实体").click();
  await page.getByRole("tab", { name: "实体管理", exact: true }).click();
  await expect(page.getByText("示例联系人 A", { exact: true })).toBeVisible();
  const inspect = page.getByRole("button", { name: "示例联系人 A的画像详情" });
  await inspect.scrollIntoViewIfNeeded();
  const boxes = () => page.locator(".profile-card").evaluateAll(cards => cards.map(card => {
    const box = card.getBoundingClientRect();
    return [box.x + scrollX, box.y + scrollY, box.width, box.height];
  }));
  const before = await boxes();
  await inspect.click();
  const profile = page.getByRole("dialog", {name: "示例联系人 A"});
  await expect(profile.getByText("管理员私域", {exact:true})).toBeVisible();
  expect(await boxes()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "检索内容" });
  const run = () => page.getByRole("button", { name: "召回", exact: true }).click();
  await input.fill("运行笔记");
  const [recall] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/memory/recall")), run()]);
  const { hits } = await recall.json();
  expect(hits).toHaveLength(1);
  expect(hits[0].ppr_score).toBeGreaterThan(0);
  await expect(page.getByText("召回情景 · 1 条")).toBeVisible();
  await expect(page.getByRole("group", { name: "实体与召回情景关联图" })).toBeVisible();
  await expect(page.getByRole("article").getByText("PPR " + hits[0].ppr_score.toFixed(2), {exact:true})).toBeVisible();

  await input.fill("最后一次联调");
  await run();
  await expect(page.getByText("这个场域下没有匹配的情景记忆。")).toBeVisible();
  await pick(page, "召回场域", "group");
  await page.getByText("包含已过期", { exact: true }).click();
  await input.fill("旧测量结果");
  await run();
  await expect(page.getByText("已过期", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "实体与召回情景关联图" })).toBeVisible();
});

test("telemetry retries after HTTP 502 and hides authorized stream entries after sign-out", async ({ page, allowedNetworkErrors }) => {
  allowedNetworkErrors.push(["/api/v1/events/stream", 502]);
  let attempts = 0;
  await page.route("**/api/v1/events/stream", async (route) => {
    if (++attempts === 1) await route.fulfill({ status: 502, body: "PCS is starting" });
    else await route.continue();
  });
  await page.goto("/#telemetry");
  await expect(page.getByRole("banner").getByText("事件流已连接", { exact: true })).toBeVisible();
  await expect(page.getByRole("gridcell", { name: "队列积压", exact: true }).first()).toBeVisible();
  expect(attempts).toBeGreaterThanOrEqual(2);
  await signIn(page);
  await menu(page, "遥测与设置").click();
  await pick(page, "事件类型", "模型调用");
  await expect(page.getByRole("gridcell", { name: "模型调用", exact: true }).first()).toBeVisible();
  await page.getByRole("tab", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "清除令牌" }).click();
  await page.getByRole("tab", { name: "实时遥测", exact: true }).click();
  await pick(page, "事件类型", "模型调用");
  await expect(page.getByRole("gridcell", { name: "模型调用", exact: true })).toHaveCount(0);
});

test("mobile layout fits and theme choice persists without persisting credentials", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.getByRole("button", { name: "打开工作区导航" }).click();
  await menu(page, "运行概览").click();
  await expect(page.getByRole("heading", { name: "运行概览", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("button", { name: "打开工作区导航" }).click();
  await menu(page, "在线配置与模型路由").click();
  await expect(page.locator(".catalog-marks img:visible")).toHaveCount(5);
  await page.getByRole("button", { name: "浏览预设" }).click();
  const library = page.getByRole("dialog", { name: "选择供应商预设" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => library.locator(".preset-library").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await library.getByRole("searchbox").fill("TypeSafe");
  await expect(library.locator('.preset-card img[src*="/typesafeai-"]')).toBeVisible();
  await library.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(library).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "打开工作区导航" }).click();
  await menu(page, "运行概览").click();
  await page.getByRole("button", { name: "切换夜间模式", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("heading", { name: "PCS 实例", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "令牌设置", exact: true })).toBeVisible();
});


test("fresh instance can submit its first percept using the action space", async ({ page }) => {
  await page.route("**/api/v1/state", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.runtime) data.contexts = [];
    await route.fulfill({ response, json: data });
  });
  await signIn(page);
  await menu(page, "对话与场域").click();
  await expect(page.getByText("该场域尚未生成快照")).toBeVisible();
  await page.getByRole("textbox", { name: "感知内容", exact: true }).fill("冷启动感知");
  await page.getByRole("button", { name: "发送感知" }).click();
  await expect(page.getByText(/PCS 已接收感知，场域序号/)).toBeVisible();
  await page.unrouteAll({behavior:"wait"});
});

test("provider credential is only entered through the masked form and every save is dry-run first", async ({ page }) => {
  const external = [];
  const violations = [];
  page.on("request", (request) => { if (new URL(request.url()).hostname !== "127.0.0.1") external.push(request.url()); });
  await page.addInitScript(() => {
    window.addEventListener("securitypolicyviolation", (event) => {
      (window.pcsPolicyViolations ??= []).push({ directive: event.violatedDirective, blocked: event.blockedURI, source: event.sourceFile, line: event.lineNumber, sample: event.sample });
    });
  });
  await signIn(page);
  await menu(page, "在线配置与模型路由").click();
  const edit = page.getByRole("button", { name: "编辑 gemini_main" });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "编辑 gemini_main" });
  await page.emulateMedia({reducedMotion:"reduce"});
  await dialog.getByRole("button",{name:"高级设置"}).click();
  const publish = dialog.getByRole("button",{name:"应用到草稿"});
  const actionBox = await publish.boundingBox();
  await dialog.locator(".switch__control").click();
  expect(await publish.boundingBox()).toEqual(actionBox);
  const key = "mock-inline-fixture-do-not-persist";
  await dialog.getByLabel("本地 API Key", { exact: true }).fill(key);
  await dialog.getByRole("button", { name: "应用到草稿" }).click();
  const provider = page.locator(".provider-card").filter({ has: page.getByText("gemini_main", { exact: true }) });
  await expect(provider).toContainText("本地 API Key");
  const [probe] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/config/providers/test")),
    provider.getByRole("button", { name: "测试连接" }).click()]);
  const result = await probe.json();
  expect(result).toMatchObject({ok:true, mode:"mock", latency_ms:expect.any(Number)});
  await expect(provider.getByRole("status")).toContainText("Mock 检查");
  await expect(provider.getByRole("status").locator("[data-mode]")).toHaveAttribute("data-mode",result.mode);
  await expect(provider.getByRole("status")).toContainText(result.latency_ms + " ms");
  await expect(provider.getByRole("status")).not.toContainText(key);
  await page.getByRole("tab", { name: "Raw TOML" }).click();
  await page.getByRole("button", { name: "先保存再切换", exact: true }).click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Raw TOML 配置" });
  const masked = await editor.inputValue();
  expect(masked.includes(key)).toBe(false);
  expect(masked.includes("[redacted]")).toBe(true);
  await editor.fill(masked.replace("[redacted]", "another-sensitive-fixture"));
  await expect(editor).toHaveValue(masked);
  const save = page.getByRole("button", { name: "保存并热重载" });
  await expect(save).toBeDisabled();
  await editor.fill(masked.replace('remote_name = "gemini-flash"', 'remote_name = "gemini-flash-2"'));
  await page.getByRole("button", { name: "干跑校验" }).click();
  await expect(page.getByLabel("配置差异")).not.toContainText(key);
  await save.click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  const latest = await (await page.request.get("/api/v1/config/bundle", { headers: auth })).text();
  expect(latest.includes(key)).toBe(false);
  expect(JSON.parse(latest).parsed.models.providers.find((item) => item.id === "gemini_main").api_key).toBe("[redacted]");
  await page.getByRole("tab", { name: "可视化表单" }).click();
  await edit.click();
  await expect(dialog.getByLabel("替换本地 API Key")).toHaveAttribute("placeholder", "[redacted]");
  await dialog.getByText("直接填写本地 API Key", { exact: true }).click();
  await dialog.getByLabel("凭证环境变量", { exact: true }).fill("PCS_FIXTURE_ENV");
  await dialog.getByRole("button", { name: "应用到草稿" }).click();
  await page.getByRole("button", { name: "保存供应商", exact: true }).click();
  await expect(provider).toContainText("环境变量引用");
  await expect.poll(async () => {
    const result = await page.request.get("/api/v1/config/bundle", { headers: auth });
    return (await result.json()).credential_status.gemini_main.credential_configured;
  }).toBe(false);
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie }));
  expect(storage.includes(key)).toBe(false);
  expect(storage.includes("pcs-demo")).toBe(false);
  violations.push(...await page.evaluate(() => window.pcsPolicyViolations ?? []));
  expect(external).toEqual([]);
  expect(violations).toEqual([]);
});

test("usage shows measured totals, breakdowns, metabolism and a filtered event stream", async ({ page }) => {
  await signIn(page);
  await menu(page, "运行概览").click();
  await expect(page.getByRole("heading", { name: "模型用量" })).toBeVisible();
  await menu(page, "用量管理").click();
  await expect(page.getByRole("list", { name: "分模块 Token" })).toBeVisible();
  await expect(page.getByRole("img", { name: "内部授信与外部触发 Token 占比" })).toBeVisible();
  const charts = page.locator(".usage-pair");
  const chartHeight = await charts.evaluate(el => el.getBoundingClientRect().height);
  await page.getByRole("tab", { name: "按模型" }).click();
  await expect(page.getByRole("list", { name: "分模型 Token" })).toContainText("claude_sonnet");
  expect(await charts.evaluate(el => el.getBoundingClientRect().height)).toBe(chartHeight);
  const help = page.getByRole("button", {name: "实时模型调用说明"});
  await help.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", {name:"实时模型调用说明"})).toContainText("供应商未上报");
  await page.keyboard.press("Escape");
  await expect(help).toBeFocused();
  await pick(page, "结果", "失败");
  await expect(page.getByRole("row").filter({ hasText: "gpt4o_mini" })).toBeVisible();
  await expect(page.getByRole("gridcell", { name: "成功", exact: true })).toHaveCount(0);
});

test("seed records use the editor width and numeric values fit on a small phone", async ({page}) => {
  await signIn(page);
  await menu(page, "在线配置与模型路由").click();
  await page.getByRole("tab", {name:"先验记忆 (Seeds)", exact:true}).click();
  const id = page.getByLabel("先验记忆标识", {exact:true}).first();
  const name = page.getByLabel("实体名称", {exact:true}).first();
  const idBox = await id.boundingBox();
  const nameBox = await name.boundingBox();
  expect(nameBox.y).toBe(idBox.y);
  expect(nameBox.x).toBeGreaterThan(idBox.x + idBox.width);
  expect(idBox.width + nameBox.width).toBeGreaterThan((await page.locator(".studio-editor").boundingBox()).width * .8);
  const episodes = page.getByRole("button",{name:/先验情景记忆.*项/});
  await episodes.click();
  const record = page.locator(".record-entry").last();
  const fields = [record.getByLabel("先验记忆标识",{exact:true}),record.getByRole("button",{name:/保密级/}),record.getByLabel("显著度",{exact:true})];
  const compact = await Promise.all(fields.map(field => field.boundingBox()));
  expect(Math.max(...compact.map(b => b.y)) - Math.min(...compact.map(b => b.y))).toBeLessThanOrEqual(3);
  expect((await record.getByLabel("内容",{exact:true}).boundingBox()).width).toBeGreaterThan(compact[0].width * 2.5);
  await expect(record.getByRole("group",{name:"关联先验实体"}).getByRole("button",{name:"demo_entity"})).toHaveAttribute("aria-pressed","true");
  await page.setViewportSize({width:320,height:844});
  const narrow = await Promise.all(fields.map(field => field.boundingBox()));
  expect(narrow[1].y).toBeGreaterThan(narrow[0].y);
  expect(narrow[2].x).toBe(narrow[0].x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.setViewportSize({width:1440,height:980});
  await name.fill("编辑中的实体");
  await expect(page.getByText("草稿未保存", {exact:true})).toBeVisible();
  await page.setViewportSize({width:320, height:844});
  await page.getByRole("tab", {name:"人格与稳态先验", exact:true}).click();
  const rate = page.getByRole("spinbutton", {name:"精力半衰期（秒）"});
  await expect(rate).toHaveValue("46.209812037329684");
  expect((await rate.boundingBox()).width).toBeGreaterThan(48);
  await page.getByRole("tab", {name:"模型与认知路由", exact:true}).click();
  await page.getByRole("tab", {name:"任务路由", exact:true}).click();
  await expect(page.locator(".route-compact-picker")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("preset filtering preserves the frame, toolbar and footer at every result count", async ({page}) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  await signIn(page);
  await menu(page, "在线配置与模型路由").click();
  await page.getByRole("button", {name:"浏览预设"}).click();
  const dialog = page.getByRole("dialog", {name:"选择供应商预设"});
  const search = dialog.getByRole("searchbox");
  const footer = dialog.getByRole("button", {name:"自定义供应商"});
  const measure = () => Promise.all([dialog, search, footer].map(element => element.boundingBox()));
  for (const [width, height] of [[1476,1253],[320,600],[720,400]]) {
    await page.setViewportSize({width,height});
    await search.fill("");
    await expect(dialog.locator(".preset-card")).toHaveCount(20);
    const frame = await measure();
    if (width >= 720) {
      const overflow = await dialog.getByRole("tablist").evaluate(el => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }
    await dialog.getByRole("tab", {name:"本地推理"}).click();
    expect(await measure()).toEqual(frame);
    await dialog.getByRole("tab", {name:"全部"}).click();
    for (const [query,total] of [["TypeSafe",1],["no-match-fixture",0]]) {
      await search.fill(query);
      await expect(dialog.locator(".preset-card")).toHaveCount(total);
      expect(await measure()).toEqual(frame);
      await expect(footer).toBeInViewport();
    }
  }
  await dialog.getByRole("button", {name:"关闭",exact:true}).click();
  await expect(dialog).toBeHidden();
});

test("switch graphics, labels and Space share the same control and respect disablement", async ({page}) => {
  await page.goto("/memory");
  // The principal recall form also offers the MC-1 agent view switch.
  const field = page.locator(".field-switch").filter({hasText:"包含已过期"});
  const input = field.getByRole("switch",{name:"包含已过期"});
  await expect(input).toBeDisabled();
  await field.locator(".switch__control").click({force:true});
  await expect(input).not.toBeChecked();
  await signIn(page);
  await menu(page,"记忆与实体").click();
  await page.getByRole("tab", { name: "召回与审计", exact: true }).click();
  for (const theme of ["浅色","深色"]) {
    if (theme === "深色") await page.getByRole("button",{name:"切换夜间模式"}).click();
    const track = field.locator(".switch__control");
    await track.click({position:{x:32,y:8}});
    await expect(input).toBeChecked();
    await field.locator(".switch__thumb").click();
    await expect(input).not.toBeChecked();
    await field.getByText("包含已过期",{exact:true}).click();
    await expect(input).toBeChecked();
    await input.focus();
    await input.press("Space");
    await expect(input).not.toBeChecked();
  }
  await menu(page,"在线配置与模型路由").click();
  await page.getByRole("tab",{name:"任务路由",exact:true}).click();
  const route = page.locator(".route-parameters .field-switch");
  const fallback = route.getByRole("switch",{name:"允许离线回退"});
  const checked = await fallback.isChecked();
  await route.locator(".switch__control").click();
  await expect(fallback).toBeChecked({checked:!checked});
  await page.getByRole("tab",{name:"运行与 QoS"}).click();
  await page.getByRole("button",{name:"高级配置"}).click();
  await page.getByRole("button",{name:"控制面",exact:true}).click();
  const enable = page.getByRole("switch",{name:"启用",exact:true});
  await expect(enable).toBeVisible();
  const wasEnabled = await enable.isChecked();
  await enable.press("Space");
  await expect(enable).toBeChecked({checked:!wasEnabled});
});

test("composer follows draft lines and stays anchored when channel activity changes", async ({page}) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  // Supply a deterministic active channel independently of other tests' control requests.
  await page.route("**/api/v1/state", async route => {
    const response = await route.fetch();
    const state = await response.json();
    if (state.running_tasks) state.running_tasks = [{
      task_id:"019b6000-1000-7000-8000-000000000001", arena_key:"public", action_id:"speak", track_id:"speech",
      label:{integrity:"PrincipalVerified",confidentiality:"Public"}, started_mono_ms:31000
    }];
    await route.fulfill({response,json:state});
  });
  await signIn(page);
  await menu(page,"对话与场域").click();
  const editor = page.getByRole("textbox",{name:"感知内容"});
  const send = page.getByRole("button",{name:"发送感知"});
  const state = page.locator(".chat-state");
  for (const width of [1476,320]) {
    await page.setViewportSize({width,height:740});
    const choose = async arena => {
      await page.locator(".conversation-controls .select__trigger").click();
      await page.getByRole("option",{name:new RegExp("^"+arena)}).click();
    };
    await choose("public");
    await expect(state).toContainText("语言输出通道运行中");
    const initial = await send.boundingBox();
    await choose("private");
    await expect(state).not.toContainText("语言输出通道运行中");
    expect(await send.boundingBox()).toEqual(initial);
    await expect(editor).toHaveCSS("resize","none");
    await expect(editor).toHaveCSS("scrollbar-width","none");
    const single = await editor.boundingBox();
    await editor.fill(Array(30).fill("一行").join("\n"));
    const multi = await editor.boundingBox();
    expect(multi.height).toBeGreaterThan(single.height);
    expect(multi.height).toBeLessThanOrEqual(164);
    expect(await editor.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
    await editor.press("Control+Home");
    expect(await editor.evaluate(el => el.selectionStart)).toBe(0);
    const firstLine = await editor.evaluate(el => ({
      top:el.scrollTop, lineHeight:parseFloat(getComputedStyle(el).lineHeight)
    }));
    expect(firstLine.top).toBeLessThan(firstLine.lineHeight);
    await editor.hover();
    await page.mouse.wheel(0,200);
    await expect.poll(() => editor.evaluate(el=>el.scrollTop)).toBeGreaterThan(firstLine.top);
    await editor.fill("");
  }
});

test("theme preserves legible neutral badges, data tracks and chat text on each surface", async ({page}) => {
  await signIn(page);
  for (const theme of ["light","dark"]) {
    if (theme === "dark") await page.getByRole("button",{name:"切换夜间模式"}).click();
    await menu(page,"运行概览").click();
    const gear = page.locator('.gear-chip[data-gear="Gear0"]').first();
    await expect(gear).toBeVisible();
    const contrast = await gear.evaluate(chip => {
      const ctx = document.createElement("canvas").getContext("2d");
      function luminance(color) {
        ctx.fillStyle = color;
        ctx.fillRect(0,0,1,1);
        const [r,g,b] = [...ctx.getImageData(0,0,1,1).data].slice(0,3)
          .map(v => v/255).map(v => v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      }
      function ratio(a,b) {
        const [lo,hi] = [luminance(a),luminance(b)].sort((x,y)=>x-y);
        return (hi+.05)/(lo+.05);
      }
      const shared = document.querySelector(".slot-shared");
      const reserved = document.querySelector(".slot-reserved");
      const card = getComputedStyle(shared.closest(".card")).backgroundColor;
      return {
        badge:ratio(getComputedStyle(chip).color,getComputedStyle(chip).backgroundColor),
        shared:ratio(getComputedStyle(shared).backgroundColor, card),
        reserved:ratio(getComputedStyle(reserved).backgroundColor, card),
        slotFills:ratio(getComputedStyle(shared).backgroundColor,getComputedStyle(reserved).backgroundColor)
      };
    });
    expect(contrast.badge).toBeGreaterThanOrEqual(4.5);
    expect(contrast.shared).toBeGreaterThanOrEqual(3);
    expect(contrast.reserved).toBeGreaterThanOrEqual(3);
    expect(contrast.slotFills).toBeGreaterThanOrEqual(3);
    await menu(page,"对话与场域").click();
    const chat = page.locator(".conversation");
    for (const role of ["user","assistant"]) {
      const body = chat.locator('.turn[data-role="'+role+'"] .turn-body').first();
      await expect(body).toBeVisible();
      const result = await body.evaluate(el => {
        const ctx = document.createElement("canvas").getContext("2d");
        function paint(color) {
          ctx.fillStyle = color;
          ctx.fillRect(0,0,1,1);
          const [r,g,b] = [...ctx.getImageData(0,0,1,1).data].slice(0,3)
            .map(v => v/255).map(v => v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
          return .2126*r+.7152*g+.0722*b;
        }
        const layers = [];
        for (let node = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
        const bg = layers.map(paint).at(-1), fg = paint(getComputedStyle(el).color);
        return { transparent: layers.at(-1) === "rgba(0, 0, 0, 0)", contrast: (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05) };
      });
      expect(result.transparent).toBe(role === "assistant");
      expect(result.contrast).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test.describe("isolated runtime configuration", () => {
  test.use({ baseURL: isolatedMockURL });
  test("QoS cells and bullet chart caps keep their geometry from phone to wide desktop", async ({page}) => {
    await signIn(page);
    const slots = page.getByRole("meter", { name: "QoS 前台预留槽位" });
    async function checkCells() {
      await expect(slots.locator(".slot-reserved")).toHaveCount(2);
      await expect(slots.locator(".slot-shared")).toHaveCount(2);
      const cells = await slots.locator(".slot-cells > span").evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
        return { width:rect.width, height:rect.height, radius:style.borderTopLeftRadius, shadow:style.boxShadow };
      }));
      expect(cells.every(cell => cell.width > 0 && Math.abs(cell.width - cells[0].width) < 1)).toBe(true);
      expect(cells.map(({height,radius,shadow}) => [height,radius,shadow])).toEqual(Array(4).fill([8,"3px","none"]));
    }
    for (const width of [390,1535]) {
      await page.setViewportSize({width,height:900});
      await checkCells();
      const caps = await page.locator(".drive-stat .meter-track").evaluateAll(nodes => nodes.map(node => {
        const transform = node.getScreenCTM();
        return [transform.a,transform.d,getComputedStyle(node).stroke];
      }));
      expect(caps).toHaveLength(4);
      for (const [x,y,stroke] of caps) {
        expect(x).toBeCloseTo(y);
        expect(stroke).toBe("none");
      }
    }
    await menu(page,"在线配置与模型路由").click();
    await page.getByRole("tab",{name:"运行与 QoS"}).click();
    for (const width of [1535,390]) {
      await page.setViewportSize({width,height:900});
      await checkCells();
    }
    const total = page.getByRole("textbox",{name:"物理并发槽位"});
    await total.fill("25");
    await total.press("Tab");
    await expect(slots).toHaveAttribute("aria-valuetext", "共 25 个槽位，前台预留 2，共享 23");
    await expect(slots.locator(".meter__fill")).toBeVisible();
    await expect.poll(() => slots.locator(".meter__fill").evaluate(el =>
      el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width)).toBeCloseTo(2/25, 2);
  });
});

test("configuration review fits a long TOML diff at desktop and phone widths", async ({page}) => {
  await signIn(page);
  await menu(page,"在线配置与模型路由").click();
  await page.getByRole("tab",{name:"运行与 QoS"}).click();
  await page.getByRole("tab",{name:"Raw TOML"}).click();
  const editor = page.getByRole("textbox",{name:"Raw TOML 配置"});
  await editor.fill((await editor.inputValue()).replace(/max_concurrent_requests = \d+/, "max_concurrent_requests = 15"));
  await page.getByRole("button",{name:"干跑校验",exact:true}).click();
  const review = page.locator(".studio-review");
  const diff = review.getByRole("region",{name:"配置差异"});
  await expect(diff).toContainText("max_concurrent_requests = 15");
  for (const width of [1476,1024,320]) {
    await page.setViewportSize({width,height:900});
    const box = await review.boundingBox();
    const form = await page.locator(".studio-editor").boundingBox();
    if (width===1476) {
      expect(box.width).toBeGreaterThan(350);
      expect(box.x).toBeGreaterThanOrEqual(form.x+form.width);
    } else {
      expect(box.y).toBeGreaterThanOrEqual(form.y+form.height);
    }
    expect(await diff.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
});
