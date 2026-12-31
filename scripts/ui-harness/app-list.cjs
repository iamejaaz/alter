const { chromium, webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

const claude = { id: "cc", name: "Claude Code", baseUrl: "claude-code://local", apiKey: "", model: "claude-code" };
const codex = { id: "cx", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" };
const own = { id: "ap", name: "Claude Code (Alter profile)", baseUrl: "claude-code://local", apiKey: "", model: "claude-code", alterProfile: true };
const api = { id: "api", name: "Example API", baseUrl: "https://api.example.com/v1", apiKey: "sk-harness", model: "example-model" };
const terminal = { agent: "claude", alterProfile: false };
const codexLogin = { agent: "codex", alterProfile: false };
const notion = { notion: { type: "http", url: "https://mcp.notion.com/mcp" } };
const shots = process.env.ALTER_APPS_SHOTS;

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53097, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    const errors = [];
    const open = async ({ connections = [claude, api], connectors = [], viewport = { width: 1100, height: 800 }, missing = false, scheme = "dark", saved = {} } = {}) => {
      const context = await browser.newContext({ viewport, colorScheme: scheme });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/@harness/boot.js", async (route) => {
        const response = await route.fetch();
        const settings = { mode: "auto", connections, connectors, activeConnectionId: connections[0].id, baseUrl: connections[0].baseUrl, apiKey: connections[0].apiKey, model: connections[0].model };
        const body = (await response.text())
          .replace("const LS =", `window.__HARNESS_CHATS__=[];Object.assign(window.__HARNESS_LS__, ${JSON.stringify({ "alter.settings": JSON.stringify(settings), "alter.theme": scheme, ...saved })});window.__HARNESS_SIGNIN__={delay:0};window.sent=[];window.__HARNESS_REPLAY__={claude_code:[[[10,JSON.stringify({type:"result",session_id:"s",result:"Done"})]]]};const LS =`)
          .replace("log.push(cmd);", 'log.push(cmd); if (cmd === "claude_code") window.sent.push(args.mcp);')
          .replace("installed: true", `installed: ${!missing}`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0]);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const ui = {
        page, button,
        settings: async () => {
          await button("Settings").click();
          await button("Connectors").click();
          await page.getByText("Apps", { exact: true }).waitFor();
        },
        confirm: (name) => page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click(),
        see: (text, n = 0) => page.getByRole("status").getByText(text, { exact: true }).nth(n).waitFor(),
        end: (app, login, approved) => page.evaluate(([a, l, ok]) => window.__HARNESS_SIGNIN__.end(a, l, ok), [app, login, approved]),
        calls: (cmd) => page.evaluate((c) => window.__HARNESS_SIGNIN__.calls.filter((x) => x.cmd === c), cmd),
        connectors: () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")).connectors ?? []),
        shot: async (name) => shots && page.screenshot({ path: path.join(shots, `${name}.png`), animations: "disabled" }),
        fits: async () => {
          const wide = await page.getByRole("region", { name: "Settings" }).evaluate((el) =>
            [el, ...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).length);
          assert.equal(wide, 0, "content passes the right edge");
        },
        close: () => context.close(),
      };
      return ui;
    };

    for (const engine of [webkit, chromium]) {
      browser = await engine.launch();

      let ui = await open();
      await ui.settings();
      await ui.see("Not connected", 3);
      assert.equal((await ui.calls("app_signin_states")).length, 0, "unused apps are not contacted");
      await ui.shot(`${engine.name()}-1-start`);
      await ui.button("Connect, Notion").click();
      assert.match(await ui.page.getByRole("alertdialog").innerText(), /Connect Notion to Claude Code\?[\s\S]*read and change data in Notion[\s\S]*Auto mode/);
      await ui.shot(`${engine.name()}-2-confirm`);
      await ui.confirm("Cancel");
      assert.equal((await ui.calls("app_signin_start")).length, 0);
      await ui.button("Connect, Notion").click();
      await ui.confirm("Connect");
      await ui.see("Waiting for your browser");
      await ui.shot(`${engine.name()}-3-waiting`);
      assert.deepEqual(await ui.connectors(), []);
      await ui.button("Cancel, Notion").click();
      await ui.button("Connect, Notion").waitFor();
      assert.deepEqual(await ui.connectors(), []);

      await ui.button("Connect, Notion").click();
      await ui.confirm("Connect");
      await ui.see("Waiting for your browser");
      await ui.end("notion", terminal, false);
      await ui.page.getByRole("status").getByText(/not approved or did not finish/).waitFor();
      await ui.shot(`${engine.name()}-4-denied`);
      assert.deepEqual(await ui.connectors(), []);

      await ui.button("Try again, Notion").click();
      await ui.confirm("Connect");
      await ui.see("Waiting for your browser");
      await ui.button("Close settings").click();
      await ui.settings();
      await ui.see("Waiting for your browser");
      await ui.button("Close settings").click();
      await ui.end("notion", terminal, true);
      await ui.page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).connectors?.length === 1);
      const [added] = await ui.connectors();
      assert.deepEqual({ ...added, id: "" }, { id: "", name: "Notion", kind: "url", url: "https://mcp.notion.com/mcp", enabled: true });
      await ui.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
      const box = ui.page.getByLabel("Message Alter", { exact: true });
      await box.fill("Find my notes");
      await box.press("Enter");
      await ui.page.waitForFunction(() => window.sent.length === 1);
      const [start] = (await ui.calls("app_signin_start")).slice(-1);
      assert.deepEqual(start.mcp, notion);
      assert.deepEqual(start.login, terminal);
      assert.deepEqual((await ui.page.evaluate(() => window.sent[0])).notion, start.mcp.notion);
      await ui.settings();
      await ui.see("Connected");
      assert.equal(await ui.page.getByRole("switch", { name: "Notion", exact: true }).count(), 1);
      await ui.shot(`${engine.name()}-5-connected`);

      await ui.page.getByRole("switch", { name: "Agent browser", exact: true }).click();
      assert.equal((await ui.connectors()).length, 1, "a later settings change keeps the app");
      await ui.page.getByRole("switch", { name: "Notion", exact: true }).click();
      await ui.see("Connected, turned off");
      await ui.page.getByRole("switch", { name: "Notion", exact: true }).click();

      await ui.page.evaluate((l) => window.__HARNESS_SIGNIN__.set("notion", l, "signedOut"), terminal);
      await ui.button("General").click();
      await ui.button("Connectors").click();
      await ui.see("Signed out. Sign in again to use it.");
      await ui.shot(`${engine.name()}-6-again`);
      await ui.button("Sign in, Notion").click();
      await ui.see("Waiting for your browser");
      await ui.end("notion", terminal, true);
      await ui.see("Connected");
      assert.equal((await ui.connectors()).length, 1);

      await ui.button("Disconnect, Notion").click();
      assert.doesNotMatch(await ui.page.getByRole("alertdialog").innerText(), /Codex/);
      await ui.confirm("Disconnect");
      await ui.button("Disconnecting…").waitFor();
      await ui.button("Connect, Notion").waitFor();
      assert.deepEqual(await ui.connectors(), []);
      assert.deepEqual((await ui.calls("app_signin_out")).map((c) => [c.mcp, c.login]), [[notion, terminal]]);

      await ui.button("Connect, Notion").click();
      await ui.confirm("Connect");
      await ui.see("Waiting for your browser");
      await ui.end("notion", terminal, true);
      await ui.see("Connected");
      await ui.page.evaluate(() => { window.__HARNESS_SIGNIN__.stuck = true; });
      await ui.button("Disconnect, Notion").click();
      await ui.confirm("Disconnect");
      await ui.page.getByRole("alertdialog").getByText(/Could not sign out/).waitFor();
      await ui.shot(`${engine.name()}-7-stuck`);
      await ui.confirm("Cancel");
      await ui.button("Disconnect, Notion").waitFor();
      assert.equal((await ui.connectors()).length, 1);
      await ui.close();

      ui = await open({ connections: [claude, codex, own, api] });
      await ui.settings();
      await ui.shot(`${engine.name()}-8-agents`);
      await ui.button("Connect to Codex, Linear").click();
      await ui.confirm("Connect");
      await ui.button("Connect to Claude Code (Alter profile), Linear").click();
      await ui.confirm("Connect");
      await ui.see("Waiting for your browser", 1);
      await ui.end("linear", codexLogin, true);
      await ui.see("Connected");
      await ui.shot(`${engine.name()}-9-agents-mixed`);
      assert.equal((await ui.connectors()).length, 1);
      await ui.see("Not connected", 3);
      await ui.button("Disconnect, Linear").click();
      assert.match(await ui.page.getByRole("alertdialog").innerText(), /also remove Codex in the settings of Linear/);
      await ui.shot(`${engine.name()}-10-disconnect-codex`);
      await ui.confirm("Disconnect");
      await ui.button("Disconnecting…").waitFor();
      await ui.button("Disconnecting…").waitFor({ state: "hidden" });
      assert.deepEqual((await ui.calls("app_signin_out")).map((c) => c.login).sort((a, b) => a.agent < b.agent ? -1 : 1), [{ agent: "claude", alterProfile: true }, codexLogin]);
      await ui.close();

      for (const setup of [{ connections: [api] }, { missing: true }]) {
        ui = await open(setup);
        await ui.settings();
        await ui.page.getByText("Apps need Claude Code or Codex", { exact: true }).waitFor();
        assert.equal(await ui.page.getByRole("button", { name: /^(Connect,|Sign in)/ }).count(), 0);
        await ui.shot(`${engine.name()}-11-no-agent-${setup.missing ? "missing" : "api"}`);
        await ui.button("Open Connections").click();
        await ui.button("Add connection").waitFor();
        await ui.close();
      }

      const mine = [
        { id: "1", name: "my-notion", kind: "url", url: "https://mcp.notion.com/mcp/", enabled: true },
        { id: "2", name: "Linear", kind: "url", url: "https://mcp.linear.app/mcp", headers: "Authorization: Bearer example", enabled: true },
        { id: "3", name: "Supabase", kind: "command", command: "npx", args: "example", enabled: true },
      ];
      ui = await open({ connectors: mine });
      await ui.settings();
      await ui.button("Notion · my-notion").waitFor();
      await ui.page.getByText("Uses the headers you added.").waitFor();
      await ui.shot(`${engine.name()}-12-own`);
      await ui.button("Linear").waitFor();
      assert.equal(await ui.page.getByRole("switch", { name: "Linear", exact: true }).count(), 1);
      assert.equal(await ui.page.getByRole("switch", { name: "my-notion", exact: true }).count(), 0);
      await ui.button("Connect, Notion").click();
      await ui.confirm("Connect");
      await ui.end("my-notion", terminal, true);
      await ui.see("Connected");
      assert.deepEqual((await ui.calls("app_signin_start"))[0].mcp, { "my-notion": { type: "http", url: "https://mcp.notion.com/mcp/" } });
      await ui.button("Notion · my-notion").click();
      await ui.page.getByLabel("Name", { exact: true }).fill("work");
      await ui.button("Save changes").click();
      assert.match(await ui.page.getByRole("alertdialog").innerText(), /ends the sign in/);
      await ui.shot(`${engine.name()}-12-rename`);
      await ui.confirm("Cancel");
      assert.equal((await ui.connectors())[0].name, "my-notion");
      await ui.button("Save changes").click();
      await ui.confirm("Save");
      await ui.button("Notion · work").waitFor();
      await ui.see("Not connected");
      assert.deepEqual((await ui.calls("app_signin_out")).map((c) => Object.keys(c.mcp)), [["my-notion"]]);
      await ui.button("Connect, Notion").click();
      await ui.confirm("Connect");
      await ui.end("work", terminal, true);
      await ui.see("Connected");
      await ui.button("Connect, Supabase").click();
      await ui.confirm("Connect");
      await ui.end("supabase-2", terminal, true);
      await ui.see("Connected", 1);
      assert.deepEqual((await ui.connectors()).map((c) => c.name), ["work", "Linear", "Supabase", "Supabase 2"]);
      await ui.button("Notion · work").click();
      await ui.button("Delete").click();
      await ui.confirm("Disconnect");
      await ui.button("Connect, Notion").waitFor();
      assert.equal((await ui.calls("app_signin_out")).length, 2);
      await ui.close();

      ui = await open({ connectors: [{ ...mine[0], name: "Notion" }] });
      await ui.page.evaluate(() => { window.__HARNESS_SIGNIN__.down = true; });
      await ui.settings();
      await ui.page.getByRole("status").getByText(/did not answer/).waitFor();
      await ui.close();

      const known = { "alter.appSignins": JSON.stringify({ "notion|claude|false": { app: "notion", ...terminal, state: "error", message: "", before: true } }) };
      ui = await open({ connectors: [{ ...mine[0], name: "Notion" }], saved: known });
      await ui.page.evaluate((l) => { window.__HARNESS_SIGNIN__.down = true; window.__HARNESS_SIGNIN__.set("notion", l, "connected"); }, terminal);
      await ui.settings();
      await ui.page.getByRole("status").getByText(/did not answer/).waitFor();
      await ui.page.evaluate(() => { window.__HARNESS_SIGNIN__.down = false; });
      await ui.button("Try again, Notion").click();
      await ui.see("Connected");
      assert.equal((await ui.calls("app_signin_start")).length, 0, "a working sign in is checked, not replaced");
      await ui.close();

      ui = await open({ connections: [claude, codex] });
      await ui.page.evaluate(() => { window.__HARNESS_SIGNIN__.codex = [{ name: "linear", url: null }, { name: "notion", url: "https://mcp.notion.com/mcp" }]; });
      await ui.settings();
      await ui.button("Connect to Claude Code, Linear").click();
      await ui.confirm("Connect");
      await ui.end("linear-2", terminal, true);
      await ui.see("Connected");
      await ui.button("Connect to Codex, Notion").click();
      await ui.confirm("Connect");
      await ui.end("notion", codexLogin, true);
      await ui.see("Connected", 1);
      assert.deepEqual((await ui.connectors()).map((c) => c.name), ["Linear 2", "Notion"], "a name Codex uses for another server is not taken");
      await ui.close();

      for (const scheme of ["light", "dark"]) {
        ui = await open({ connections: [claude, codex, own], viewport: { width: 720, height: 560 }, scheme, saved: { "alter.textSize": "20" } });
        await ui.settings();
        const focus = async (name) => {
          for (let i = 0; i < 80; i++) {
            if (await ui.button(name).evaluate((el) => el === document.activeElement)) return;
            await ui.page.keyboard.press(engine === webkit ? "Alt+Tab" : "Tab");
          }
          assert.fail(`${name} is not reachable by keyboard`);
        };
        await focus("Connect to Codex, Notion");
        await ui.page.keyboard.press("Enter");
        await ui.page.getByRole("alertdialog").waitFor();
        await ui.fits();
        await ui.shot(`${engine.name()}-13-narrow-${scheme}-confirm`);
        await ui.page.keyboard.press("Enter");
        await ui.see("Waiting for your browser");
        assert.ok(await ui.button("Cancel, Notion, Codex").evaluate((el) => el === document.activeElement), "focus stays on the button");
        await ui.page.keyboard.press("Enter");
        await ui.button("Connect to Codex, Notion").waitFor();
        await ui.page.keyboard.press("Enter");
        await ui.page.getByRole("alertdialog").waitFor();
        await ui.page.keyboard.press("Enter");
        await ui.see("Waiting for your browser");
        await ui.end("notion", codexLogin, false);
        await ui.page.getByRole("status").getByText(/not approved/).waitFor();
        await ui.fits();
        await ui.shot(`${engine.name()}-14-narrow-${scheme}-denied`);
        await ui.page.keyboard.press("Enter");
        await ui.page.getByRole("alertdialog").waitFor();
        await ui.page.keyboard.press("Enter");
        await ui.see("Waiting for your browser");
        await ui.end("notion", codexLogin, true);
        await ui.see("Connected");
        await ui.fits();
        await ui.shot(`${engine.name()}-15-narrow-${scheme}-connected`);
        await focus("Disconnect, Notion");
        await ui.page.keyboard.press("Enter");
        await ui.page.getByRole("alertdialog").waitFor();
        await ui.page.keyboard.press("Enter");
        await ui.button("Disconnecting…").waitFor();
      await ui.button("Disconnecting…").waitFor({ state: "hidden" });
        await ui.page.waitForFunction(() => document.activeElement !== document.body);
        await ui.close();
      }
      await browser.close();
      browser = undefined;
      console.log(engine.name(), "app sign in, cancel, refusal, reopen, agents, own connectors, rename, check again, names Codex uses, keyboard and narrow window passed");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
