const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53892, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const platform of ["Windows NT 10.0", "X11; Linux x86_64"]) {
      const page = await browser.newPage({ userAgent: `Mozilla/5.0 (${platform})` });
      page.setDefaultTimeout(10000);
      const button = name => page.getByRole("button", { name, exact: true });
      const box = page.getByLabel("Message Alter", { exact: true });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.addInitScript(() => {
        window.requests = window.stopped = 0;
        window.mode = "missing";
        Object.defineProperty(navigator, "mediaDevices", { value: {
          enumerateDevices: async () => [],
          async getUserMedia() {
            window.requests++;
            if (window.mode === "denied") throw new DOMException("Denied", "NotAllowedError");
            const tracks = [{ stop: () => window.stopped++ }];
            if (window.mode === "pending") await new Promise(resolve => window.grant = resolve);
            return { getTracks: () => tracks, getAudioTracks: () => tracks };
          },
        }});
        window.AudioContext = class {
          constructor(options) { this.sampleRate = options.sampleRate; }
          close() { return Promise.resolve(); }
          createMediaStreamSource() { return { connect() {} }; }
          createScriptProcessor() {
            return { connect() {
              this.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([-1, 0, 1]) } });
            }};
          }
        };
      });
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "dictation_start") window.words = args.words;
          if (cmd === "dictation_start" && window.mode === "missing") throw "Install whisper-cli";
          if (cmd === "transcribe_dictation") {
            window.wav = Array.from(args);
            if (window.mode === "delay") return new Promise(resolve => window.finish = resolve);
            return "spoken words";
          }
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0]);
      await box.fill("my draft");
      await button("Dictate").click();
      await page.getByText("Install whisper-cli").waitFor();
      assert.equal(await page.evaluate(() => window.requests), 0);
      await page.evaluate(() => window.mode = "denied");
      await button("Dictate").click();
      await page.getByRole("alert").filter({ hasText: /allow.*microphone/i }).waitFor();
      assert.equal(await box.inputValue(), "my draft");
      await page.evaluate(() => window.mode = "pending");
      await button("Dictate").click();
      await page.waitForFunction(() => !!window.grant);
      await button("Cancel dictation").click();
      await page.evaluate(() => window.grant());
      assert.equal(await page.evaluate(() => window.stopped), 1);
      await page.evaluate(() => window.mode = "ok");
      await button("Dictate").click();
      await button("Stop dictation").waitFor();
      await box.fill("my edited draft\n");
      await box.press("Enter");
      await button("Dictate").waitFor();
      assert.equal(await box.inputValue(), "my edited draft\nspoken words");
      const wav = Buffer.from(await page.evaluate(() => window.wav));
      assert.equal(wav.toString("ascii", 0, 4), "RIFF");
      assert.equal(wav.readUInt32LE(24), 16000);
      assert.deepEqual([...wav.subarray(44)], [0, 128, 0, 0, 255, 127]);
      await page.evaluate(() => window.mode = "delay");
      await button("Dictate").click();
      await button("Stop dictation").click();
      await button("Finishing").waitFor();
      assert.equal(await page.evaluate(() => window.stopped), 3);
      await box.press("Enter");
      assert.equal(await box.inputValue(), "my edited draft\nspoken words");
      await page.getByLabel("Chat sidebar").getByText("Weekly report draft", { exact: true }).click();
      await box.fill("other chat");
      await page.evaluate(() => window.finish("late text"));
      assert.equal(await box.inputValue(), "other chat");
      await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem("alter.drafts") ?? "{}")).includes("my edited draft\nspoken words late text"));
      await page.evaluate(() => window.mode = "ok");
      await button("Settings").click();
      await page.getByLabel("Words for dictation").fill("frappe bench, Zoë,, frappe bench");
      await page.keyboard.press("Control+Shift+D");
      assert.equal(await page.evaluate(() => window.requests), 4);
      await page.keyboard.press("Escape");
      await box.fill("");
      await page.keyboard.press("Control+Shift+D");
      await button("Stop dictation").waitFor();
      assert.deepEqual(await page.evaluate(() => window.words), ["frappe bench", "Zoë"]);
      await page.keyboard.press("Control+Shift+D");
      await button("Dictate").waitFor();
      assert.equal(await box.inputValue(), "spoken words");
      await page.keyboard.press("Control+k");
      await page.keyboard.press("Control+Shift+D");
      assert.equal(await page.evaluate(() => window.requests), 5);
      await page.getByRole("combobox", { name: "Command palette" }).fill("dictate");
      await page.keyboard.press("Enter");
      await button("Stop dictation").click();
      await button("Dictate").waitFor();
      assert.equal(await page.evaluate(() => window.requests), 6);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(platform, "setup, permissions, audio, draft edits, stop and late transcription passed");
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
