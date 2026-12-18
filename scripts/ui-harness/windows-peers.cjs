const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53729, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
    page.setDefaultTimeout(8000);
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "plugin:event|listen" && args.event === "alter://peer-status") window.receipt = callbacks.get(args.handler);
        if (cmd === "peers_list") return [
          {pid:12,name:"Review",cwd:"Project A",routeId:"first"},
          {pid:14,name:"Review 2",cwd:"Project B",routeId:"second"},
        ];
        if (cmd === "peer_send") {
          if (window.latestSend) throw "Session closed";
          window.latestSend = args;
          return args.msgId;
        }`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("@Review");
    await page.getByRole("button", { name: /Review 2.*PID 14/ }).click();
    await box.fill("Report");
    await box.press("Enter");
    await page.getByText("→ Review 2 · sent", { exact: true }).waitFor();
    const selected = await page.evaluate(() => window.latestSend);
    assert.equal(selected.pid, 14);
    assert.equal(selected.routeId, "second");
    await page.evaluate(() => window.receipt({ payload: {
      origMsgId: window.latestSend.msgId, status: "delivered", fromPid: 14, routeId: "second",
    }}));
    await page.getByText("→ Review 2 · delivered", { exact: true }).waitFor();
    await box.fill("Follow-up");
    await box.press("Enter");
    await page.getByText(/Review 2 · failed · Session closed/).waitFor();
    console.log("Passed Windows session selection, receipt and closed destination");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
