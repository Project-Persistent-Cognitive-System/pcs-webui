import { expect, test } from "./fixtures.mjs";

// Headless Chromium normally hides the classic Windows scrollbar.
test.use({
  viewport: { width: 1476, height: 1253 },
  launchOptions: {
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: ["--disable-features=OverlayScrollbar"],
  },
});

test("opening sampling details keeps banner type and geometry stable", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "令牌设置" }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  const title = page.getByRole("heading", { name: "Demo Agent", exact: true });
  await expect(title).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  async function measure() {
    return {
      titleSize: await title.evaluate(el => getComputedStyle(el).fontSize),
      titleBox: await title.boundingBox(),
      bannerBox: await page.locator(".identity-stage").boundingBox(),
    };
  }
  const initial = await measure();
  const details = page.getByRole("button", { name: "精力采样详情" });
  await details.click();
  const dialog = page.getByRole("dialog", { name: "精力采样详情" });
  await expect(dialog).toBeVisible();
  expect(await measure()).toEqual(initial);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await measure()).toEqual(initial);
});

test("the banner responds to the pointer without WebGL and honours reduced motion", async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === "webgl2" ? null : getContext.call(this, type, ...args);
    };
  });
  await page.goto("/");
  const glass = page.locator(".identity-glass");
  await expect(glass).toHaveAttribute("data-moving", "true");
  await expect(glass).toHaveAttribute("data-running", "true");
  const box = await glass.boundingBox();
  await page.mouse.move(box.x + box.width * .8, box.y + box.height * .6);
  await expect.poll(() => glass.locator("picture").evaluate(el => parseFloat(getComputedStyle(el).translate))).toBeLessThan(-.5);
  await expect(glass.locator("img")).toHaveCSS("animation-play-state", "running");
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(glass).toHaveAttribute("data-moving", "false");
  await expect(glass.locator("picture")).toHaveCSS("translate", "none");
  await expect(glass.locator(".glass-glint").first()).toBeHidden();
});

test("the same desktop rail expands in place without moving the icons or content", async ({ page }) => {
  await page.goto("/#telemetry");
  await expect(page).toHaveURL(/\/telemetry$/);
  const heading = page.getByRole("heading", {name: "实时遥测", exact:true});
  const dock = page.locator(".workspace-dock");
  const icon = dock.getByRole("link", {name:"对话与场域"}).locator("svg");
  const toggle = dock.getByRole("button");
  const rail = await dock.elementHandle();
  const box = await dock.boundingBox();
  const anchor = await icon.boundingBox();
  const content = await heading.boundingBox();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => dock.evaluate(el => el.offsetWidth)).toBe(260);
  expect(await rail.evaluate(el => el === document.querySelector(".workspace-dock"))).toBe(true);
  await expect(dock.getByRole("link")).toHaveCount(7);
  await expect(dock.locator('a[href="/"]')).toHaveCount(1);
  const current = dock.locator('[aria-current="page"]');
  expect(await current.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius) >= el.offsetHeight / 2)).toBe(true);
  expect(await page.getByRole("dialog").count()).toBe(0);
  expect(await icon.boundingBox()).toEqual(anchor);
  expect(await heading.boundingBox()).toEqual(content);
  expect((await dock.boundingBox()).x).toBe(box.x);
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect.poll(() => dock.evaluate(el => el.offsetWidth)).toBe(box.width);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.click();
  expect(await dock.evaluate(el => getComputedStyle(el).transitionDuration)).toBe("0s");
  await heading.click();
  await expect(toggle).toHaveAttribute("aria-expanded","false");
  const home = dock.getByRole("link", { name: "运行概览" });
  await expect(dock.getByRole("link").first()).toHaveAttribute("href", "/");
  await home.click();
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "运行概览", exact: true })).toBeVisible();
});

