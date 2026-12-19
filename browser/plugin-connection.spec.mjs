import { expect, isolatedMockURL, test } from "./fixtures.mjs";

test.use({baseURL:isolatedMockURL});
const button = (page,name) => page.getByRole("button",{name,exact:true});
const root = "/api/v1/plugins/instances/chat/";
const code = page => page.getByRole("img",{name:"账号登录二维码"});
const peer = (page,name) => page.getByRole("group",{name,exact:true});
const totals = page => page.locator('[aria-label="账号与通信"] .plugin-save .small-note');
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
  await expect(totals(page)).toHaveText("未保存 · 收信 1 · 回信 0 · 接听 0 · 主动拨号 1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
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

test("a delayed one-shot code survives status-only polls, never refresh or scan",async ({page}) => {
  let sample, refreshed = false, polls = 0;
  const pending = "正在获取登录码…";
  const scanned = "已扫码，请在手机上确认";
  await page.route(/\/chat\/interactions(?:\/.*)?$/,async route => {
    const method = route.request().method();
    if (method === "DELETE") return route.continue();
    if (method === "POST") {
      const response = await route.fetch();
      refreshed = !!sample;
      sample = {...await response.json(),expires_ms:Date.now()-120000,expires_in_ms:30000};
      polls = 0;
      return route.fulfill({response,json:{...sample,qr_png:undefined}});
    }
    polls++;
    if (polls === 1) return route.fulfill({json:sample});
    const {generation,session} = sample;
    if (!refreshed) return route.fulfill({json:{generation,session,state:"waiting",reason:"等待确认"}});
    if (polls === 2) return route.fulfill({json:{generation,session,state:"scanned"}});
    return route.fulfill({json:sample}); // Out-of-order provider callback after scanning.
  });
  await open(page);
  await button(page,"扫码登录").click();
  await expect(page.getByText(pending)).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await expect(code(page)).toBeVisible();
  await expect(page.getByText("等待确认",{exact:true})).toBeVisible();
  await expect(code(page)).toBeVisible();
  await button(page,"刷新二维码").click();
  await expect(page.getByText(pending)).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await expect(code(page)).toBeVisible();
  await expect(page.getByText(scanned)).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await expect.poll(() => polls).toBeGreaterThanOrEqual(4);
  await expect(page.getByText(scanned)).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await page.getByRole("option",{name:/digest/}).click();
});

test("relative expiry accounts for a slow tunnel and cannot be extended by polls",async ({page}) => {
  await page.clock.install();
  let sample;
  await page.route(/\/chat\/interactions(?:\/.*)?$/,async route => {
    const method = route.request().method();
    if (method === "DELETE") return route.continue();
    if (method === "POST") {
      const response = await route.fetch();
      if (sample) await page.clock.fastForward(6000);
      sample = {...await response.json(),expires_ms:Date.now()+120000,expires_in_ms:5000};
      return route.fulfill({response,json:sample});
    }
    return route.fulfill({json:{...sample,expires_in_ms:60000,reason:"仍在等待"}});
  });
  await login(page);
  await expect(page.getByText("仍在等待")).toBeVisible();
  await page.clock.fastForward(6000);
  await expect(page.getByText("二维码已过期")).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await button(page,"刷新二维码").click();
  await expect.poll(() => page.getByText("二维码已过期").count()).toBe(1);
  await expect(button(page,"刷新二维码")).toBeEnabled();
  await expect(page.getByText("二维码已过期")).toBeVisible();
  await expect(code(page)).toHaveCount(0);
  await page.getByRole("option",{name:/digest/}).click();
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
  await expect(page.getByText(/权限或实例已变更.*HTTP 409/)).toBeVisible();
  await expect(page.getByText("权限版本 "+(revision+1))).toBeVisible();
  await expect(button(page,"保存通信权限")).toBeDisabled();
  await expect(peer(page,"林溪").getByRole("switch",{name:"收信"})).not.toBeChecked();
  await button(page,"已授权").click();
  await button(page,"清除令牌").click();
  await expect(peer(page,"林溪")).toHaveCount(0);
});

test("IM-only access clears unavailable call grants and sends the complete explicit grant set",async ({page}) => {
  let status;
  await page.route("**/chat/status",async route => {
    const response = await route.fetch();
    status = {...await response.json(),features:["access"],state:"online",voices:[],voice:"removed",
      peers:["direct","group"].map((kind,i)=>({id:"peer"+i,label:"测试"+i,kind,receive:false,reply:false,answer:true,dial:true}))};
    await route.fulfill({response,json:status});
  });
  const writes = [];
  await page.route("**/chat/access",async route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    await route.fulfill({json:{...status,revision:status.revision+1,voice:null,
      peers:status.peers.map((p,i)=>({...p,...body.peers[i]}))}});
  });
  await open(page);
  await peer(page,"测试0").getByText("收信").click();
  await expect(page.getByText("实时语音插件",{exact:true})).toHaveCount(0);
  await expect(page.getByRole("switch",{name:/接听|主动拨号/})).toHaveCount(0);
  await expect(totals(page)).toHaveText("未保存 · 收信 1 · 回信 0");
  await button(page,"保存通信权限").click();
  await expect(page.getByText("通信权限已更新")).toBeVisible();
  expect(writes).toEqual([{generation:status.generation,revision:status.revision,voice:null,peers:[
    {id:"peer0",receive:true,reply:false,answer:false,dial:false},
    {id:"peer1",receive:false,reply:false,answer:false,dial:false},
  ]}]);
});

