const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52951, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const sidebar = page.getByLabel("Chat sidebar");
    const first = sidebar.getByText("Fix the login redirect", { exact: true });
    const messages = [
      {role:"user", content:"How did the build tests go?"},
      {role:"assistant", content:"I’m comparing the build times now. I’ll check the output against the previous run."},
      {role:"tool", content:"▸ Bash: npm run build"},
      {role:"assistant", content:[
        "The build finished in **54 seconds**. All three checks passed, and the output matched the previous run.",
        "## What changed",
        "- Cached the translation files.\n- Skipped unchanged assets.\n  - This includes icons and images.\n- Kept the original fallback.",
        "Run `npm run build` again to check the cache.",
        "```js\nconst result = await build();\nconsole.log(result);\n```",
        "> These numbers are for a local build.",
        "| Change | Case | develop | After | Cut |\n|---|---|---|---|---|\n| Save the app marker after the build instead of before | Second build right after a fresh one | 40.6 s | 5.7 s | 86% |\n| A Python-only change no longer rebuilds both frontends | `bench update` with only Python changes | 14.6 s | 1.7 s | 88% |",
        "See [the full report](https://example.com) for details."
      ].join("\n\n")},
      {role:"user", content:"Can you compare " + "verylongfilename".repeat(7) + " as well?"}
    ].map((m,i)=>({...m,createdAt:Date.now()+i*1000}));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", "window.__HARNESS_CHATS__[0].messages="+JSON.stringify(messages)+";const CHATS =");
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await first.click();
    await page.getByText("What changed", {exact:true}).waitFor();
    for (const [width,height,scale] of [[1300,1050,16],[720,560,20]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "px"; }, scale);
      await page.waitForTimeout(400);
      const stats = await page.evaluate(() => {
        const messages = [...document.querySelectorAll("[data-chat-message]")];
        const prose = document.querySelectorAll(".prose-alter")[1];
        const rect = e => e.getBoundingClientRect();
        const gap = (a,b) => rect(b).top - rect(a).bottom;
        const style = getComputedStyle(prose.querySelector("p"));
        return {
          font:parseFloat(style.fontSize), line:parseFloat(style.lineHeight),
          headerGap:gap(prose.firstElementChild,prose.querySelector("h2")),
          firstGap:gap(messages[0].firstElementChild.firstElementChild,messages[1].querySelector("p")),
          overflow: messages.some(m=>m.scrollWidth>m.clientWidth+1),
        };
      });
      console.log(width, stats);
      assert.equal(stats.overflow,false);
      assert.equal(stats.font,scale * 0.9375);
      assert.equal(stats.line,scale * 1.3125);
      assert.equal(stats.headerGap,scale * 1.25);
      assert.equal(stats.firstGap,scale * 1.75);
      const table = page.locator(".prose-alter table").first();
      const wrapped = await table.locator("th, td.measurement").evaluateAll(cells => cells.map(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect().height > parseFloat(getComputedStyle(cell).lineHeight) + 1;
      }));
      assert.deepEqual(wrapped, Array(11).fill(false));
      if (process.env.ALTER_READING_SHOTS) await table.screenshot({path:process.env.ALTER_READING_SHOTS+"/table"+width+".png"});
      const reply = page.locator("[data-chat-message=assistant]").first();
      await reply.scrollIntoViewIfNeeded();
      const before = await reply.boundingBox();
      await reply.hover();
      assert.deepEqual(await reply.boundingBox(),before);
      assert.equal(await page.locator("[data-chat-message=assistant]").count(),2);
      if (process.env.ALTER_READING_SHOTS) await page.screenshot({path:process.env.ALTER_READING_SHOTS+"/"+width+".png"});
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await server.close();
  }
})();
