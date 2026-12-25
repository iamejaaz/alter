const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54412, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_LIGHT ? "light" : "dark";
    const page = await browser.newPage({ viewport: { width: 1060, height: 860 }, colorScheme: theme });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        if (!localStorage.getItem("alter.skillsSeeded")) localStorage.setItem("alter.skillsSeeded", "1");
        if (!localStorage.getItem("alter.skills")) localStorage.setItem("alter.skills", JSON.stringify([
          { id: "notes", name: "Daily notes", description: "Write the daily notes", instructions: "Keep it short" },
          { id: "plain", name: "Plain words", description: "Write simply", instructions: "Use plain words" },
        ]));
        window.bodies = [];
        window.off = [];
        window.shared = [];
        const found = [["demo-video", "Record a short product video"], ["review-notes", "Turn a review into notes"], ["ship-it", "Prepare a release"]]
          .map(([name, description]) => ({ name, description, project: false, file: "/Users/example/.claude/skills/" + name + "/SKILL.md" }));
        window.__HARNESS_SKILLS__ = found;
        const CHATS =`).replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "installed_skills") return found;
          if (cmd === "stream_chat") window.bodies.push(JSON.parse(args.body));
          if (cmd === "set_skills_off") window.off.push(args.names);
          if (cmd === "bridge_set_skills") window.shared.push(args.skills.map(s => s.name));`);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    const toggle = name => page.getByRole("switch", { name: "Use " + name });
    const last = name => page.evaluate(n => window[n].at(-1), name);
    const openSkills = async () => { await button("Settings").first().click(); await button("Skills").click(); };
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await box.waitFor();
    await openSkills();
    await toggle("Daily notes").click();
    assert.equal(await toggle("Daily notes").getAttribute("aria-checked"), "false");
    await button("Skills on this computer · 3").click();
    await toggle("ship-it").click();
    await button("Skills on this computer · 3, 1 off").waitFor();
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/skills-off-${theme}.png` });
    assert.deepEqual(await last("off"), ["ship-it"]);
    assert.deepEqual(await last("shared"), ["Plain words"]);
    await page.reload();
    await box.waitFor();
    assert.deepEqual(await last("off"), ["ship-it"]);
    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    await box.fill("/");
    await page.getByText("/plain-words", { exact: true }).waitFor();
    await page.getByText("/demo-video", { exact: true }).waitFor();
    assert.equal(await page.getByText("/daily-notes", { exact: true }).count(), 0);
    assert.equal(await page.getByText("/ship-it", { exact: true }).count(), 0);
    await box.fill("/daily-notes for today");
    await box.press("Enter");
    await page.getByText("No command called /daily-notes", { exact: false }).waitFor();
    await box.fill("Hello there");
    await box.press("Enter");
    await page.waitForFunction(() => window.bodies.length);
    const system = await page.evaluate(() => window.bodies[0].messages[0].content);
    for (const on of ["Plain words", "demo-video", "review-notes"]) assert.ok(system.includes(on), on);
    for (const off of ["Daily notes", "ship-it"]) assert.ok(!system.includes(off), off);
    await openSkills();
    await button("Skills on this computer · 3, 1 off").click();
    await toggle("ship-it").click();
    await toggle("Daily notes").click();
    assert.deepEqual(await last("off"), []);
    assert.deepEqual(await last("shared"), ["Daily notes", "Plain words"]);
    assert.deepEqual(errors, []);
    console.log("Passed switching off one saved skill and one skill found on this computer, for menus, prompts and after a restart.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
