import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({baseURL:isolatedMockURL});
const button = (page, name) => page.getByRole("button",{name,exact:true});
const tab = (page,name) => page.getByRole("tab",{name,exact:true});
const headers = {Authorization:"Bearer pcs-demo"};
async function open(page,path="/plugins") {
  await page.goto(path);
  await button(page,"令牌设置").click();
  await button(page,"使用演示令牌").click();
  await expect(button(page,"已授权")).toBeVisible();
}
async function choose(page,label,option) {
  const field = page.getByRole("combobox",{name:label,exact:true});
  await field.locator("xpath=../..").locator(".combo-box__trigger").click();
  await page.getByRole("option",{name:new RegExp(option)}).click();
}
const selectDigest = page => page.getByRole("option",{name:/digest/}).click();
const cloud = page => choose(page,"语音服务","GPT Live 云端");

test("cloud voice choices survive a reload and custom IDs stay with their provider",async ({page}) => {
  const gpt = page.getByRole("combobox",{name:"GPT 音色",exact:true});
  const moss = page.getByRole("button",{name:/MOSS 音色/});
  const gptId = page.getByLabel("GPT 自定义音色 ID（可选）",{exact:true});
  const mossId = page.getByLabel("MOSS 音色 ID（可选）",{exact:true});
  async function saveVoice(provider) {
    await tab(page,"云端输入").click();
    await button(page,"新建密钥").click();
    await page.getByLabel("插件专用密钥",{exact:true}).fill("mock-only-" + provider);
    await button(page,"保存密钥").click();
    await expect(button(page,"更换密钥")).toBeVisible();
    await tab(page,"语音会话").click();
    await button(page,"预览修改").click();
    const saved = page.waitForResponse(r => r.url().endsWith("/studio/settings") && r.request().method()==="PUT");
    await button(page,"确认保存").click();
    await expect(page.getByText("已与实例配置同步")).toBeVisible();
    const {settings} = (await saved).request().postDataJSON();
    expect(settings).toMatchObject({provider,realtime:true,credential_file:expect.stringMatching(/^pcs-ref:/)});
    await open(page);
    return settings;
  }
  await open(page);
  const services = page.getByRole("combobox",{name:"语音服务",exact:true});
  await services.locator("xpath=../..").locator(".combo-box__trigger").click();
  for (const name of ["GPT 离线回放","GPT Live 云端"]) {
    await expect(page.getByRole("option",{name,exact:true}).locator('.provider-mark img[src*="/openai-"]')).toBeVisible();
  }
  for (const name of ["MOSS 离线回放","MOSS Live 云端"]) {
    await expect(page.getByRole("option",{name,exact:true}).locator(".provider-mark")).toHaveText("M");
  }
  await page.keyboard.press("Escape");
  await cloud(page);
  await expect(moss).toHaveCount(0);
  await expect(mossId).toHaveCount(0);
  await page.getByText("实时媒体端口",{exact:true}).click();
  await expect(gpt).toHaveValue("marin");
  await gpt.fill("yom");
  await page.getByRole("option",{name:"yomna",exact:true}).click();
  await gptId.fill("voice_synthetic");
  const first = await saveVoice("gpt-live");
  expect(first).toMatchObject({voice:"yomna",gpt_voice_id:"voice_synthetic"});
  expect(first).not.toHaveProperty("moss_voice");
  await expect(gpt).toHaveValue("yomna");
  await expect(gptId).toHaveValue("voice_synthetic");
  await choose(page,"语音服务","MOSS Live 云端");
  await expect(gpt).toHaveCount(0);
  await expect(gptId).toHaveCount(0);
  await expect(moss).toContainText("服务默认");
  await moss.click();
  await expect(page.getByRole("option",{name:"暖暖",exact:true})).toBeVisible();
  await page.getByRole("option",{name:"沐沐",exact:true}).click();
  await mossId.fill("synthetic");
  await mossId.clear();
  const second = await saveVoice("moss-live");
  expect(second.credential_file).not.toEqual(first.credential_file);
  expect(second).not.toHaveProperty("voice");
  expect(second).not.toHaveProperty("gpt_voice_id");
  expect(second.moss_voice).toBe("沐沐");
  expect(second.moss_voice_id ?? "").toBe("");
  await expect(moss).toContainText("沐沐");
  await expect(mossId).toHaveValue("");
});

