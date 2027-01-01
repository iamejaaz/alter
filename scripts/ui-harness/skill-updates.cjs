const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54871, host: "127.0.0.1", hmr: false }, logLevel: "error",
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
          ...["ship-it", "demo-video"].map(name => ({ id: name.split("-")[0], name, description: "Old words", instructions: "This skill's folder: /Users/example/.claude/skills/" + name + "\\n\\nOld steps" })),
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
          if (cmd === "read_file" && /skills.(ship-it|demo-video).SKILL.md$/.test(args.path)) { const name = args.path.split("/").at(-2); return "---\\nname: " + name + "\\ndescription: New words\\n---\\nNew " + name + " steps\\n"; }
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
    const settings = page.getByRole("button", { name: /^Settings/ });
    await page.getByRole("button", { name: "Settings, 2 skill updates", exact: true }).waitFor();
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/skill-dot-${theme}.png` });
    await settings.first().click();
    await page.getByText("2 skills have a newer version", { exact: true }).waitFor();
    await page.getByRole("img", { name: "2 to update" }).waitFor();
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/skill-updates-${theme}.png` });
    assert.equal(await page.getByRole("button", { name: "Settings, 2 skill updates", exact: true }).count(), 0);
    await button("Update ship-it").click();
    await page.getByText("1 skill has a newer version", { exact: true }).waitFor();
    await button("Update").click();
    await page.getByText("a newer version", { exact: false }).waitFor({ state: "detached" });
    const saved = () => page.evaluate(() => Object.fromEntries(JSON.parse(localStorage.getItem("alter.skills")).map(s => [s.id, s])));
    assert.match((await saved()).ship.instructions, /^This skill's folder: .*ship-it\n\nNew ship-it steps$/);
    assert.equal((await saved()).notes.instructions, "Keep it short");
    await page.getByRole("button", { name: /^ship-it/ }).first().click();
    await page.getByLabel("Instructions", { exact: true }).fill("This skill's folder: /Users/example/.claude/skills/ship-it\n\nMy own steps");
    await button("Save changes").click();
    await page.getByText("You changed this copy. Update replaces your changes.", { exact: true }).waitFor();
    assert.equal(await page.getByText("a newer version", { exact: false }).count(), 0);
    await page.reload();
    await box.waitFor();
    await settings.first().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole("button", { name: "Settings", exact: true }).count(), 1);
    assert.deepEqual(errors, []);
    console.log("Passed the daily skill check: dot, one update, all updates, and an edited copy that is left alone.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
