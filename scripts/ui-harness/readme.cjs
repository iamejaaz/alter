const { chromium } = require("playwright-core");

function demo() {
  const settings = JSON.parse(localStorage.getItem("alter.settings"));
  const claude = settings.connections[0];
  const codex = { id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" };
  Object.assign(settings, { connections: [claude, codex], activeConnectionId: claude.id });
  localStorage.setItem("alter.settings", JSON.stringify(settings));
  localStorage.removeItem("alter.scheduled");
  const projects = ["Notebook", "Design system", "Studio"].map(name => ({
    id: name, name, folder: "/demo/" + name.toLowerCase().replace(" ", "-"),
  }));
  localStorage.setItem("alter.projects", JSON.stringify(projects));
  localStorage.setItem("alter.routines", JSON.stringify([
    { id: "weekly", name: "Weekly project summary", prompt: "Summarize this week’s changes to Notebook. Group them by feature, link each pull request and flag anything still waiting for review.", schedule: { kind: "weekly", time: "16:00", days: [5] }, connectionId: claude.id, enabled: true },
    { id: "daily", name: "Morning review", prompt: "List pull requests that need my review, starting with the oldest.", schedule: { kind: "daily", time: "09:00" }, connectionId: codex.id, enabled: true },
  ]));
  const chat = (title, project, age, messages = [], provider = claude) => {
    const createdAt = Date.now() - age * 3600000;
    return {
      id: title, title, projectId: project?.id, folder: project?.folder, createdAt,
      connectionId: provider.id, model: provider.model,
      messages: messages.map(([role, content], i) => ({ role, content, createdAt: createdAt + i * 10000 })),
    };
  };
  const [notes, design, studio] = projects;
  window.__HARNESS_CHATS__ = [
    chat("Speed up search", notes, 1, [
      ["user", "Why does search feel slow in large notebooks?"],
      ["tool", "▸ Read: src/search.ts"],
      ["tool", "▸ Bash: npm run bench"],
      ["assistant", [
        "The app rebuilds the search index **on every keystroke**. With 10,000 notes, that takes longer than the search itself.",
        "I moved the index into a memo so it only rebuilds when the notes change.",
        "```tsx\nconst index = useMemo(() => buildIndex(notes), [notes]);\nconst results = index.search(query);\n```",
        "Here’s how long it took to show results across 100 searches.",
        "| Search time | Before | After | Improvement |\n|---|---:|---:|---:|\n| Median | 148 ms | 37 ms | 75% |\n| 95th percentile | 310 ms | 89 ms | 71% |",
        "All **24 tests passed**, including a new one that checks edited notes appear in search.",
      ].join("\n\n")],
    ]),
    chat("Keyboard shortcuts", notes, 3),
    chat("Offline drafts", notes, 8),
    chat("Color contrast", design, 24),
    chat("Button states", design, 25),
    chat("Release notes", studio, 30, [
      ["user", "Write a short update for our beta testers. What changed this week?"],
      ["assistant", [
        "## This week in Notebook",
        "You can now keep writing on a train, in a café or anywhere your connection drops.",
        "### Pick up where you left off",
        "Drafts save on your device as you type. When you’re back online, Notebook syncs them automatically.",
        "### Find notes faster",
        "- Press **⌘ K** to jump to a note from anywhere.\n- Search now includes titles, tags and the text inside each note.\n- Use **⌘ ↵** to open a result in a new tab.",
        "If a note is hard to find, send us the search terms you tried. That helps us improve the next release.",
      ].join("\n\n")],
    ], codex),
    chat("Customer interviews", studio, 44),
    chat("Compare chart libraries", null, 50),
    chat("Plan a writing workshop", null, 70),
  ];
}

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54324, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1220, height: 780 }, deviceScaleFactor: 2, colorScheme: "dark" });
    page.setDefaultTimeout(6000);
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", "(" + demo.toString() + ")();const CHATS =");
      await route.fulfill({ response, body });
    });
    const capture = async name => {
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      await page.screenshot({ path: "docs/" + name + ".png", animations: "disabled" });
    };
    const chat = title => page.getByLabel("Chat sidebar").getByText(title, { exact: true }).click();
    const open = name => page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name, exact: true }).click();
    await page.goto(server.resolvedUrls.local[0]);
    await chat("Speed up search");
    await page.getByRole("table").waitFor();
    await capture("screenshot");
    const composer = page.getByLabel("Message Alter", { exact: true });
    await composer.fill("/");
    await capture("slash");
    await composer.fill("");
    await open("Routines");
    await page.getByRole("button", { name: /Weekly project summary every Fri/ }).click();
    await page.setViewportSize({ width: 1220, height: 850 });
    await capture("routines");
    await page.setViewportSize({ width: 1220, height: 780 });
    await open("Settings");
    await page.getByRole("button", { name: "Connections", exact: true }).click();
    await page.getByText("Codex", { exact: true }).first().click();
    await capture("settings");
    await page.goto(server.resolvedUrls.local[0]);
    await page.emulateMedia({ colorScheme: "light" });
    await chat("Release notes");
    await capture("screenshot-light");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