test("workspace URLs support bookmarks, reload and browser history", async ({page}) => {
  await page.goto("/#controls");
  await expect(page).toHaveURL(/\/arenas$/);
  await page.reload();
  const welcome = page.getByRole("heading", {name:"连接到 PCS，开始对话"});
  await expect(welcome).toBeVisible();
  await page.getByRole("button", {name:"设置控制令牌",exact:true}).click();
  await page.getByRole("button", {name:"使用演示令牌"}).click();
  await expect(page.getByRole("textbox", {name:"感知内容"})).toBeVisible();
  await page.getByRole("link", {name:"遥测与设置",exact:true}).click();
  await page.getByRole("tab", {name:"系统设置",exact:true}).click();
  await expect(page).toHaveURL(/\/telemetry\/settings$/);
  await page.goBack(); await expect(page).toHaveURL(/\/telemetry$/);
  await page.goBack(); await expect(page).toHaveURL(/\/arenas$/);
  await expect(page.getByRole("textbox", {name:"感知内容"})).toBeEnabled();
  await page.goForward(); await expect(page).toHaveURL(/\/telemetry$/);
  expect((await page.request.get("/not-a-workspace")).status()).toBe(404);
  expect((await page.request.get("/api/v1/arenas")).status()).toBe(404);
});

test("the wave panel keeps its height from the empty state through expanded activity", async ({ page }) => {
  await page.goto("/");
  const feed = page.getByRole("region", { name: "近期认知波次" });
  await expect(feed).toContainText("等待授权事件流");
  const panel = page.locator(".wave-panel");
  const emptyHeight = await panel.evaluate(el => el.clientHeight);
  await page.getByRole("button", { name: "令牌设置" }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  const wave = feed.getByRole("button", {name: /wave-12/});
  await wave.click();
  await expect(wave).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => feed.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await panel.evaluate(el => el.clientHeight)).toBe(emptyHeight);
});

test("overview modules align to shared columns and rows on desktop and mobile", async ({page}) => {
  await page.goto("/");
  const modules = page.locator(".overview-panels > *");
  await expect(modules).toHaveCount(2);
  await page.getByRole("button", {name:"令牌设置"}).click();
  await page.getByRole("button", {name:"使用演示令牌"}).click();
  await expect(modules).toHaveCount(6);
  for (const width of [1476, 1024, 390, 320]) {
    await page.setViewportSize({width, height:900});
    const boxes = await modules.evaluateAll(els => els.map(el => {
      const {x, y, bottom, height} = el.getBoundingClientRect();
      return {x, y, bottom, height};
    }));
    const columns = width >= 832 ? 2 : 1;
    for (let i = 0; i < boxes.length; i++) {
      expect(boxes[i].height).toBe(boxes[0].height);
      expect(boxes[i].x).toBe(boxes[i % columns].x);
      if (columns === 2 && i % 2) expect(boxes[i].y).toBe(boxes[i-1].y);
      if (i >= columns) expect(boxes[i].y - boxes[i-columns].bottom).toBe(16);
    }
    if (columns === 2) {
      const drive = await page.locator(".drive-tile").nth(2).boundingBox();
      expect(Math.abs(drive.x - boxes[1].x)).toBeLessThan(1);
    }
  }
});

