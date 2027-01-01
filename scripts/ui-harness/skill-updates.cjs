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
          { id: "download", name: "download", description: "", instructions: "This skill's folder: /Users/example/Downloads\\n\\nDownloaded steps" },
          { id: "plain", name: "Plain words", description: "Write simply", instructions: "Use plain words" },
        ]));
        if (localStorage.getItem("onClaude")) Object.assign(window.__HARNESS_CHATS__[0], { connectionId: "conn-cc", model: "claude-code", mode: "auto" });
        window.bodies = [];
        window.off = [];
        window.shared = [];
        const found = [["demo-video", "Record a short product video"], ["review-notes", "Turn a review into notes"], ["ship-it", "Prepare a release"]]
          .map(([name, description]) => ({ name, description, project: false, file: "/Users/example/.claude/skills/" + name + "/SKILL.md" }));
        window.__HARNESS_SKILLS__ = found;
        const CHATS =`).replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "installed_skills") return found;
          if (cmd === "plugin:path|resolve_directory") return "/Users/example";
          if (cmd === "plugin:path|join") return args.paths.join("/");
          if (cmd === "read_file" && /skills.(ship-it|demo-video).SKILL.md$/.test(args.path)) { const name = args.path.split("/").at(-2); return "---\\nname: " + name + "\\ndescription: New words\\n---\\n" + (window.steps || "New") + " " + name + " steps\\n"; }
          if (cmd === "read_file" && args.path === "/Users/example/Downloads/SKILL.md") return "---\\nname: something-else\\n---\\nOther steps";
          if (cmd === "claude_code") (window.turns ??= []).push(args.prompt);
          if (cmd === "stream_chat") window.bodies.push(JSON.parse(args.body));
          if (cmd === "set_skills_off") window.off.push(args.names);
          if (cmd === "bridge_set_skills") window.shared.push(args.skills.map(s => s.name));`);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    const toggle = name => page.getByRole("switch", { name: "Use " + name });
    const last = name => page.evaluate(n => window[n].at(-1), name);
    const openSkills = async () => { await button("Settings").first().click(); await page.getByRole("button", { name: /^Skills( \d+ to update)?$/ }).click(); };
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await box.waitFor();
    const settings = page.getByRole("button", { name: /^Settings/ }).first();
    const saved = () => page.evaluate(() => Object.fromEntries(JSON.parse(localStorage.getItem("alter.skills")).map(s => [s.id, s])));
    const edit = async text => {
      await page.getByRole("button", { name: /^ship-it/ }).first().click();
      await page.getByLabel("Instructions", { exact: true }).fill(text);
      await button("Save changes").click();
    };
    await button("Settings, 2 skill updates").waitFor();
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/skill-dot-${theme}.png` });
    await settings.click();
    await page.getByText("2 skills differ from the original", { exact: true }).waitFor();
    await page.getByRole("img", { name: "2 to update" }).waitFor();
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/skill-updates-${theme}.png` });
    assert.equal(await button("Settings, 2 skill updates").count(), 0);
    await page.getByRole("button", { name: /^ship-it/ }).first().click();
    await button("Save changes").click();
    await page.getByText("The original changed, and you changed this copy. Update replaces your changes.", { exact: true }).waitFor();
    await page.getByText("1 skill differs from the original", { exact: true }).waitFor();
    await button("Update ship-it").click();
    await button("Update").last().click();
    await page.getByText("Updated 1 skill.", { exact: true }).waitFor();
    await page.evaluate(() => { window.steps = "Newer"; });
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await page.getByRole("button", { name: /^Skills( \d+ to update)?$/ }).click();
    await page.getByText("2 skills differ from the original", { exact: true }).waitFor();
    await button("Update all").click();
    await button("Cancel").click();
    assert.match((await saved()).ship.instructions, /New ship-it steps$/);
    await button("Update all").click();
    await button("Update").last().click();
    await page.getByText("Updated 2 skills.", { exact: true }).waitFor();
    await button("Update all").waitFor({ state: "detached" });
    assert.match((await saved()).ship.instructions, /^This skill's folder: .*ship-it\n\nNewer ship-it steps$/);
    assert.match((await saved()).ship.source.file, /ship-it.SKILL\.md$/);
    assert.equal((await saved()).notes.instructions, "Keep it short");
    await page.evaluate(() => { window.steps = "Newest"; });
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await page.getByRole("button", { name: /^Skills( \d+ to update)?$/ }).click();
    await page.getByText("2 skills differ from the original", { exact: true }).waitFor();
    await button("Update ship-it").click();
    await page.getByText("1 skill differs from the original", { exact: true }).waitFor();
    assert.match((await saved()).ship.instructions, /Newest ship-it steps$/);
    await edit("This skill's folder: /Users/example/.claude/skills/ship-it\n\nMy own steps");
    await page.waitForTimeout(300);
    assert.equal(await button("Update ship-it").count(), 0);
    await page.evaluate(() => { window.steps = "Later"; });
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await page.getByRole("button", { name: /^Skills( \d+ to update)?$/ }).click();
    await page.getByText("The original changed, and you changed this copy. Update replaces your changes.", { exact: true }).waitFor();
    await page.getByText("1 skill differs from the original", { exact: true }).waitFor();
    await button("Update ship-it").click();
    await button("Cancel").click();
    assert.match((await saved()).ship.instructions, /My own steps$/);
    await button("Update ship-it").click();
    await button("Update").last().click();
    await page.getByText("Updated 1 skill.", { exact: true }).waitFor();
    assert.match((await saved()).ship.instructions, /Later ship-it steps$/);
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await page.getByRole("button", { name: /^Skills( \d+ to update)?$/ }).click();
    await page.waitForTimeout(300);
    assert.equal(await button("Update download").count(), 0);
    await page.evaluate(() => localStorage.setItem("onClaude", "1"));
    await page.reload();
    await box.waitFor();
    for (const [command, wanted] of [["/ship-it the release", /Use the "ship-it" skill\. Load it with the Skill tool first[\s\S]*Request: the release/], ["/plain-words this", /Use plain words[\s\S]*Request: this/]]) {
      await box.fill(command);
      await box.press("Escape");
      await box.press("Enter");
      await page.waitForFunction(text => window.turns?.some(t => t.includes(text)), command.split(" ").slice(1).join(" "));
      const prompt = await last("turns");
      assert.match(prompt, wanted);
      assert.ok(!prompt.includes("ship-it steps"));
      await button("Send message").waitFor();
    }
    assert.deepEqual(errors, []);
    console.log("Passed the daily skill check: dot, one update, all updates, edited copies and a different skill in the same place.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
