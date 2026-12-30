const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54813, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    for (const colorScheme of ["dark", "light"]) for (const viewport of [{ width: 720, height: 560 }, { width: 1200, height: 800 }]) {
      const page = await browser.newPage({ viewport, colorScheme });
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      const shot = async name => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Nothing is wider than the window");
        if (!process.env.ALTER_SHOTS) return;
        await page.waitForTimeout(250);
        await page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${colorScheme}-${viewport.width}.png` });
      };
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", () => `
          const squares = size => Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => (x * 7 + y * 13 + x * y) % 3 ? "0" : "1").join(""));
          window.calls = [];
          window.remote = { on: false, phones: [], awake: false, relays: ["https://one.example.com/", "https://two.example.com/"], pairing: null, app: { url: "", qr: squares(37) } };
          window.setRemote = next => { Object.assign(window.remote, next); window.emitHarness("alter://remote", null); };
          window.squares = squares;
          const CHATS =`).replace("log.push(cmd);", `
            log.push(cmd);
            if (cmd.startsWith("remote_") || cmd.startsWith("phone_")) window.calls.push([cmd, args]);
            if (cmd === "remote_state") return structuredClone(window.remote);
            if (cmd === "remote_add") { if (window.refuse) throw "Touch ID or your Mac password is needed for this. Nothing was changed."; window.setRemote({ pairing: { stage: "code", qr: squares(45), until: Date.now() + 118000 } }); return; }
            if (cmd === "remote_cancel") { window.setRemote({ pairing: null }); return; }
            if (cmd === "remote_confirm") { window.setRemote({ pairing: { stage: "checking", name: "Pixel 8" } }); return; }
            if (cmd === "remote_switch") { window.setRemote({ on: args.on }); return; }
            if (cmd === "remote_remove") { window.setRemote({ phones: window.remote.phones.filter(p => p.id !== args.phone) }); return; }
            if (cmd === "remote_keep_awake") { window.setRemote({ awake: args.on }); return; }`)
          .replace("const signins = new Map();", "window.emitHarness = emit; const signins = new Map();");
        await route.fulfill({ response, body });
      });
      const button = name => page.getByRole("button", { name, exact: true });
      const set = next => page.evaluate(next => window.setRemote(next), next);
      const last = cmd => page.evaluate(cmd => window.calls.filter(c => c[0] === cmd).at(-1)?.[1], cmd);
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await button("Settings").first().click();
      await button("Remote control").click();
      await button("Set up my phone").waitFor();
      await shot("1-start");
      await button("Set up my phone").click();
      await page.getByText("Step 1 of 3").waitFor();
      await shot("2-get-the-app");
      await page.evaluate(() => { window.refuse = true; });
      await button("The app is on my phone").click();
      await page.getByRole("alert").getByText(/Touch ID or your Mac password/).waitFor();
      assert.ok(await page.getByRole("alert").evaluate(el => { const { top, bottom } = el.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight + 1; }));
      await page.evaluate(() => { window.refuse = false; });
      await button("The app is on my phone").click();
      await page.getByText("Step 2 of 3").waitFor();
      assert.equal(await page.getByText(/Touch ID or your Mac password/).count(), 0);
      await shot("3-scan");
      await set({ pairing: { stage: "number", name: "Pixel 8", until: Date.now() + 115000 } });
      const digits = page.getByRole("textbox", { name: "The 6 digits on your phone" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "The 6 digits on your phone");
      await digits.fill("12 34a5");
      assert.equal(await digits.inputValue(), "12345");
      assert.ok(await button("Add this phone").isDisabled());
      await digits.fill("123456");
      await shot("4-number");
      await digits.press("Enter");
      assert.deepEqual(await last("remote_confirm"), { number: "123456" });
      await page.getByText("Confirm with Touch ID or your password").waitFor();
      await shot("5-confirm");
      const phones = [
        { id: "a", name: "Pixel 8", connected: true, seenAt: Date.now() - 60000, pairedAt: 1 },
        { id: "b", name: "An old phone with a very long name", connected: false, seenAt: Date.now() - 3 * 86400000, pairedAt: 1 },
      ];
      await set({ on: true, phones: phones.slice(0, 1), pairing: { stage: "done", name: "Pixel 8" } });
      await page.getByText("Pixel 8 is ready").waitFor();
      await shot("6-done");
      await button("Done").click();
      await set({ phones });
      await page.getByText("Connected now").waitFor();
      assert.equal(await page.getByText(/^Added /).count(), 2);
      await shot("7-phones");
      await set({ connecting: true });
      await page.getByText("Connecting…").waitFor();
      await set({ connecting: false, offline: true });
      await page.getByText("your Mac has no internet right now").waitFor();
      await set({ offline: false });
      await page.getByRole("switch", { name: "Keep this Mac awake" }).click();
      assert.deepEqual(await last("remote_keep_awake"), { on: true });
      await page.getByRole("switch", { name: "Ask before each step when I write from the phone" }).click();
      await page.getByText("My phone cannot connect").click();
      await page.getByText("Use other connection servers").click();
      await page.getByRole("textbox", { name: "Connection servers" }).scrollIntoViewIfNeeded();
      await shot("8-help");
      await button("Remove Pixel 8").click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
      await page.getByText("Connected now").waitFor({ state: "detached" });
      assert.deepEqual(await last("remote_remove"), { phone: "a" });
      await button("Add another phone").click();
      await button("The app is on my phone").click();
      await set({ pairing: { stage: "failed", code: "wrong_number" } });
      await page.getByText("The number did not match.").waitFor();
      await shot("9-failed");
      await button("Cancel").click();
      await set({ broken: "phones is not valid", file: "/Users/example/remote.json", phones: [] });
      await button("Start over").waitFor();
      await shot("10-broken");
      await set({ broken: undefined, phones });
      await page.keyboard.press("Escape");
      await page.getByText("Pixel 8 is using Alter now.").waitFor();
      await shot("11-line");
      await button("Turn off").click();
      assert.deepEqual(await last("remote_switch"), { on: false });
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("ok");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
