const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54731, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const context = await browser.newContext({ viewport: { width: 1300, height: 800 }, colorScheme: process.env.ALTER_LIGHT ? "light" : "dark" });
    const site = await context.newPage();
    const picture = async (width, height) => {
      await site.setViewportSize({ width, height });
      await site.setContent('<body style="margin:0;font:16px sans-serif;background:white;color:#222"><h1 style="padding:20px;margin:0">Sample shop</h1><p style="padding:0 20px">Order your lunch before noon. Every order is packed by hand.</p><button style="margin:20px;width:180px;height:44px">Save order</button>');
      return (await site.screenshot({ type: "jpeg" })).toString("base64");
    };
    const [wide, small] = [await picture(600, 640), await picture(390, 844)];
    await site.close();
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const shot = name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${process.env.ALTER_LIGHT ? "light" : "dark"}.png` });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("log.push(cmd);", `
        log.push(cmd);
        window.streams ??= [];
        window.finds ??= [];
        window.mice ??= [];
        if (cmd === "pane_stream") { window.streams.push(args); return [window.streams.length, [args.width, args.height]]; }
        if (cmd === "pane_snapshot") {
          window.snap = args;
          const phone = window.streams.at(-1)?.phone;
          return { target: "shop", title: "Sample shop", url: "http://localhost:3000/", tabs: [{ id: "shop", title: "Sample shop", url: "http://localhost:3000/", icon: "" }], width: phone ? 980 : 600, height: phone ? 2121 : 640, image: phone ? "${small}" : "${wide}" };
        }
        if (cmd === "pane_mouse") return void window.mice.push(args);
        if (cmd === "pane_find") { window.finds.push([args.text, args.back, args.restart]); return "order".startsWith(args.text.toLowerCase()); }`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
    await button("Browser").click();
    const view = page.getByRole("img", { name: "Sample shop", exact: true });
    await view.waitFor();
    await page.waitForFunction(() => window.streams.length);
    assert.equal(await page.evaluate(() => window.streams.at(-1).phone), false);
    assert.ok(await page.evaluate(() => window.snap.width > 200));

    const phone = button("Phone size");
    await phone.click();
    await page.waitForFunction(() => window.streams.at(-1).phone);
    const sent = await page.evaluate(() => window.streams.at(-1));
    assert.deepEqual([sent.width, sent.height], [390, 844]);
    await page.waitForFunction(() => window.snap.width === undefined);
    await page.waitForFunction(() => { const r = document.querySelector('img[aria-label="Sample shop"]').getBoundingClientRect(); return Math.abs(r.width / r.height - 390 / 844) < 0.02; });
    const frame = await view.boundingBox();
    const pane = await page.locator(".browser-pane").boundingBox();
    assert.ok(Math.abs(frame.x + frame.width / 2 - pane.x - pane.width / 2) < 3, "The phone page is in the middle");
    assert.ok(frame.y + frame.height <= pane.y + pane.height, "The whole phone page is visible");
    await view.click({ position: { x: frame.width / 2, y: frame.height / 4 } });
    await page.waitForFunction(() => window.mice.some(m => m.kind === "up"));
    const up = await page.evaluate(() => window.mice.find(m => m.kind === "up"));
    assert.ok(Math.abs(up.x - 490) < 6 && Math.abs(up.y - 530) < 8, JSON.stringify(up));
    await shot("browser-phone");

    await page.keyboard.press("Meta+f");
    const find = page.getByLabel("Find in page", { exact: true });
    await find.waitFor();
    assert.equal(await page.getByLabel("Find in chat", { exact: true }).count(), 0);
    await page.keyboard.type("or");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Enter");
    await page.waitForFunction(() => window.finds.length === 4);
    assert.deepEqual(await page.evaluate(() => window.finds), [["o", false, true], ["or", false, true], ["or", false, false], ["or", true, false]]);
    await page.keyboard.type("x");
    await page.getByText("No matches", { exact: true }).waitFor();
    await shot("browser-find");
    await page.keyboard.press("Escape");
    await find.waitFor({ state: "detached" });
    await view.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Interactive browser page");

    await phone.click();
    await page.waitForFunction(() => window.streams.at(-1).phone === false);
    await page.waitForFunction(() => window.snap.width > 200);
    const back = await view.boundingBox();
    assert.ok(back.width > pane.width - 5);
    await page.getByLabel("Message Alter", { exact: true }).click();
    await page.keyboard.press("Meta+f");
    await page.getByLabel("Find in chat", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed phone size with its clicks and place, and find in page with its keys");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