test("voice settings require review, keep only host references and preserve drafts across pages",async ({page}) => {
  const writes = [];
  page.on("request",r => {
    if (r.method() === "PUT" && r.url().endsWith("/settings")) writes.push(r.postDataJSON());
  });
  await open(page);
  await cloud(page);
  await tab(page,"云端输入").click();
  await button(page,"新建密钥").click();
  await page.getByLabel("插件专用密钥",{exact:true}).fill("test-only-private-credential");
  await button(page,"保存密钥").click();
  await expect(button(page,"更换密钥")).toBeVisible();
  const input = page.locator('input[type=file]');
  await input.setInputFiles({name:"header.pcm",mimeType:"audio/pcm",buffer:Buffer.from("RIFF")});
  await expect(page.getByText(/无法上传/)).toBeVisible();
  await input.setInputFiles({name:"valid.pcm",mimeType:"audio/pcm",buffer:Buffer.alloc(32,1)});
  await expect(button(page,"替换音频")).toBeVisible();
  await button(page,"预览修改").click();
  const dialog = page.getByRole("dialog").and(page.locator(".modal__dialog"));
  await expect(dialog).toContainText("已绑定新的引用");
  await expect(dialog).not.toContainText("test-only-private-credential");
  await button(page,"继续编辑").click();
  expect(writes).toHaveLength(0);
  await tab(page,"动作目录").click();
  await page.getByRole("tab",{name:/插件实例/}).click();
  await button(page,"预览修改").click();
  await button(page,"确认保存").click();
  await expect(page.getByText("已与实例配置同步")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].settings.credential_file).toMatch(/^pcs-ref:/);
  expect(writes[0].settings.input_pcm).toMatch(/^pcs-ref:/);
  expect(JSON.stringify(writes[0])).not.toContain("test-only-private-credential");
  await tab(page,"语音会话").click();
  await page.getByText("实时媒体端口",{exact:true}).click();
  await expect(page.getByText("尾静音（毫秒）")).toHaveCount(0);
  await button(page,"预览修改").click();
  await expect(page.getByText("实时会话前请先解绑回放音频。")).toBeVisible();
  await tab(page,"云端输入").click();
  await button(page,"解绑单声道 16 kHz PCM16LE").click();
  await button(page,"预览修改").click();
  await button(page,"确认保存").click();
  await expect(page.getByText("已与实例配置同步")).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1].settings.realtime).toBe(true);
  expect(writes[1].settings.input_pcm).toBeUndefined();
  await tab(page,"语音会话").click();
  await choose(page,"语音服务","MOSS Live 云端");
  await tab(page,"云端输入").click();
  await expect(button(page,"新建密钥")).toBeVisible();
  await expect(page.getByText("请填写必填项")).toBeVisible();
});

test("private catalogs may identify a brand but cannot supply a remote logo",async ({page}) => {
  await page.route("**/plugins/instances/digest/settings",async route => {
    const response = await route.fetch();
    const json = await response.json();
    const catalog = json.catalog.private;
    catalog.providers[0].preset = "typesafe_jev";
    catalog.models[0].preset = "deepseek";
    catalog.providers.push({id:"custom",label:"Custom",logo:"https://invalid.example/fake.svg"});
    catalog.models.push({id:"looks-like-gpt",provider:"custom",label:"GPT Live"});
    json.settings.fallback.push("looks-like-gpt");
    await route.fulfill({response,json});
  });
  await open(page);
  await selectDigest(page);
  const row = name => page.locator(".candidate-list li").filter({hasText:name}).locator(".provider-mark");
  await expect(row("local-fast").locator('img[src*="/deepseek-color-"]')).toBeVisible();
  await expect(row("local-long").locator('img[src*="/typesafeai-"]')).toBeVisible();
  await expect(row("looks-like-gpt")).toHaveText("C");
});

