import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({baseURL:isolatedMockURL});
const auth = { Authorization:"Bearer pcs-demo" };
const button = (root,name) => root.getByRole("button",{name,exact:true});
const field = (root,name) => root.getByRole("textbox",{name:new RegExp("^" + name + "[*]?$")});
async function signIn(page,path) {
  await page.goto(path);
  await button(page,"令牌设置").click();
  await button(page,"使用演示令牌").click();
  await expect(button(page,"已授权")).toBeVisible();
}

test("费用按来源展示，支持按请求关联遥测、搜索和清除定位",async ({page}) => {
  const response = await page.request.post("/api/v1/billing/query",{headers:auth,data:{limit:8}});
  const {attempts} = await response.json();
  const row = attempts.find(item => item.cost.source === "provider");
  await signIn(page,"/usage?logical=" + row.logical_id);
  await expect(page.getByRole("tab",{name:"费用明细"})).toHaveAttribute("aria-selected","true");
  await expect(page.getByText("已定位请求 " + row.logical_id)).toBeVisible();
  await expect(page.getByText("demo-receipt")).toBeVisible();
  await expect(page.getByRole("link",{name:"查看遥测"})).toHaveAttribute("href","/telemetry?logical=" + row.logical_id);
  await button(page,"显示全部请求").click();
  await expect(page.locator(".billing-totals")).toContainText("USD 0.0042");
  await expect(page.locator(".billing-totals")).toContainText("USD 0.004187");
  await page.getByPlaceholder("模型、币种、请求或尝试 ID").fill("claude_sonnet");
  await expect(page.locator(".billing-entry")).toHaveCount(2);
  await page.getByRole("button",{name:/claude_sonnet.*部分计价/}).click();
  await expect(page.getByText("缺少用量或单价")).toBeVisible();
  await page.getByRole("button",{name:/计费状态/}).click();
  await page.getByRole("option",{name:"估算",exact:true}).click();
  await expect(page.locator(".billing-entry")).toHaveCount(1);
  await expect(page.locator(".billing-totals")).toContainText("USD 0.0040684");
  for (const width of [1360,375,320]) {
    await page.setViewportSize({width,height:780});
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const lines = await page.getByRole("tab",{name:"用量与调用"}).evaluate(tab => {
      const range = document.createRange();
      range.selectNode(tab.firstChild);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
  }
});

test("从用量进入已发布模型的费率表，新增阶梯并保存，移除需确认", async ({page}) => {
  await signIn(page,"/usage");
  await page.getByRole("link",{name:"计费设置"}).click();
  await button(page,"配置费率 gpt4o").click();
  const dialog = page.getByRole("dialog");
  await field(dialog,"币种").fill("cny");
  await field(dialog,"费率版本").fill("test-2026");
  await field(dialog,"输入").fill("0.25");
  await field(dialog,"输出").fill("0");
  await button(dialog,"添加阶梯").click();
  const tier = dialog.getByRole("region",{name:"阶梯 1"});
  await field(tier,"阶梯 1 · 输入超过（Token）").fill("10000");
  await button(dialog,"保存费率").click();
  await expect(dialog.getByRole("alert")).toContainText("至少需填写一项单价");
  await field(tier,"输入").fill("0.50");
  await button(dialog,"保存费率").click();
  await expect(dialog).toHaveCount(0);
  const read = async () => (await (await page.request.get("/api/v1/billing/rates",{headers:auth})).json()).rates;
  expect((await read()).find(item => item.model_id === "gpt4o")).toMatchObject({
    version:"test-2026",currency:"CNY",prices:{input:0.25,output:0},tiers:[{above_input_tokens:10000,prices:{input:0.5}}],
  });
  await button(page,"编辑费率 gpt4o").click();
  await button(dialog,"移除费率").click();
  expect(await read()).toHaveLength(3);
  await button(dialog,"确认移除").click();
  await expect(dialog).toHaveCount(0);
  expect(await read()).toHaveLength(2);
});

test("插件专属模型按精确标识配置，发生修订冲突保留草稿", async ({page,allowedNetworkErrors}) => {
  await signIn(page,"/configuration?section=billing");
  await button(page,"按标识添加").click();
  const dialog = page.getByRole("dialog");
  await field(dialog,"供应商标识").fill("example-voice");
  await field(dialog,"模型标识").fill("example-session");
  await field(dialog,"币种").fill("USD");
  await field(dialog,"费率版本").fill("test-1");
  await field(dialog,"音频时长 / 秒").fill("0.002");
  await button(dialog,"保存费率").click();
  await button(page,"编辑费率 example-session").click();
  await expect(field(dialog,"音频时长 / 秒")).toHaveValue("0.002");
  await field(dialog,"音频时长 / 秒").fill("0.003");
  const path = "/api/v1/billing/rates";
  const {revision,rates} = await (await page.request.get(path,{headers:auth})).json();
  expect((await page.request.put(path,{headers:auth,data:{revision,rates}})).ok()).toBe(true);
  allowedNetworkErrors.push([path,409]);
  await button(dialog,"保存费率").click();
  await expect(dialog.getByRole("alert")).toContainText("其他窗口已更新费率");
  await expect(field(dialog,"音频时长 / 秒")).toHaveValue("0.003");
  await button(dialog,"放弃并重载").click();
  await button(page,"编辑费率 example-session").click();
  await expect(field(dialog,"音频时长 / 秒")).toHaveValue("0.002");
});