test("refresh shows saved permissions while preserving same-revision edits until resumed or discarded",async ({page,allowedNetworkErrors}) => {
  let writes = 0;
  await page.route("**/chat/access",route => {
    writes++;
    return route.fulfill({status:503});
  });
  await login(page);
  const receive = peer(page,"林溪").getByRole("switch",{name:"收信"});
  await peer(page,"林溪").getByText("收信").click();
  await page.locator('[aria-label="账号与通信"] .select__trigger').click();
  await page.getByRole("option",{name:"studio",exact:true}).click();
  allowedNetworkErrors.push([root+"access",503]);
  await button(page,"保存通信权限").click();
  await expect(page.getByText(/HTTP 503/)).toBeVisible();
  await button(page,"刷新状态").click();
  await expect(totals(page)).toContainText("已保存状态（另有未保存草稿） · 收信 0");
  await expect(receive).not.toBeChecked();
  await expect(receive).toBeDisabled();
  await expect(page.getByText(/HTTP 503/)).toHaveCount(0);
  await expect(button(page,"保存通信权限")).toHaveCount(0);
  await button(page,"继续编辑").click();
  await expect(receive).toBeChecked();
  await expect(page.locator('[aria-label="账号与通信"] .select__trigger')).toContainText("studio");
  await button(page,"放弃修改").click();
  await expect(receive).not.toBeChecked();
  await expect(page.locator('[aria-label="账号与通信"] .select__trigger')).toContainText("不使用语音");
  await expect(button(page,"保存通信权限")).toBeDisabled();
  expect(writes).toBe(1);
});

