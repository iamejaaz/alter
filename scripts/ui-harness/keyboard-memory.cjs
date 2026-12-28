const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53087, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[1].messages.push(
          {role:"user",content:"Compare <TokenInside> using x < valueBetween > y"},
          {role:"user",content:"<HiddenSecret>",hidden:true},
          {role:"assistant",content:"<UnshownTag>Unrelated</UnshownTag>"}
        );
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const composer = page.getByLabel("Message Alter", { exact: true });
    await composer.fill("/usage");
    await page.getByText("See limits and reset times for this connection").waitFor();
    await composer.press("Shift+Tab");
    assert.equal(await composer.inputValue(), "/usage");
    assert.ok(await composer.evaluate(el => document.activeElement !== el));
    assert.equal(await page.getByRole("dialog").count(), 0);
    await composer.fill("");
    console.log("Passed #22 Shift+Tab preserves the slash command and moves focus");
    await button("Search chats").click();
    const found = page.getByRole("dialog", { name: "Search chats" });
    const search = found.getByRole("combobox");
    for (const q of ["tokeninside", "valueBetween", "<TokenInside>"]) {
      await search.fill(q);
      await found.getByText("Weekly report draft").waitFor();
      assert.match(await found.innerText(), /<TokenInside>|valueBetween/);
    }
    for (const q of ["HiddenSecret", "UnshownTag"]) {
      await search.fill(q);
      await found.getByText(`Search all commands for "${q}"`).waitFor();
    }
    await search.fill("valueBetween");
    await found.getByText("Weekly report draft").waitFor();
    await search.press("Enter");
    assert.equal(await page.getByRole("textbox", { name: "Find in chat" }).inputValue(), "valuebetween");
    await page.getByRole("textbox", { name: "Find in chat" }).press("Escape");
    console.log("Passed #23 search preserves typed brackets and hides hidden messages");
    await button("Settings").click();
    await button("Memory").click();
    const trigger = button("Start import");
    const dialog = page.getByRole("dialog", { name: "Import memory" });
    const paste = dialog.getByRole("textbox");
    const outside = page.getByPlaceholder("I prefer short answers");
    await outside.fill("Leave this field alone");
    await trigger.focus();
    await trigger.press("Enter");
    await paste.waitFor();
    await page.keyboard.type("- Sample memory alpha");
    assert.equal(await paste.inputValue(), "- Sample memory alpha");
    assert.equal(await outside.inputValue(), "Leave this field alone");
    for (const key of ["Tab","Shift+Tab"]) {
      for (let i = 0; i < 9; i++) {
        await page.keyboard.press(key);
        assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
      }
    }
    await page.keyboard.press("Escape");
    const question = page.getByRole("alertdialog");
    await question.waitFor();
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    assert.equal(await paste.inputValue(), "- Sample memory alpha");
    assert.ok(await paste.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Escape");
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    console.log("Passed #19 import focus, tab cycling, Escape and focus return");
    await trigger.press("Enter");
    await paste.fill("- Sample memory alpha\n- Sample memory beta");
    await dialog.getByRole("button", { name: "Leave this one out" }).first().click();
    await paste.fill("- Sample memory alpha\n- Sample memory gamma");
    await button("Add 1 memory").click();
    await dialog.waitFor({ state: "hidden" });
    const memories = page.locator('textarea[rows="1"]:visible:not([aria-label="Message Alter"])');
    assert.deepEqual(await memories.evaluateAll(els => els.map(el => el.value)), ["Sample memory gamma"]);
    console.log("Passed #16 omitted memories stay out of edited imports");
    const long = "Use plain language in all product reports. ".repeat(8).trim();
    await outside.fill(long);
    await button("Remember").click();
    const edit = memories.last();
    assert.equal(await edit.inputValue(), long);
    const height = el => [el.clientHeight, el.scrollHeight];
    const full = await edit.evaluate(height);
    assert.ok(full[0] > 40);
    for (const value of ["", "Sample memory gamma"]) {
      await edit.fill(value);
      await edit.press("Tab");
      assert.equal(await edit.inputValue(), long);
      assert.deepEqual(await edit.evaluate(height), full);
    }
    console.log("Passed #17 full memory restored after empty and duplicate edits");
    await page.setViewportSize({ width: 720, height: 560 });
    await page.waitForFunction(() => window.innerWidth === 720);
    await page.waitForFunction(() => {
      const memory = [...document.querySelectorAll('textarea')].find(el => el.value.startsWith("Use plain language"));
      return memory && memory.clientHeight >= memory.scrollHeight;
    });
    await trigger.click();
    await paste.fill("- Important unsaved draft");
    for (const shortcut of ["Meta+n", "Control+n", "Meta+k", "Control+k", "Meta+p", "Control+p"]) {
      await paste.press(shortcut);
      assert.ok(await dialog.isVisible());
      assert.equal(await page.getByRole("dialog").count(), 1);
      assert.equal(await paste.inputValue(), "- Important unsaved draft");
      assert.ok(await paste.evaluate(el => el === document.activeElement));
    }
    await button("Cancel").click();
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press("Meta+n");
    await composer.waitFor();
    assert.equal(await trigger.count(), 0);
    console.log("Passed memory resizing and preserving a draft across chat shortcuts");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
