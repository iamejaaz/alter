const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53283, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const failures = [];
    for (const scenario of ["search", "twins", "edit", "edit-unfiltered", "draft", "move"]) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 820 } });
      p.setDefaultTimeout(4000);
      try {
        await p.route("**/@harness/boot.js", async route => {
          const response = await route.fetch();
          const body = (await response.text()).replace("const CHATS =", `
            const projects = JSON.parse(localStorage.getItem("alter.projects"));
            projects.push({id:"alpha",name:"Docs",folder:"/alpha/web"},{id:"beta",name:"Docs",folder:"/beta/web"});
            localStorage.setItem("alter.projects",JSON.stringify(projects));
            window.__HARNESS_CHATS__[0].projectId="proj-1";
            window.saved={};
            const CHATS =`).replace("save_conversations: () => null,", "save_conversations: a => {for (const [id,c] of a.changed) window.saved[id]=JSON.parse(c);},");
          await route.fulfill({ response, body });
        });
        await p.goto(server.resolvedUrls.local[0]);
        const sidebar = p.getByLabel("Chat sidebar");
        const project = sidebar.getByRole("combobox", { name: "Project", exact: true });
        const box = p.getByLabel("Message Alter", { exact: true });
        const b = (name, scope = p) => scope.getByRole("button", { name, exact: true });
        const select = async name => {
          await project.click();
          await p.getByRole("option", { name, exact: true }).click();
        };
        const origin = sidebar.getByText("Fix the login redirect", { exact: true });
        await origin.click();
        if (scenario === "search") {
          const search = sidebar.getByPlaceholder("Search chats…");
          await search.fill("does not exist");
          await search.press("ControlOrMeta+n");
          await origin.waitFor();
          assert.equal(await search.inputValue(), "");
        } else if (scenario === "twins") {
          await select("Docs (/alpha/web)");
          assert.equal(await p.evaluate(() => localStorage.getItem("alter.folder")), "/alpha/web");
          await select("Docs (/beta/web)");
          assert.equal(await p.evaluate(() => localStorage.getItem("alter.folder")), "/beta/web");
        } else if (scenario.startsWith("edit")) {
          if (scenario === "edit") await select("Demo");
          else await b("New chat in Demo", sidebar).click();
          await b("Settings").click();
          await b("Projects").click();
          await p.getByRole("region",{name:"Settings"}).getByText("Demo",{exact:true}).click();
          await p.getByPlaceholder("/path/to/project",{exact:true}).fill("/demo-new");
          await b("Back to workspace").click();
          await box.fill("Test project folder");
          await box.press("Enter");
          await p.waitForFunction(() => Object.values(saved).some(c => c.messages[0]?.content === "Test project folder"));
          const savedChat = await p.evaluate(() => Object.values(saved).find(c => c.messages[0]?.content === "Test project folder"));
          assert.equal(savedChat.projectId, "proj-1");
          assert.equal(savedChat.folder, "/demo-new");
        } else if (scenario === "draft") {
          await select("Demo");
          await box.fill("Only for demo");
          await p.locator("input[type=file]").first().setInputFiles({name:"note.txt",mimeType:"text/plain",buffer:Buffer.from("sample")});
          await b("Remove note.txt").waitFor();
          await select("Docs (/alpha/web)");
          assert.equal(await box.inputValue(), "");
          assert.equal(await b("Remove note.txt").count(), 0);
          await select("Demo");
          assert.equal(await box.inputValue(), "Only for demo");
          await b("Remove note.txt").waitFor();
        } else {
          await b("More actions for Fix the login redirect").click();
          await b("Move to project").click();
          assert.equal(await b("Docs (/alpha/web)").count(), 1);
          assert.equal(await b("Docs (/beta/web)").count(), 1);
        }
        console.log(scenario, "passed");
      } catch(e) {
        failures.push(scenario);
        console.error(scenario, e.message.slice(0,300));
        if (process.env.ALTER_TASK_SHOTS) await p.screenshot({path:process.env.ALTER_TASK_SHOTS+"/project-"+scenario+".png"});
      } finally {
        await p.close();
      }
    }
    assert.deepEqual(failures, []);
  } finally {
    await browser?.close();
    await server.close();
  }
})();
