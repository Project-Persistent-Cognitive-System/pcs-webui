import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({baseURL:isolatedMockURL});
const button = (page,name) => page.getByRole("button",{name,exact:true});
const root = "/api/v1/plugins/instances/chat/";
const code = page => page.getByRole("img",{name:"账号登录二维码"});
const peer = (page,name) => page.getByRole("group",{name,exact:true});
async function open(page,id="chat") {
  await page.goto("/plugins?instance="+id);
  await button(page,"令牌设置").click();
  await button(page,"使用演示令牌").click();
  await expect(button(page,"已授权")).toBeVisible();
}
async function login(page) {
  await open(page);
  await button(page,"扫码登录").click();
  await expect(code(page)).toBeVisible();
  await expect.poll(() => code(page).evaluate(el => el.width)).toEqual(174);
}
test("connector login, independent grants, voice selection and logout in both themes",async ({page}) => {
  const writes = [];
  page.on("request",r => { if (r.url().endsWith(root+"access")) writes.push(r.postDataJSON()); });
  await login(page);
  await button(page,"刷新二维码").click();
  await expect(page.getByText("已扫码，请在手机上确认")).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await expect(button(page,"退出账号")).toBeVisible();
  await expect(peer(page,"夜间观测组").getByText("主动拨号")).toHaveCount(0);
  for (const width of [1440,390,320]) {
    await page.setViewportSize({width,height:940});
    for (let i=0;i<2;i++) {
      await page.getByRole("button",{name:/切换(浅色|夜间)模式/}).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const row = peer(page,"林溪");
      expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await expect(row.getByText("主动拨号")).toBeVisible();
    }
  }
  await peer(page,"林溪").getByText("主动拨号").click();
  await peer(page,"夜间观测组").getByText("收信").click();
  await page.locator('[aria-label="账号与通信"] .select__trigger').click();
  await page.getByRole("option",{name:"studio",exact:true}).click();
  await button(page,"保存通信权限").click();
  await expect(page.getByText("通信权限已更新")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].voice).toBe("studio");
  expect(writes[0].peers).toEqual([
    {id:"p1",receive:false,reply:false,answer:false,dial:true},
    {id:"p2",receive:false,reply:false,answer:false,dial:false},
    {id:"g1",receive:true,reply:false,answer:false,dial:false},
  ]);
  await button(page,"退出账号").click();
  await button(page,"确认退出").click();
  await expect(button(page,"扫码登录")).toBeVisible();
  await expect(peer(page,"林溪")).toHaveCount(0);
});

test("expiry removes QR pixels, refresh and cancel close the session, switching instance disposes the next one",async ({page}) => {
  let expire = true;
  const deleted = [];
  await page.route("**/chat/interactions",async route => {
    const response = await route.fetch();
    const json = await response.json();
    if (expire) json.expires_ms = Date.now() - 1;
    await route.fulfill({response,json});
  });
  page.on("request",r => { if (r.method() === "DELETE") deleted.push(r.url()); });
  await open(page);
  await button(page,"扫码登录").click();
  await expect(page.getByText("二维码已过期")).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await button(page,"刷新二维码").click();
  await expect(code(page)).toBeVisible();
  await button(page,"取消登录").click();
  await expect(button(page,"扫码登录")).toBeVisible();
  await expect.poll(() => deleted.length).toEqual(1);
  expire = false;
  await button(page,"扫码登录").click();
  await expect(code(page)).toBeVisible();
  await page.getByRole("option",{name:/digest/}).click();
  await expect.poll(() => new Set(deleted).size).toEqual(2);
  await expect(code(page)).toHaveCount(0);
  await expect(page.getByText("账号连接")).toHaveCount(0);
});

test("a conflicting full access submission reloads the server revision without retrying",async ({page,allowedNetworkErrors}) => {
  await login(page);
  await expect(peer(page,"林溪")).toBeVisible();
  await peer(page,"林溪").getByText("收信").click();
  const headers = {Authorization:"Bearer pcs-demo"};
  const {revision,generation,peers} = await (await page.request.get(root+"status",{headers})).json();
  const result = await page.request.put(root+"access",{headers,data:{revision,generation,peers,voice:"studio"}});
  expect(result.ok()).toBeTruthy();
  allowedNetworkErrors.push([root+"access",409]);
  await button(page,"保存通信权限").click();
  await expect(page.getByText("权限版本 "+(revision+1))).toBeVisible();
  await expect(button(page,"保存通信权限")).toBeDisabled();
  await expect(peer(page,"林溪").getByRole("switch",{name:"收信"})).not.toBeChecked();
  await button(page,"已授权").click();
  await button(page,"清除令牌").click();
  await expect(peer(page,"林溪")).toHaveCount(0);
});

test("old hosts and a malformed image cannot inject a remote URL or prevent ordinary settings",async ({page,allowedNetworkErrors}) => {
  const path = "/api/v1/plugins/instances/studio/status";
  allowedNetworkErrors.push([path,404]);
  await page.route("**/studio/status",route=>route.fulfill({status:404}));
  await open(page,"studio");
  await expect(page.getByRole("combobox",{name:"语音服务"})).toBeVisible();
  await expect(page.getByText("账号连接")).toHaveCount(0);
  await page.route("**/chat/interactions",async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.qr_png = "https://invalid.example/login.svg";
    await route.fulfill({response,json});
  });
  await page.getByRole("option",{name:/chat/}).click();
  await button(page,"扫码登录").click();
  await expect(page.getByText("无法显示登录码，请刷新二维码。")).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await button(page,"取消登录").click();
});