test("a plugin can order its private candidates, reference published models and review reverse effects",async ({page}) => {
  await open(page);
  await selectDigest(page);
  await button(page,"上移 local-long").click();
  await page.getByText("引用 PCS 已发布目录",{exact:true}).click();
  await choose(page,"供应商","openai_main");
  await choose(page,"首选模型","gpt4o_mini");
  await page.getByRole("button",{name:/添加候选 · 备用候选链/}).click();
  await page.getByRole("option",{name:"claude_sonnet",exact:true}).click();
  await button(page,"预览修改").click();
  const dialog = page.getByRole("dialog").and(page.locator(".modal__dialog"));
  await expect(dialog).toContainText("local-long、local-fast");
  await button(page,"确认保存").click();
  await expect(page.getByText("已与实例配置同步")).toBeVisible();
  await page.getByRole("navigation",{name:"工作区导航"}).getByRole("link",{name:"在线配置与模型路由"}).click();
  await tab(page,"模型目录").click();
  await button(page,"编辑模型 gpt4o_mini").click();
  await dialog.getByLabel("显示名称（可选）").fill("摘要备用模型");
  await button(dialog,"应用到草稿").click();
  await button(page,"保存模型目录").click();
  await expect(dialog).toContainText("digest / model");
  await button(dialog,"继续编辑").click();
  await button(page,"保存模型目录").click();
  const saved = page.waitForResponse(r => r.url().endsWith("/config/models") && r.request().method() === "PUT");
  await button(dialog,"确认更新关联项").click();
  expect((await saved).request().postDataJSON().plugin_confirmation).toBeTruthy();
  await button(page,"删除模型 gpt4o_mini").click();
  await button(page,"确认删除并保存").click();
  await expect(page.getByText(/引用将失效/)).toBeVisible();
  await page.getByRole("link",{name:"digest / model"}).click();
  await expect(page.locator(".plugin-detail h2")).toHaveText("digest");
});

test("settings writes cannot reuse a stale revision or automatically retry a conflict", async ({page,allowedNetworkErrors}) => {
  await open(page);
  await choose(page,"语音服务","GPT 离线回放");
  const path = "/api/v1/plugins/instances/studio/settings";
  const current = await (await page.request.get(path,{headers})).json();
  const res = await page.request.put(path,{headers,data:{revision:current.revision,settings:{provider:"replay-moss",tail_ms:450},confirm:true}});
  expect(res.ok()).toBeTruthy();
  allowedNetworkErrors.push([path+"/validate",409]);
  await button(page,"预览修改").click();
  await expect(page.getByText("实例或关联目录已更改")).toBeVisible();
  await expect(button(page,"预览修改")).toBeDisabled();
  await button(page,"放弃草稿并载入新版本").click();
  await expect(page.getByRole("combobox",{name:"语音服务"})).toHaveValue("MOSS 离线回放");
});

test("arena triggers, chip insets and plugin tabs keep consistent geometry in both themes",async ({page}) => {
  for (const width of [1535,390,320]) {
    await page.setViewportSize({width,height:920});
    await open(page,"/arenas");
    for (let i=0;i<2;i++) {
      if (i) await page.getByRole("button",{name:/切换(日间|夜间)模式/}).click();
      await expect(page.locator(".conversation-header .select__trigger")).toHaveCount(2);
      const metrics = await page.locator(".conversation-header .select__trigger").evaluateAll(els => els.map(el => {
        const mid = node => {const b=node.getBoundingClientRect();return b.y+b.height/2};
        return [el.offsetHeight,Math.abs(mid(el)-mid(el.querySelector(".select__value"))),Math.abs(mid(el)-mid(el.querySelector(".select__indicator")))];
      }));
      for(const [height,text,icon] of metrics) {
        expect(height).toBeGreaterThanOrEqual(40);
        expect(Math.max(text,icon)).toBeLessThanOrEqual(1);
      }
    }
    await open(page,"/configuration");
    const version = page.locator(".page-heading .chip");
    await expect(version).toContainText("版本");
    const padding = await version.evaluate(el=>{
      const box=el.getBoundingClientRect(), label=el.querySelector(".chip__label").getBoundingClientRect();
      return [label.x-box.x,box.right-label.right,box.height];
    });
    expect(Math.min(...padding.slice(0,2))).toBeGreaterThanOrEqual(8);
    expect(padding[2]).toBeGreaterThanOrEqual(24);
    await expect(tab(page,"计费设置")).toBeInViewport({ratio:0.98});
    await open(page);
    await selectDigest(page);
    await expect(button(page,"上移 local-long")).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
