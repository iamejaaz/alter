const { webkit, chromium } = require("playwright-core");
const assert = require("node:assert/strict");

const chart = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 300" font-size="14">
  <title>Orders by month</title>
  <text x="40" y="28" fill="currentColor" font-size="16" font-weight="600">Orders by month</text>
  <path d="M40 250H670" stroke="currentColor" stroke-opacity=".4"/>
  ${[90, 130, 110, 170, 150, 190].map((h, i) => `<rect x="${60 + i * 100}" y="${250 - h}" width="60" height="${h}" rx="4" fill="#5b8def"/><text x="${90 + i * 100}" y="272" text-anchor="middle" fill="currentColor">${["Jan", "Feb", "Mar", "Apr", "May", "Jun"][i]}</text><text x="${90 + i * 100}" y="${242 - h}" text-anchor="middle" fill="currentColor">${h}</text>`).join("\n  ")}
</svg>`;
const plain = `<svg width="260" height="80"><rect x="5" y="5" width="110" height="60" fill="none" stroke="black"/><text x="20" y="40">Browser</text><path d="M115 35h40" stroke="black"/><rect x="155" y="5" width="100" height="60" fill="none" stroke="black"/><text x="175" y="40">Server</text></svg>`;
const active = `<svg viewBox="0 0 100 50"><script>window.top.hacked = 1; fetch("https://example.com/steal")</script><image href="https://example.com/track.png" width="10" height="10"/><rect width="100" height="50" fill="#5b8def" onload="window.top.hacked = 2"/></svg>`;
const bomb = `<svg viewBox="0 0 9 9"><defs><g id="u0"><rect width="1" height="1"/></g>${[1, 2, 3, 4, 5, 6, 7, 8].map(n => `<g id="u${n}">${`<use href="#u${n - 1}"/>`.repeat(10)}</g>`).join("")}</defs><use href="#u8"/></svg>`;
const nested = `<svg viewBox="0 0 99 99"><defs><marker id="m0"><path d="M0 0L9 9"/></marker>${[1, 2, 3, 4, 5, 6, 7, 8].map(n => `<marker id="m${n}">${`<path d="M0 0L5 5 9 9" marker-end="url(#m${n - 1})"/>`.repeat(10)}</marker>`).join("")}</defs><path d="M0 0L9 9" marker-end="url(#m8)"/></svg>`;
const rough = `<svg id="map" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><title>Rough\ud83d</title><!-- -- parts -- --><defs><g id="dot"><circle cx="20" cy="20" r="9" inkscape:label="dot"/></g></defs><use href="#dot"/><text x="40" y="25">A\u0001B\ud83d</text></svg>`;
const away = "http://asset.localhost/a.png";
const pictures = `<img src="${away}" alt="Away"><img src="${away.replace("//", "\\\\")}"><img srcset="${away} 1x"><picture><source srcset="${away}"><img></picture><table background="${away}"><tr><td>x</td></tr></table><video src="${away}" poster="${away}"></video><audio src="${away}"></audio><img alt="Dot" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`;
const fence = code => "```svg\n" + code + "\n```";

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54741, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    for (const engine of [webkit, chromium]) {
      browser = await engine.launch();
      const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, colorScheme: "dark" });
      page.setDefaultTimeout(8000);
      const errors = [], asked = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("request", r => { if (/example\.com|asset\.localhost/.test(r.url()) && !r.url().startsWith("data:")) asked.push(r.url()); });
      const messages = [
        { role: "user", content: "Show the orders" },
        { role: "assistant", content: `Orders grew.\n\n${fence(chart)}\n\nAnd the parts:\n\n${fence(plain)}\n\n${fence(rough)}` },
        { role: "user", content: "More" },
        { role: "assistant", content: `${fence(active)}\n\n${fence(bomb)}\n\n${fence(nested)}\n\n${fence('<svg viewBox="0 0 10 10"><rect width="4"')}\n\n\`\`\`mermaid\ngraph TD\n\`\`\`\n\n${pictures}` },
      ];
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          window.__HARNESS_CHATS__[0].messages = ${JSON.stringify(messages)};
          const CHATS =`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0]);
      await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
      const picture = page.getByRole("img", { name: "Orders by month" });
      await picture.waitFor();
      assert.equal(await picture.count(), 1);
      await page.waitForFunction(() => [...document.querySelectorAll(".drawing img")].every(img => img.complete && img.naturalWidth));
      const box = await picture.boundingBox();
      assert.ok(Math.abs(box.width / box.height - 7 / 3) < 0.05 && box.width > 500, JSON.stringify(box));
      assert.equal(await page.locator(".drawing").count(), 4);
      assert.equal(await page.getByRole("link", { name: "Away", exact: true }).count(), 1);
      assert.deepEqual(await page.locator(".md-block > img, .md-block p img").evaluateAll(all => all.map(img => img.alt)), ["Dot"]);
      assert.deepEqual(await page.locator(".code-box:visible").evaluateAll(all => all.map(el => el.innerText.split("\n")[0])), ["svg", "svg", "svg", "mermaid"]);
      const ink = () => picture.evaluate(img => {
        const c = document.createElement("canvas");
        c.width = 700; c.height = 300;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 700, 300);
        const data = g.getImageData(40, 10, 140, 22).data;
        let sum = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200) { sum += data[i]; n++; }
        return sum / n;
      });
      assert.ok(await ink() > 200, "Light text on the dark theme");
      await picture.scrollIntoViewIfNeeded();
      if (process.env.ALTER_SHOTS && engine === webkit) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/drawing-dark.png` });
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
      assert.ok(await ink() < 60, "Dark text on the light theme");
      if (process.env.ALTER_SHOTS && engine === webkit) {
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${process.env.ALTER_SHOTS}/drawing-light.png` });
      }
      const code = page.getByRole("button", { name: "Show code", exact: true });
      await code.first().click();
      await page.locator(".drawing .code-box:visible").getByText("Orders by month").first().waitFor();
      await page.getByRole("button", { name: "Hide code", exact: true }).click();
      assert.equal(await page.locator(".drawing .code-box:visible").count(), 0);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+f" : "Control+f");
      await page.getByLabel("Find in chat", { exact: true }).fill("5b8def");
      await page.locator(".drawing .code-box:visible").first().waitFor();
      assert.equal(await page.evaluate(() => window.hacked), undefined);
      assert.deepEqual(asked, []);
      assert.deepEqual(errors, []);
      await browser.close();
    }
    console.log("Passed drawings in both themes, their code, search, and drawings that must stay still or stay code");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