async function openDemo(page, path) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(path);
  await page.getByRole("button", { name: "令牌设置" }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  await expect(page.getByRole("button", { name: "已授权" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test("overview typography and gauges stay aligned and legible in both themes", async ({ page }) => {
  await openDemo(page, "/");
  await expect(page.locator(".drive-stat .meter-target")).toHaveCount(4);
  await expect(page.locator(".modulator-gauge")).toHaveCount(3);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "切换夜间模式" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const width of [1360, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const view = await page.evaluate(() => {
        const ctx = document.createElement("canvas").getContext("2d");
        // Resolve CSS color spaces and composite any alpha over the actual surface.
        function luminance(colors) {
          ctx.clearRect(0, 0, 1, 1);
          for (const color of colors) { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); }
          const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
            .map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
          return .2126 * r + .7152 * g + .0722 * b;
        }
        function contrast(node, color, track) {
          const layers = [getComputedStyle(node.closest(".card")).backgroundColor];
          if (track) layers.push(track);
          const a = luminance(layers), b = luminance([...layers, color]);
          return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        }
        const all = selector => Array.from(document.querySelectorAll(selector));
        const top = el => el.getBoundingClientRect().top;
        const text = all(".drive-stat .card__title,.drive-reading strong,.drive-stat small,.overview-panels .card__title,.modulator-gauge small");
        const bars = all(".drive-stat .svg-meter").map(bar => {
          const marker = bar.querySelector(".meter-target"), track = bar.querySelector(".meter-track");
          return {
            fill: contrast(bar, getComputedStyle(bar.querySelector(".meter-fill")).fill, getComputedStyle(track).fill),
            marker: contrast(bar, getComputedStyle(marker).stroke),
            overhang: marker.getBoundingClientRect().height - track.getBoundingClientRect().height,
          };
        });
        return {
          text: text.map(el => contrast(el, getComputedStyle(el).color)), bars,
          rings: all(".modulator-gauge").map(el => contrast(el, getComputedStyle(el.querySelector(".progress-circle__fill-circle")).stroke,
            getComputedStyle(el.querySelector(".progress-circle__track-circle")).stroke)),
          cards: all(".drive-stat").map(card => [".card__title", ".drive-reading strong", ".svg-meter", "small"].map(s => top(card.querySelector(s)))),
          titles: all(".overview-panels .card__title").slice(0, 2).map(top),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const context = theme + " " + width;
      expect(Math.min(...view.text), context).toBeGreaterThanOrEqual(4.5);
      expect(Math.min(...view.rings), context).toBeGreaterThanOrEqual(3);
      for (const bar of view.bars) {
        expect(Math.min(bar.fill, bar.marker), context).toBeGreaterThanOrEqual(3);
        expect(bar.overhang, context).toBeGreaterThan(0);
      }
      if (width === 1360) expect(Math.abs(view.titles[0] - view.titles[1]), context).toBeLessThanOrEqual(1);
      const cols = width === 1360 ? 4 : 2;
      view.cards.forEach((row, i) => row.forEach((y, key) =>
        expect(Math.abs(y - view.cards[i - i % cols][key]), context).toBeLessThanOrEqual(1)));
      expect(view.overflow, context).toBeLessThanOrEqual(1);
    }
  }
});

test("configuration control edges align across the provider menu and steady-state matrix", async ({ page }) => {
  await openDemo(page, "/configuration");
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "切换夜间模式" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.getByRole("tab", { name: "模型与认知路由" }).click();
    await page.getByRole("button", { name: "编辑 openai_main" }).click();
    const dialog = page.getByRole("dialog", { name: "编辑 openai_main" });
    await expect(dialog).toBeVisible();
    const save = await dialog.getByRole("button", { name: "保存供应商" }).boundingBox();
    const menu = await dialog.getByRole("button", { name: "更多保存方式" }).boundingBox();
    expect(Math.abs(save.y - menu.y)).toBeLessThanOrEqual(1);
    expect(save.height).toBe(menu.height);
    await dialog.getByRole("button", { name: "取消" }).click();
    await page.getByRole("tab", { name: "人格与稳态先验" }).click();
    const rows = page.locator(".prior-grid .prior-row:not(.matrix-head)");
    await expect(rows).toHaveCount(4);
    for (const width of [320, 390, 1360]) {
      await page.setViewportSize({ width, height: 900 });
      const controls = await rows.evaluateAll(els => els.map(row =>
        Array.from(row.querySelectorAll("input:not([type=hidden])"), el => el.getBoundingClientRect().top)));
      for (const fields of controls) {
        expect(fields).toHaveLength(3);
        const inline = width < 800 ? fields.slice(0, 2) : fields;
        expect(Math.max(...inline) - Math.min(...inline), theme + " " + width).toBeLessThanOrEqual(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
});

test("wheel at either wave feed boundary scrolls the document after a drawer closes", async ({page}) => {
  await page.setViewportSize({width:1440,height:700});
  await page.goto("/");
  await page.getByRole("button",{name:"令牌设置"}).click();
  await page.getByRole("button",{name:"使用演示令牌"}).click();
  await page.getByRole("button",{name:"精力采样详情"}).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  const feed = page.getByRole("region",{name:"近期认知波次"});
  for (const direction of [-1,1]) {
    await feed.evaluate((el,d) => {
      el.scrollIntoView({block:"center"});
      el.scrollTop=d<0 ? 0 : el.scrollHeight;
    },direction);
    await feed.hover();
    const start = await page.evaluate(()=>scrollY);
    await page.mouse.wheel(0,300*direction);
    await expect.poll(()=>page.evaluate(()=>scrollY).then(y=>(y-start)*direction)).toBeGreaterThan(0);
  }
});

test("plugins reflect granted actions by arena and generation, clear on sign-out and fit phones", async ({ page }) => {
  await page.goto("/plugins");
  await expect(page.getByRole("heading", { name: "插件与动作" })).toBeVisible();
  await expect(page.getByText("授权后可查看动作目录。")).toBeVisible();
  await expect(page.getByText("studio / converse")).toHaveCount(0);
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.getByRole("button", { name: "访问授权" }).click();
  await page.getByRole("button", { name: "使用演示令牌" }).click();
  await page.getByRole("tab", { name: "动作目录" }).click();
  const list = page.getByRole("list", { name: "动作目录" });
  const plugin = list.getByRole("listitem").filter({ hasText: "studio / converse" });
  await expect(plugin).toContainText("private");
  await expect(plugin).toContainText("019b6000-1000-7000-8000-000000000003");
  await expect(plugin).toContainText("speech");
  const toolbar = page.getByRole("main").locator(".card__header");
  const tops = await toolbar.locator(".search-field__group, .select__trigger").evaluateAll(els =>
    els.map(el => el.getBoundingClientRect().top));
  expect(tops).toHaveLength(3);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: /动作来源/ }).click();
  await page.getByRole("option", { name: "进程插件" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(plugin).toBeVisible();
  await page.getByRole("button", { name: /动作来源/ }).click();
  await page.getByRole("option", { name: "组合动作" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("tempo → period → bar");
  await expect(list).toContainText("ext.route.data.");
  await expect(list).not.toContainText("route / data");
  await page.getByRole("button", { name: /动作来源/ }).click();
  await page.getByRole("option", { name: "进程插件" }).click();
  await page.getByRole("button", { name: /所在场域/ }).click();
  await page.getByRole("option", { name: "public" }).click();
  await expect(plugin).toHaveCount(0);
  await page.getByRole("button", { name: "清除筛选" }).click();
  await page.getByRole("searchbox", { name: "搜索动作" }).fill("studio");
  await expect(plugin).toBeVisible();
  await page.setViewportSize({ width: 320, height: 740 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "已授权" }).click();
  await page.getByRole("button", { name: "清除令牌" }).click();
  await expect(list).toHaveCount(0);
  await expect(page.getByText("授权后可查看动作目录。")).toBeVisible();
});

test("chat attachment picker opens from the compact composer and keeps the draft", async ({ page }) => {
  await openDemo(page, "/arenas");
  const input = page.getByRole("textbox", { name: "感知内容" });
  await input.fill("图片说明");
  const trigger = page.getByRole("button", { name: "添加图片" });
  const submit = page.getByRole("button", { name: "发送感知" });
  for (const width of [1360, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    const boxes = await Promise.all([trigger, input, submit].map(el => el.boundingBox()));
    const centers = boxes.map(box => box.y + box.height / 2);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    expect(boxes[0].x + boxes[0].width).toBeLessThanOrEqual(boxes[1].x);
    expect(boxes[1].x + boxes[1].width).toBeLessThanOrEqual(boxes[2].x);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
  const [picker] = await Promise.all([page.waitForEvent("filechooser", { timeout: 3500 }), trigger.click()]);
  await picker.setFiles({ name: "note.png", mimeType: "image/png", buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=", "base64") });
  await expect(page.getByRole("group", { name: /已选图片 1/ })).toBeVisible();
  await expect(input).toHaveValue("图片说明");
});

test("concerns, technical outcomes and goal evidence stay distinct and private", async ({ page }) => {
  await openDemo(page, "/");
  const trigger = page.getByRole("button", { name: /关切与实践/ });
  const drawer = page.getByRole("dialog", { name: "关切与实践" });
  await expect(trigger).toContainText("1 项 · 1 次");
  for (const width of [1360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    await trigger.click();
    const concerns = drawer.getByRole("region", { name: "近期关切" });
    const methods = drawer.getByRole("region", { name: "方法实践" });
    await expect(concerns).toContainText("0.20 · 3 条经历");
    await expect(concerns).toContainText("尚无结果证据");
    await expect(concerns).toContainText("已审议");
    await expect(methods).toContainText("正常返回");
    await expect(methods).toContainText("调用前预期 50%");
    for (const element of [drawer, concerns, methods]) {
      expect(await element.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await page.getByRole("button", { name: "目标详情" }).click();
  const detail = page.getByRole("dialog", { name: "目标详情" });
  await expect(detail).toContainText("自选目标 · 联调记录");
  await expect(detail).toContainText("停止条件为定位延迟对应的切换环节");
  await expect(detail).toContainText("采纳波次");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByRole("button", { name: "令牌设置" })).toBeVisible();
  await expect(trigger).toHaveCount(0);
  await expect(page.getByText(/联调记录|几次延迟/)).toHaveCount(0);
});
