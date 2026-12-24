const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53317, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 720, height: 560 } });
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const gh = (path, text = path) => `[${text}](https://github.com/${path})`;
    const filler = Array.from({ length: 14 }, (_, i) => "Line " + i).join("\n\n");
    const messages = [
      { role: "user", content: "What is open?" },
      { role: "assistant", content: [
        "Top " + gh("sample/app/pull/49916", "#49916") + " and again " + gh("sample/app/pull/49916/files", "the same one"),
        filler,
        "See " + gh("sample/app/issues/7", "issue 7") + ", " + gh("sample/app/pull/8", "merged") + ", " + gh("sample/private/pull/9", "private") + ", "
          + gh("sample/app", "the repo") + ", [lookalike](https://github.com.example.com/a/b/pull/1), [report](https://example.com/a/long/report?week=12).",
      ].join("\n\n") },
    ];
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].messages = ${JSON.stringify(messages)};
        window.__HARNESS_LINKS__ = { "sample/app#8": { state: "MERGED", title: "<img src=x onerror=window.ran=1> <b>bold</b>" } };
        window.asked = [];
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "link_preview") {
            window.asked.push(args.repo + "#" + args.number);
            await new Promise(resolve => setTimeout(resolve, 400));
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const sidebar = page.getByLabel("Chat sidebar");
    if (await sidebar.isHidden()) await page.getByRole("button", { name: "Work", exact: true }).click();
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    const link = name => page.locator(".prose-alter").getByRole("link", { name, exact: true });
    const card = page.getByRole("tooltip");
    const asked = () => page.evaluate(() => window.asked);
    const away = async () => {
      await page.mouse.move(400, 20);
      await card.waitFor({ state: "detached" });
    };
    const clear = async name => {
      const a = await link(name).boundingBox();
      const b = await card.boundingBox();
      assert(b.x >= 0 && b.y >= 0 && b.x + b.width <= 720 && b.y + b.height <= 560, JSON.stringify(b));
      assert(b.y >= a.y + a.height || b.y + b.height <= a.y, JSON.stringify([a, b]));
    };
    await link("issue 7").waitFor();
    assert.deepEqual(await asked(), []);

    await link("issue 7").hover();
    await page.waitForTimeout(100);
    assert.equal(await card.count(), 0);
    await card.waitFor();
    assert.match(await card.innerText(), /sample\/app #7\s+Loading/);
    await clear("issue 7");
    await card.getByText("Open", { exact: true }).waitFor();
    assert.match(await card.innerText(), /Opened 3 days ago by sample-author/);
    assert.doesNotMatch(await card.innerText(), /CI|\+/);
    await clear("issue 7");
    assert.equal(await link("issue 7").getAttribute("aria-describedby"), await card.getAttribute("id"));
    await card.hover();
    await page.waitForTimeout(500);
    assert.equal(await card.count(), 1);
    await away();
    assert.equal(await link("issue 7").getAttribute("aria-describedby"), null);

    await link("merged").hover();
    await card.getByText("Merged", { exact: true }).waitFor();
    assert.match(await card.innerText(), /<img src=x onerror=window.ran=1> <b>bold<\/b>/);
    assert.equal(await card.locator("img, b").count(), 0);
    assert.equal(await page.evaluate(() => window.ran), undefined);
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });

    await link("private").hover();
    await card.getByText("Could not load this from GitHub.").waitFor();
    await clear("private");
    await away();

    const before = (await asked()).length;
    for (const name of ["the repo", "lookalike", "report"]) {
      await link(name).hover();
      await page.waitForTimeout(450);
      assert.equal(await card.count(), 0, name);
    }
    assert.equal(await link("report").getAttribute("title"), "https://example.com/a/long/report?week=12");
    assert.equal((await asked()).length, before);

    await link("#49916").scrollIntoViewIfNeeded();
    await page.mouse.move(400, 20);
    await link("#49916").hover();
    await card.getByText("CI passing").waitFor();
    assert.match(await card.innerText(), /\+36[\s\S]*−4/);
    await clear("#49916");
    if (process.env.ALTER_LINK_SHOT) await page.screenshot({ path: process.env.ALTER_LINK_SHOT });
    await page.locator(".chat-flow").evaluate(el => { el.parentElement.scrollTop += 40; });
    await card.waitFor({ state: "detached" });
    await page.mouse.move(400, 20);
    await page.keyboard.press("Tab");
    await link("the same one").focus();
    await card.getByText("CI passing").waitFor();
    assert.equal((await asked()).filter(key => key === "sample/app#49916").length, 1);
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    console.log("GitHub link cards, one request per link, plain text, placement, keyboard and other links passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