test("access receipts check every grant by ID, count and voice even for namesakes and a reordered directory",async ({page}) => {
  const peers = ["a:b","a:b:c"].map((id,i)=>({id,kind:"direct",label:"同名",
    receive:false,reply:i===1,answer:false,dial:false}));
  let status, writes=0;
  await page.route("**/chat/status",async route => {
    const response = await route.fetch();
    status = {...await response.json(),features:["access","voice"],state:"online",
      peers:writes%2 ? [...peers].reverse() : peers};
    await route.fulfill({response,json:status});
  });
  const faults = ["receive","reply","answer","dial","missing","wrong-id","voice","swapped"];
  await page.route("**/chat/access",async route => {
    const body = route.request().postDataJSON();
    const fault = faults[writes++];
    const items = body.peers.map(row=>({...row,kind:"direct",label:"同名"})).reverse();
    const next = {...status,revision:body.revision+1,peers:items,voice:body.voice};
    if (fault === "missing") items.pop();
    else if (fault === "wrong-id") items[0].id="other";
    else if (fault === "voice") next.voice="different";
    else if (fault === "swapped") [items[0].id,items[1].id]=[items[1].id,items[0].id];
    else if (fault) items[0][fault]=!items[0][fault];
    await route.fulfill({json:next});
  });
  await open(page);
  const target = peer(page,"同名").filter({has:page.locator("small").filter({hasText:/a:b$/})});
  await target.getByText("收信").click();
  const summary = "未保存 · 收信 1 · 回信 1 · 接听 0 · 主动拨号 0";
  await expect(totals(page)).toHaveText(summary);
  const save = button(page,"保存通信权限");
  for (let i=0;i<faults.length;i++) {
    await save.click();
    await expect(page.getByText(/授权回执与提交内容不一致.*HTTP 200/)).toBeVisible();
    await expect(page.getByText("通信权限已更新")).toHaveCount(0);
    await expect(save).toBeDisabled();
    await button(page,"刷新状态").click();
    await button(page,"继续编辑").click();
    await expect(totals(page)).toHaveText(summary);
    await expect(target.getByRole("switch",{name:"收信"})).toBeChecked();
    await expect(target.getByRole("switch",{name:"回信"})).not.toBeChecked();
    expect(writes).toBe(i+1);
  }
  await save.click();
  await expect(page.getByText("通信权限已更新")).toBeVisible();
  await expect(totals(page)).toContainText("权限版本 1 · 收信 1 · 回信 1");
  expect(writes).toBe(faults.length+1);
});

test("access errors separate HTTP, transport and invalid receipts without exposing details or retrying",async ({page,allowedNetworkErrors}) => {
  const secret = "sensitive-test-detail";
  await page.addInitScript(({path,secret})=>{
    const original = window.fetch;
    let attempt = 0;
    window.fetch = async function(input,init) {
      if(input === path && init?.method === "PUT") {
        if(++attempt === 1) throw new TypeError(secret);
        if(attempt === 2) throw new DOMException(secret,"TimeoutError");
      }
      return original.call(this,input,init);
    };
  },{path:root+"access",secret});
  await login(page);
  await peer(page,"林溪").getByText("收信").click();
  const alert = page.getByLabel("账号与通信").getByRole("alert");
  const submit = button(page,"保存通信权限");
  for(const text of ["通信请求中断","请求超时"]) {
    await submit.click();
    await expect(alert).toContainText(text);
    await expect(alert).not.toContainText(secret);
  }
  const data = await (await page.request.get(root+"status",{headers:{Authorization:"Bearer pcs-demo"}})).json();
  let status, json, writes=0;
  await page.route("**/chat/access",async route => {
    writes++;
    await route.fulfill({status,json});
  });
  const cases = [[413,"请求过大"],[422,"未通过校验"],[401,"重新登录"],[403,"无权修改"],
    [503,"暂不可用"],[502,"网关未收到"],[504,"响应超时"],[500,"未能确认"],[202,"回执异常"]];
  for(const [index,[code,reason]] of cases.entries()){
    status=code; json={error:secret};
    if(code >= 400) allowedNetworkErrors.push([root+"access",code]);
    await submit.click();
    await expect(alert).toContainText("HTTP "+code);
    await expect(alert).toContainText(reason);
    await expect(alert).not.toContainText(secret);
    expect(writes).toBe(index+1);
  }
  status=200;
  for(const reply of [{error:secret},data,{...data,revision:data.revision+1,generation:"unmatched"}]) {
    json=reply;
    await submit.click();
    await expect(alert).toContainText("授权回执格式、实例或版本异常");
    await expect(alert).not.toContainText(secret);
  }
  expect(writes).toBe(cases.length+3);
  await expect(peer(page,"林溪").getByRole("switch",{name:"收信"})).toBeChecked();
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
