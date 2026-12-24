const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52826, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const rail = page.getByRole("navigation", { name: "Workspace" });
    const sidebar = page.getByLabel("Chat sidebar");
    const box = page.getByLabel("Message Alter", { exact: true });
    const open = async (label) => {
      await button(label, rail).click();
      await page.getByRole("heading", { name: label === "Settings" ? "General" : label, exact: true }).waitFor();
      assert.equal(await button(label, rail).getAttribute("aria-current"), "page");
      for (const name of ["Back to workspace", "Routines", "Settings", "Search chats", "Command palette"]) {
        await button(name, rail).click({ trial: true });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
    };
    await page.route("**/@harness/boot.js", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connections.some(c => c.id === "fixture-codex")) settings.connections.push({id:"fixture-codex", name:"Codex", baseUrl:"codex://local", model:"codex", apiKey:""});
        window.__HARNESS_CHATS__[0].connectionId = "fixture-codex";
        window.__HARNESS_CHATS__[0].model = "codex";
        localStorage.setItem("alter.settings", JSON.stringify({...settings, reviewServerProfile: "fixture"}));
        window.__HARNESS_SKILLS__ = [{name:"frappe-pr-review",description:""},{name:"frappe-support-diagnosis",description:""}];
        localStorage.setItem("alter.routines", JSON.stringify([{id:"test",name:"Daily checks",enabled:false,lastRun:null,prompt:"Status",everyMinutes:60}]));
        localStorage.setItem("alter.runsWidth", "520");
        window.__HARNESS_CHATS__[0].messages[0].attachments = [{
          id: "sample-image", kind: "image", name: "sample.png",
          dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
        }];
        window.__HARNESS_CHATS__[1].unread = true;
        window.__HARNESS_CHATS__[1].title = "Complete MadaniERP Pull Request";
        window.__HARNESS_CHATS__[1].folder = "/projects/ERP v15 with a very long folder name for testing";
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (text) => {
          if (window.failCopy) throw new Error("Clipboard unavailable");
          window.copiedText = text;
        },
      } });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const draft = "Bro while you are fixing security, make sure that nothing should break.";
    const project = button("Demo", sidebar);
    const chat = sidebar.getByText("Fix the login redirect", { exact: true });
    await project.waitFor();
    const resize = async (pane, x, width) => {
      const grip = await pane.getByTitle("Drag to resize. Double-click to reset.", { exact: true }).boundingBox();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + 100);
      await page.mouse.down();
      await page.mouse.move(x, grip.y + 100);
      await page.mouse.up();
      await page.waitForFunction(([el, expected]) => el.offsetWidth === expected, [await pane.elementHandle(), width]);
      assert.equal((await pane.boundingBox()).width, width);
    };
    const left = (await sidebar.boundingBox()).x;
    const handle = sidebar.getByTitle("Drag to resize. Double-click to reset.", { exact: true });
    const list = await sidebar.locator("nav").boundingBox();
    assert.ok(list.x + list.width <= (await handle.boundingBox()).x);
    await handle.click();
    assert.equal(await page.evaluate(() => localStorage.getItem("alter.sidebarWidth")), null);
    assert.equal((await rail.boundingBox()).width, 40);
    assert.equal((await sidebar.boundingBox()).width, 272);
    await resize(sidebar, left + 180, 220);
    await resize(sidebar, left + 500, 440);
    await resize(sidebar, left + 330, 330);
    await page.reload({ timeout: 60000 });
    await project.waitFor();
    assert.equal((await sidebar.boundingBox()).width, 330);
    await resize(sidebar, left + 272, 272);
    const selectedConnection = id => page.waitForFunction(value => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId === value, id);
    await chat.click();
    await selectedConnection("fixture-codex");
    const work = page.getByRole("complementary", { name: "Work" });
    await button("Work").click();
    await work.waitFor();
    await resize(work, page.viewportSize().width - 380, 380);
    const workGrip = work.getByRole("separator", { name: "Resize work" });
    await page.setViewportSize({ width: 1440, height: 800 });
    await handle.press("End");
    await workGrip.press("End");
    for (const width of [1200, 1024, 720, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction(w => (document.querySelector(".chat-list").offsetWidth === 0) === (w < 1024), width);
      const main = await page.locator("main").boundingBox();
      assert.ok(main.width >= 360);
      assert.ok(await button("Send message").evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }));
    }
    assert.equal((await sidebar.boundingBox()).width, 440);
    assert.equal((await work.boundingBox()).width, 480);
    await handle.press("Enter");
    await workGrip.press("Enter");
    assert.equal((await sidebar.boundingBox()).width, 272);
    assert.equal((await work.boundingBox()).width, 320);
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.keyboard.press("Meta+n");
    await selectedConnection("conn-api");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")).defaultConnectionId), "conn-api");
    assert.equal(await button("Skills", rail).count(), 0);
    assert.equal(await sidebar.getByText("PR reviews", { exact: true }).count(), 0);
    const longFolder = button("ERP v15 with a very long folder name for testing", sidebar);
    await longFolder.waitFor();
    assert.ok(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth));
    const icon = project.locator("svg").first();
    const expanded = await icon.innerHTML();
    assert.ok(Math.abs((await chat.boundingBox()).x - (await project.getByText("Demo").boundingBox()).x) < 2);
    const sidebarColumns = async () => {
      const filter = await sidebar.getByTitle("Project", { exact: true }).boundingBox();
      const routine = await button("Daily checks", sidebar).boundingBox();
      assert.equal(filter.x + filter.width, routine.x + routine.width);
      assert.ok(filter.y + filter.height <= (await sidebar.locator("nav").boundingBox()).y);
      assert.equal(filter.height, routine.height);
      const plus = await button("New chat in Demo", sidebar).boundingBox();
      const more = await button("More actions for Fix the login redirect", sidebar).boundingBox();
      assert.equal(plus.x + plus.width / 2, more.x + more.width / 2);
    };
    assert.equal(await button("Daily checks", sidebar).count(), 0);
    await button("Routines", sidebar).click();
    await sidebarColumns();
    const loginTitle = sidebar.getByTitle("Fix the login redirect", { exact: true });
    await page.mouse.move(0, 0);
    const idleWidth = await loginTitle.evaluate(el => el.clientWidth);
    assert.ok(await loginTitle.evaluate(el => el.scrollWidth <= el.clientWidth));
    await loginTitle.hover();
    assert.ok(await loginTitle.evaluate(el => el.clientWidth) < idleWidth);
    await page.mouse.move(0, 0);
    await button("More actions for Fix the login redirect", sidebar).focus();
    assert.ok(await loginTitle.evaluate(el => el.clientWidth) < idleWidth);
    const projectPicker = sidebar.getByRole("combobox", { name: "Project", exact: true });
    const listbox = page.getByRole("listbox");
    await projectPicker.click();
    await listbox.getByRole("option", { name: "All chats", selected: true }).waitFor();
    if (process.env.ALTER_SELECT_SCREENSHOT) await sidebar.screenshot({ path: process.env.ALTER_SELECT_SCREENSHOT });
    await projectPicker.press("d");
    await projectPicker.press("Enter");
    assert.equal(await projectPicker.innerText(), "Demo");
    await projectPicker.click();
    await listbox.getByRole("option", { name: "All chats" }).click();
    await listbox.waitFor({ state: "hidden" });
    const other = button("Other chats", sidebar);
    await other.click();
    const find = async (text) => {
      await button("Search chats").click();
      const box = page.getByRole("dialog", { name: "Search chats" }).getByRole("combobox");
      await box.fill(text);
      await box.press("Enter");
    };
    await find("Photos session");
    await sidebar.getByText("Photos session", { exact: true }).waitFor();
    await sidebar.locator('button[aria-expanded="true"]', { hasText: "Other chats" }).waitFor();
    const longTitle = sidebar.getByTitle("Complete MadaniERP Pull Request", { exact: true });
    const dimensions = async () => ({
      sidebar: (await sidebar.boundingBox()).width,
      title: await longTitle.boundingBox(),
      row: await longTitle.evaluate((el) => {
        const row = el.closest("button").parentElement;
        return [row.offsetWidth, row.offsetHeight];
      }),
    });
    const checkMore = async (title) => {
      const more = button(`More actions for ${title}`, sidebar);
      await more.hover();
      const [top, right, bottom, offset] = await more.evaluate((el) => {
        const row = el.parentElement.getBoundingClientRect();
        const btn = el.getBoundingClientRect();
        const dots = el.querySelector("svg").getBoundingClientRect();
        return [btn.top - row.top, row.right - btn.right, row.bottom - btn.bottom,
          (dots.top + dots.bottom - btn.top - btn.bottom) / 2];
      });
      assert.equal(right, 4);
      assert.ok(Math.abs(top - bottom) < 1);
      assert.equal(top, right);
      assert.equal(offset, 0);
      await more.click();
      await sidebar.getByRole("group", { name: "Chat actions" }).waitFor();
      await page.keyboard.press("Escape");
    };
    await checkMore("Fix the login redirect");
    await checkMore("Complete MadaniERP Pull Request");
    const before = await dimensions();
    await longTitle.hover();
    assert.deepEqual(await dimensions(), before);
    const lineHeight = await longTitle.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(Math.abs(before.title.height - lineHeight) < 1);
    assert.ok(await longTitle.evaluate((el) =>
      el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"
    ));
    await longTitle.click();
    await sidebar.locator('button[aria-current="page"]').getByText("Complete MadaniERP Pull Request").waitFor();
    assert.deepEqual(await dimensions(), before);
    await project.click();
    assert.equal(await project.getAttribute("aria-expanded"), "false");
    assert.notEqual(await icon.innerHTML(), expanded);
    assert.ok(await chat.isHidden());
    await find("login redirect");
    await chat.waitFor();
    assert.equal(await project.getAttribute("aria-expanded"), "true");
    const folderLabel = page.locator("main header").getByText("demo", { exact: true });
    assert.equal(await folderLabel.count(), 0);
    await button("Hide sidebar", rail).click();
    await folderLabel.waitFor();
    await button("Show sidebar", rail).click();
    assert.equal(await folderLabel.count(), 0);
    const checkDropdown = async (control) => {
      const { left, right, offset } = await control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const arrow = el.querySelector("svg:last-child");
        const path = arrow.querySelector("path").getBoundingClientRect();
        const icon = arrow.getBoundingClientRect();
        return {
          left: parseFloat(getComputedStyle(el).paddingLeft),
          right: rect.right - path.right,
          offset: (icon.top + icon.bottom - rect.top - rect.bottom) / 2,
        };
      });
      assert.ok(Math.abs(left - right) < 1, `Dropdown insets: ${left}, ${right}`);
      assert.ok(Math.abs(offset) < 1, `Dropdown arrow offset: ${offset}`);
    };
    const header = button(/Chat folder and project$/);
    const bar = await page.locator("main header").boundingBox();
    assert.equal(bar.height, 38);
    const titleBounds = await header.boundingBox();
    assert.ok(Math.abs(titleBounds.y + titleBounds.height / 2 - bar.y - bar.height / 2) <= 1);
    await checkDropdown(header);
    await header.click();
    const chatProject = page.getByTitle("Project for this chat");
    await checkDropdown(chatProject);
    await chatProject.click();
    await listbox.getByRole("option", { name: "No project" }).waitFor();
    await page.keyboard.press("Escape");
    await chatProject.waitFor();
    await page.keyboard.press("Escape");
    const modelButton = button(/Model and reasoning$/);
    await checkDropdown(modelButton);
    const mode = page.getByLabel("How Alter uses tools / permissions");
    await checkDropdown(mode);
    const fieldActions = [button("Attach or schedule"), button("Send message")];
    if (await button("Dictate").count()) fieldActions.push(button("Dictate"));
    const actionBounds = await Promise.all([...fieldActions, mode, modelButton].map(el => el.boundingBox()));
    for (const rect of actionBounds) {
      assert.equal(rect.height, actionBounds[0].height);
      assert.equal(rect.y, actionBounds[0].y);
    }
    const field = await page.locator(".chat-composer").boundingBox();
    const controls = await page.locator(".composer-controls").boundingBox();
    assert.equal(field.height, 84);
    assert.equal(controls.height, 40);
    assert.equal(controls.y + controls.height, field.y + field.height - 1);
    const modelMenu = page.getByRole("group", { name: "Model and reasoning" });
    const connection = modelMenu.getByRole("combobox", { name: "Connection" });
    await modelButton.getByText("Codex", { exact: true }).waitFor();
    await modelButton.click();
    await connection.waitFor();
    const popover = await modelMenu.boundingBox();
    assert.ok(popover.y + popover.height <= (await box.boundingBox()).y, "Connection menu must leave the composer clickable");
    assert.equal(await connection.evaluate((el) => el === document.activeElement), false);
    for (const selector of [connection, modelMenu.getByLabel("Codex model"), modelMenu.getByLabel("Reasoning effort")]) {
      await checkDropdown(selector);
    }
    const codexPicker = modelMenu.getByLabel("Codex model");
    await codexPicker.click();
    await listbox.getByRole("option", { name: "GPT-6.1 Astra" }).click();
    assert.equal(await codexPicker.innerText(), "GPT-6.1 Astra");
    await codexPicker.press("Enter");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    assert.equal(await codexPicker.innerText(), "Default");
    if (process.env.ALTER_MODEL_SCREENSHOT) await page.screenshot({ path: process.env.ALTER_MODEL_SCREENSHOT });
    await page.keyboard.press("Escape");
    await modelButton.press("Enter");
    await modelMenu.locator('[role="combobox"]:focus').waitFor();
    assert.ok(await connection.evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Escape");
    const message = page.locator('[data-chat-message="user"]').first();
    await message.hover();
    assert.equal(await button("Branch", message).count(), 0);
    const edit = button("Edit message", message);
    assert.equal(await edit.locator("svg").count(), 1);
    assert.equal(await edit.innerText(), "");
    const copy = button("Copy message", message);
    const copyRect = await copy.boundingBox();
    const editRect = await edit.boundingBox();
    assert.equal(copyRect.y, editRect.y);
    assert.equal(copyRect.width, editRect.width);
    assert.equal(await copy.innerText(), "");
    const sample = await page.evaluate(() => window.__HARNESS_CHATS__[0].messages);
    await copy.click();
    await button("Copied", message).waitFor();
    assert.equal(await page.evaluate(() => window.copiedText), sample[0].content);
    await edit.click();
    assert.equal(await box.inputValue(), await message.locator(".chat-bubble").innerText().then((text) => text.trim()));
    await page.locator(".chat-composer").getByAltText("sample.png").waitFor();
    await button("Cancel").click();
    await message.getByAltText("sample.png").waitFor();
    const code = page.locator(".code-box").filter({ has: button("Show more") }).locator("pre code").first();
    await code.waitFor();
    assert.ok(await code.evaluate((el) => Math.abs(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight) - 15) < 0.1));
    const reply = page.locator('[data-chat-message="assistant"]').first();
    await reply.hover();
    await button("Copy message", reply).click();
    await button("Copied", reply).waitFor();
    assert.equal(await page.evaluate(() => window.copiedText), sample[1].content);
    const snippet = page.locator(".code-box").filter({ has: button("Show more") }).first();
    await button("Copy code", snippet).click();
    await button("Copied", snippet).waitFor();
    assert.equal(await page.evaluate(() => window.copiedText), await code.textContent());
    await page.evaluate(() => { window.failCopy = true; });
    await button("Copied", snippet).click();
    await button("Copy failed", snippet).waitFor();
    await button("Copy code", snippet).waitFor();
    await page.evaluate(() => { window.failCopy = false; });
    await box.fill(draft);
    if (process.env.ALTER_PROJECT_SCREENSHOT) await page.screenshot({ path: process.env.ALTER_PROJECT_SCREENSHOT });
    await open("Routines");
    await page.mouse.move(500, 35);
    if (process.env.ALTER_RAIL_SCREENSHOT) await page.screenshot({ path: process.env.ALTER_RAIL_SCREENSHOT });
    await button("New routine").click();
    const runOn = page.getByLabel("Run on", { exact: true });
    await checkDropdown(runOn);
    await runOn.click();
    await listbox.getByRole("option", { name: /manual only/, disabled: true }).waitFor();
    await page.keyboard.press("Escape");
    await listbox.waitFor({ state: "hidden" });
    await runOn.waitFor();
    await button("Every").click();
    const interval = page.getByLabel("Interval in minutes");
    const minutes = await interval.boundingBox();
    const unit = await page.getByText("minutes", { exact: true }).boundingBox();
    assert.ok(Math.abs(minutes.y + minutes.height / 2 - unit.y - unit.height / 2) < 1);
    const name = page.getByPlaceholder("Morning plan");
    await name.fill("Keep this draft");
    await page.getByPlaceholder("Write a short plan for my day, with").fill("Summarize tickets.");
    await runOn.click();
    await listbox.getByRole("option", { name: "Example API" }).click();
    await page.evaluate(() => {
      const bridge = window.__TAURI_INTERNALS__;
      const invoke = bridge.invoke.bind(bridge);
      bridge.invoke = async (cmd, args) => {
        if (cmd !== "complete_once") return invoke(cmd, args);
        window.scheduleProvider = [args.baseUrl, args.model];
        return JSON.stringify({ name: "Digest", prompt: args.prompt, schedule: { kind: "interval", everyMinutes: 15 } });
      };
    });
    await page.getByPlaceholder("every weekday").fill("Summarize my tickets every 15 minutes");
    await button("Fill in").click();
    await page.waitForFunction(() => document.querySelector('[placeholder="Morning plan"]').value === "Digest");
    assert.deepEqual(await page.evaluate(() => window.scheduleProvider), ["https://api.example.com/v1", "example-model"]);
    await name.fill("Keep this draft");
    await interval.fill("2.5");
    assert.equal(await interval.inputValue(), "2.5");
    assert.ok(await button("Create routine").isDisabled());
    await interval.fill("15");
    assert.ok(await button("Create routine").isEnabled());
    await button("Weekly").click();
    const days = await Promise.all(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => button(day).boundingBox()));
    assert.ok(days.every((day) => Math.abs(day.width - days[0].width) < 1 && day.y === days[0].y));
    await button("Command palette", rail).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor();
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden" });
    assert.equal(await name.inputValue(), "Keep this draft");
    await button("Connections").click();
    await button("Routines", rail).click();
    assert.equal(await name.inputValue(), "Keep this draft");
    assert.equal(await button("Weekly").getAttribute("aria-pressed"), "true");
    await button("Cancel").click();
    await button("Discard").click();
    await open("Settings");
    await button("Skills").click();
    await page.getByRole("heading", { name: "Skills", exact: true }).waitFor();
    assert.equal(await button("Settings", rail).getAttribute("aria-current"), "page");
    await button("New skill").click();
    const instructions = page.getByPlaceholder("Full instructions");
    await instructions.fill("Summarize invoices by project.");
    await button("Connectors").click();
    await button("Remote URL").click();
    const connector = page.getByPlaceholder("github", { exact: true });
    await connector.fill("ledger");
    await button("Skills").click();
    assert.equal(await instructions.inputValue(), "Summarize invoices by project.");
    await button("Connectors").click();
    assert.equal(await connector.inputValue(), "ledger");
    for (const tab of ["Connectors", "Skills"]) {
      await button(tab).click();
      await button("Cancel").click();
      await button("Discard").click();
    }
    await open("Settings");
    await page.keyboard.press("Escape");
    await button("Close settings").waitFor({ state: "hidden" });
    await open("Settings");
    await button("Search chats", rail).click();
    await page.getByPlaceholder("Search chats…").waitFor();
    await page.keyboard.press("Escape");
    await button("Close settings").click();
    assert.equal(await box.inputValue(), draft);
    await open("Routines");
    assert.equal(await page.getByText("PR review server", { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.__HARNESS_LOG__.some((cmd) =>
      ["review_runs", "review_shots", "review_request", "fr_profiles"].includes(cmd))), false);
    await page.keyboard.press("Escape");
    assert.equal(await box.inputValue(), draft);
    await button("Hide sidebar", rail).click();
    await page.setViewportSize({ width: 720, height: 560 });
    await page.keyboard.press("Control+=");
    await page.keyboard.press("Control+=");
    const settingsBounds = () => button("Close settings").evaluate((el) => {
      const content = el.closest("section").lastElementChild;
      const heading = content.querySelector("h1").getBoundingClientRect();
      return [content.clientWidth, heading.x, heading.y, heading.height];
    });
    await open("Routines");
    const routinesBounds = await settingsBounds();
    await open("Settings");
    assert.deepEqual(await settingsBounds(), routinesBounds);
    await checkDropdown(page.getByLabel("Text size", { exact: true }));
    const themeSwitch = page.getByLabel("Theme", { exact: true });
    const center = async (el) => {
      const rect = await el.boundingBox();
      return rect.y + rect.height / 2;
    };
    assert.ok(Math.abs(await center(themeSwitch) - await center(page.getByText("Theme", { exact: true }))) < 1);
    const pickTheme = async (name, value) => {
      await themeSwitch.click();
      await listbox.getByRole("option", { name, exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), value);
    };
    await pickTheme("Light", "light");
    const sizePicker = page.getByLabel("Text size", { exact: true });
    await sizePicker.click();
    await listbox.getByRole("option", { name: "Extra large", selected: true }).waitFor();
    await page.keyboard.press("Escape");
    await pickTheme("Dark", "dark");
    await button("Back to workspace", rail).click();
    await box.fill("/");
    await page.getByText("/handoff", { exact: true }).first().waitFor();
    for (const el of [box, button("Send message")]) {
      const rect = await el.boundingBox();
      assert.ok(rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height);
    }
    await box.fill(draft);
    const attach = button("Attach or schedule");
    const attachBounds = await attach.boundingBox();
    assert.equal(attachBounds.width, attachBounds.height);
    await attach.click();
    await button("Send later").click();
    await checkDropdown(page.getByLabel("Day", { exact: true }));
    await page.getByLabel("Day", { exact: true }).click();
    await listbox.getByRole("option", { name: "Tomorrow", exact: true }).click();
    const day = await page.getByLabel("Day", { exact: true }).boundingBox();
    const time = await page.getByLabel("Time", { exact: true }).boundingBox();
    assert.equal(day.height, time.height);
    await page.keyboard.press("Escape");
    await button("Show sidebar", rail).click();
    await sidebarColumns();
    await button("Daily checks", sidebar).click();
    await button("Close runs").waitFor();
    assert.ok(await sidebar.isHidden());
    assert.ok(await page.locator("main").evaluate((e) => e.clientWidth >= 360));
    const runs = page.locator("aside").filter({ has: button("Close runs") });
    await resize(runs, page.viewportSize().width - 260, 260);
    const closeRuns = await button("Close runs").boundingBox();
    await page.evaluate(() => {
      const bridge = window.__TAURI_INTERNALS__;
      const invoke = bridge.invoke.bind(bridge);
      window.browserActions = [];
      window.browserTabs = [{ id: "preview", title: "Local preview", url: "http://localhost:3000/" }];
      bridge.invoke = async (cmd, args) => {
        if (cmd === "pane_snapshot" && window.browserActions.length) {
          const tab = window.browserTabs.find(t => t.id === args.selected) ?? window.browserTabs[0];
          return { ...tab, target: tab.id, tabs: window.browserTabs.slice(), width: 800, height: 800,
            image: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
        }
        if (cmd === "pane_new_tab") {
          window.browserTabs.push({ id: "blank", title: "", url: "about:blank" });
          return "blank";
        }
        if (["agent_browser_open", "pane_navigate", "pane_mouse", "pane_type", "pane_key"].includes(cmd)) {
          if (cmd === "pane_navigate" && args.url === "localhost:3001/dashboard/new") throw new Error("Could not navigate to this page");
          if (args.kind === "move") return;
          if (args.kind === "down") await new Promise(resolve => setTimeout(resolve, 100));
          window.browserActions.push([cmd, args]);
          return;
        }
        return invoke(cmd, args);
      };
    });
    await button("Browser").click();
    await button("Start browser").click();
    const address = page.getByLabel("Browser address");
    await address.fill("localhost:3001/dashboard/new");
    await address.press("Enter");
    await button("Edit address").click();
    assert.equal(await address.inputValue(), "localhost:3001/dashboard/new");
    assert.ok(await address.evaluate(el => document.activeElement === el));
    await address.press("Escape");
    assert.equal(await address.inputValue(), "http://localhost:3000/");
    await address.fill("localhost:3000");
    await address.press("Enter");
    await page.getByRole("img", { name: "Local preview", exact: true }).click();
    await page.keyboard.type("abc");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.browserActions.length >= 8);
    const actions = await page.evaluate(() => window.browserActions);
    assert.deepEqual(actions[0], ["agent_browser_open", { embedded: true }]);
    assert.deepEqual(actions[1], ["pane_navigate", { target: "preview", action: "open", url: "localhost:3000" }]);
    assert.deepEqual(actions.slice(2, 4).map(([cmd, args]) => [cmd, args.kind, args.buttons]), [["pane_mouse", "down", 1], ["pane_mouse", "up", 0]]);
    assert.ok(actions.slice(2).every(([, args]) => args.target === "preview"));
    assert.deepEqual(actions.slice(4).map(([, args]) => args.text ?? args.key), ["a", "b", "c", "Enter"]);
    await page.evaluate(() => {
      const bridge = window.__TAURI_INTERNALS__;
      const invoke = bridge.invoke.bind(bridge);
      window.restorePreview = () => { bridge.invoke = invoke; };
      window.previewFrames = 0;
      window.previewClicks = 0;
      bridge.invoke = async (cmd, args) => {
        if (cmd === "pane_mouse" && args.kind === "down") window.previewClicks++;
        if (cmd !== "pane_snapshot") return invoke(cmd, args);
        const frame = ++window.previewFrames;
        if (frame === 1) await new Promise(resolve => { window.finishOldFrame = resolve; });
        const shot = await invoke(cmd, args);
        return { ...shot, title: frame >= 3 ? "Dialog open" : "Local preview" };
      };
    });
    await button("Reload").click();
    await page.waitForFunction(() => !!window.finishOldFrame);
    await page.getByRole("img", { name: "Local preview", exact: true }).click();
    await page.waitForFunction(() => window.previewClicks === 1 && window.browserActions.at(-1)[0] === "pane_mouse");
    assert.equal(await page.evaluate(() => window.previewFrames), 1);
    await page.evaluate(() => window.finishOldFrame());
    await page.getByRole("img", { name: "Dialog open", exact: true }).waitFor({ timeout: 700 });
    await page.evaluate(() => window.restorePreview());
    const tabs = page.getByRole("group", { name: "Browser tabs" });
    await button("Open new tab", tabs).click();
    await page.waitForFunction(() => document.activeElement?.ariaLabel === "Browser address" && document.activeElement.value === "");
    await address.fill("example.org");
    await page.evaluate(() => window.browserTabs.unshift({ id: "agent", title: "Agent page", url: "https://example.net/" }));
    await button("Agent page", tabs).waitFor();
    assert.equal(await button("New tab", tabs).getAttribute("aria-pressed"), "true");
    await address.press("Enter");
    await page.waitForFunction(() => window.browserActions.at(-1)[1].url === "example.org");
    assert.equal(await page.evaluate(() => window.browserActions.at(-1)[1].target), "blank");
    await button("Agent page", tabs).click();
    await page.getByRole("img", { name: "Agent page", exact: true }).waitFor();
    await button("Local preview", tabs).click();
    await page.getByRole("img", { name: "Local preview", exact: true }).waitFor();
    await button("Agent page", tabs).click();
    await page.getByRole("img", { name: "Agent page", exact: true }).waitFor();
    await page.evaluate(() => window.browserTabs.shift());
    await page.getByRole("img", { name: "Local preview", exact: true }).waitFor();
    await page.setViewportSize({ width: 1360, height: 800 });
    await page.waitForTimeout(150);
    const divider = page.getByRole("separator", { name: "Resize browser" });
    const bounds = await divider.boundingBox();
    const paneWidth = async () => (await page.locator(".browser-pane").boundingBox()).width;
    const startWidth = await paneWidth();
    await page.mouse.move(bounds.x + 6, bounds.y + 70);
    await page.mouse.down();
    await page.mouse.move(bounds.x - 54, bounds.y + 70, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(w => document.querySelector(".browser-pane").offsetWidth === w + 60, startWidth);
    await divider.press("ArrowRight");
    assert.equal(await paneWidth(), startWidth + 44);
    const closes = () => page.evaluate(() => window.__HARNESS_LOG__.filter(cmd => cmd === "agent_browser_close").length);
    const previousCloses = await closes();
    await button("Browser").click();
    assert.equal(await closes(), previousCloses + 1);
    await button("Browser").click();
    await button("Close browser pane").click();
    assert.equal(await closes(), previousCloses + 2);
    await button("Browser").click();
    await page.getByRole("img", { name: "Local preview", exact: true }).waitFor();
    assert.equal(await paneWidth(), startWidth + 44);
    await divider.press("Enter");
    assert.equal(await paneWidth(), startWidth);
    await page.setViewportSize({ width: 720, height: 560 });
    await page.waitForTimeout(150);
    await address.fill("discard this");
    await address.press("Escape");
    await page.waitForFunction(() => document.querySelector('[aria-label="Browser address"]')?.value === "http://localhost:3000/");
    await button("Close browser pane").waitFor();
    const closeBrowser = await button("Close browser pane").boundingBox();
    assert.equal(closeRuns.width, closeBrowser.width);
    assert.equal(closeRuns.x, closeBrowser.x);
    assert.ok(Math.abs(closeRuns.y - closeBrowser.y) < 1);
    assert.ok(await button("Close runs").isHidden());
    await page.keyboard.press("ControlOrMeta+f");
    for (const label of ["Previous match", "Next match", "Close search"]) {
      const bounds = await button(label).boundingBox();
      assert.equal(bounds.width, bounds.height);
    }
    await button("Close search").click();
    await open("Settings");
    await button("Skills").click();
    await page.getByRole("heading", { name: "Skills", exact: true }).waitFor();
    assert.equal(await button("Settings", rail).getAttribute("aria-current"), "page");
    await button("Back to workspace", rail).click();
    await button("Close browser pane").click();
    await sidebar.waitFor();
    assert.equal(await box.inputValue(), draft);
    await open("Settings");
    await button("Connections").click();
    await button("Add connection").click();
    await button("Custom API").click();
    await button("Other").click();
    const customModel = page.getByRole("combobox", { name: "Model", exact: true });
    await page.getByLabel("Base URL", { exact: true }).fill("https://api.deepseek.com");
    await customModel.fill("deepseek");
    await listbox.getByRole("option").first().click();
    assert.match(await customModel.inputValue(), /deepseek/i);
    await customModel.fill("company/my-own-model");
    await listbox.waitFor({ state: "hidden" });
    assert.equal(await customModel.inputValue(), "company/my-own-model");
    assert.deepEqual(errors, []);
    console.log("Passed navigation, browser tabs, sidebar alignment, code previews, settings, composer, narrow panels and draft retention");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
