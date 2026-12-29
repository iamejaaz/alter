(function () {
  const LS = window.__HARNESS_LS__ || {};
  const seed = String(JSON.stringify(LS).length) + ":" + String((window.__HARNESS_CHATS__ || []).length);
  if (localStorage.getItem("harness.seeded") !== seed) {
    localStorage.clear();
    for (const [k, v] of Object.entries(LS)) localStorage.setItem(k, v);
    localStorage.setItem("harness.seeded", seed);
  }
  const CHATS = JSON.stringify(window.__HARNESS_CHATS__ || []);
  const callbacks = new Map();
  const codexChannels = new Map();
  const codexInterrupted = new Set();
  let nextId = 1;
  const log = [];
  window.__HARNESS_LOG__ = log;
  const listeners = [];
  const emit = (event, payload) => listeners.filter((l) => l.event === event).forEach((l) => callbacks.get(l.handler)?.({ event, payload }));
  const signins = new Map();
  const SIGNIN = (window.__HARNESS_SIGNIN__ = { delay: 4000, down: false, calls: [], ...window.__HARNESS_SIGNIN__ });
  const signinKey = (app, login) => [app, login.agent, login.alterProfile].join("|");
  const setSignin = (app, login, state, message = "", signedIn = false) => {
    signins.set(signinKey(app, login), { state, message });
    emit("alter://app-signin", { app, ...login, state, message, signedIn });
  };
  const endSignin = (app, login, approved) => {
    if (signins.get(signinKey(app, login))?.state !== "waiting") return;
    if (approved) setSignin(app, login, "connected", "", true);
    else setSignin(app, login, "error", "The sign in was not approved or did not finish. Try again and approve it in the browser.");
  };
  SIGNIN.end = endSignin;
  SIGNIN.set = (app, login, state) => signins.set(signinKey(app, login), { state, message: "" });
  const KEYS = (window.__HARNESS_KEYS__ = { stored: {}, deleted: [], locked: false });
  const storeKey = async (item) => {
    await KEYS.answered;
    if (KEYS.locked) throw "Cannot access the system credential store. Unlock it or check its permissions and try again.";
    const reference = "alter-keyring:" + crypto.randomUUID();
    KEYS.stored[reference] = item;
    return reference;
  };
  const answers = {
    store_api_key: storeKey,
    store_connector_values: storeKey,
    delete_api_key: ({ reference }) => {
      KEYS.deleted.push(reference);
      delete KEYS.stored[reference];
      return null;
    },
    codex_config_servers: () => SIGNIN.codex ?? [],
    app_signin_states: ({ mcp, logins }) => logins.flatMap((login) => Object.keys(mcp).map((app) => {
      const row = signins.get(signinKey(app, login)) ?? { state: "checking", message: "" };
      if (row.state !== "waiting") setTimeout(() => {
        const now = signins.get(signinKey(app, login))?.state;
        if (now === "waiting") return;
        if (SIGNIN.down) emit("alter://app-signin", { app, ...login, state: "error", message: "The app did not answer. Check your internet connection and try again.", signedIn: false });
        else setSignin(app, login, now === "connected" ? "connected" : "signedOut");
      }, 300);
      return { app, ...login, ...row, signedIn: false };
    })),
    app_signin_start: ({ mcp, login }) => {
      const [app] = Object.keys(mcp);
      if (signins.get(signinKey(app, login))?.state === "waiting") return null;
      setSignin(app, login, "waiting");
      if (SIGNIN.delay) setTimeout(() => endSignin(app, login, true), SIGNIN.delay);
      return null;
    },
    app_signin_cancel: ({ name, login }) => {
      if (signins.get(signinKey(name, login))?.state === "waiting") setSignin(name, login, "signedOut");
      return null;
    },
    app_signin_out: async ({ mcp, login }) => {
      await sleep(200);
      if (SIGNIN.stuck) throw "Could not sign out of this app in Claude Code. Try again.";
      setSignin(Object.keys(mcp)[0], login, "signedOut");
      return null;
    },
    load_conversations: () => CHATS,
    save_conversations: () => null,
    link_preview: ({ repo, number, pull }) => {
      if (repo === "sample/private") throw "Could not load this from GitHub.";
      return {
        pull, title: "Keep the mapped rate when updating an order", state: "OPEN", isDraft: false, author: "sample-author",
        createdAt: new Date(Date.now() - 3 * 86400000 - 60000).toISOString(), additions: pull ? 36 : null, deletions: pull ? 4 : null,
        ci: pull ? "passing" : "none", ...window.__HARNESS_LINKS__?.[repo + "#" + number],
      };
    },
    app_version_info: () => ({ root: "/Users/example/alter", head: "harness" }),
    plugin_list: () => [],
    update_status: () => ({ phase: "idle", text: "" }),
    update_now: () => "Checking for a new version.",
    list_claude_skills: () => window.__HARNESS_SKILLS__ || [],
    claude_models: () => ({ models: ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"], fast: [] }),
    claude_commands: () => ({}),
    codex_models: () => [
      { id: "gpt-6.1-sol", displayName: "GPT-6.1 Sol", isDefault: true },
      { id: "gpt-6.1-astra", displayName: "GPT-6.1 Astra", isDefault: false },
    ],
    claude_mcp_servers: () => [],
    peers_list: () => [],
    bridge_info: () => ({ token: "mock-token", port: 8765 }),
    tab_control_status: () => ({ connected: false, browsers: [], setup: 0, stage: "", code: "", asker: null }),
    extension_browsers: () => [{ id: "com.brave.browser", name: "Brave" }, { id: "com.google.chrome", name: "Chrome" }],
    extension_set_up: () => "/Users/example/Library/Application Support/com.ejaaz.alter/browser-extension/Alter",
    cli_status: (a) => ({ kind: a.kind, installed: true, path: "/usr/local/bin/" + a.kind, signedIn: true, version: "2.1.0", account: "user@example.com" }),
    agent_browser_status: () => ({ running: false, browser: "Chromium" }),
    fr_profiles: () => [],
    installed_editors: () => [{ id: "vscode", name: "VS Code" }, { id: "zed", name: "Zed" }],
    read_user_memory: () => "",
    take_due_routines: () => "[]",
    test_connection: ({ url, apiKey, model }) => {
      if (url === "https://api.example.com/v1") {
        if (model === "example-model") throw 'HTTP 403 — {"error":{"message":"Access not allowed for model","code":"forbidden"}}';
        if (!model) return ["remote-a", "remote-b"];
      }
      if (model) return "Connected · 1.2 s";
      return /^http:\/\/localhost:(11434|1234)\/v1$/.test(url) && apiKey === "" ? ["local-a", "local-b"] : [];
    },
    codex_check: () => "Codex ready",
    preview_html: ({ html }) => "data:text/html;charset=utf-8," + encodeURIComponent(html),
    pane_snapshot: () => {
      throw "not_running";
    },
    stream_chat: (a) => replay("stream_chat", a) ?? fakeModel(a),
    claude_code: (a) => replay("claude_code", a),
    claude_follow_up: followUp,
    codex_follow_up: followUp,
    codex_chat: (a) => {
      codexInterrupted.delete(a.convId);
      codexChannels.set(a.convId, callbacks.get(a.onChunk?.id));
      return replay("codex_chat", a);
    },
    codex_interrupt: (a) => {
      codexInterrupted.add(a.convId);
      codexChannels.get(a.convId)?.(JSON.stringify({ method: "turn/completed", params: { turn: { status: "interrupted" } } }));
      return null;
    },
    cancel_chat: (a) => {
      cancelled.add(a.id);
      return null;
    },
    run_command: (a) => `$ ${a.command}\nok (harness)`,
    read_file: (a) => `contents of ${a.path} (harness)`,
    save_attached_file: ({ id, name, last }) => last ? `/Users/example/attached-files/${id}/${name}` : null,
    mention_files: ({ query }) => ["src/", "README.md", "src/api/", "src/api/login.ts", "src/lib/redirect.ts", "docs/My notes.md"].filter((path) => path.toLowerCase().includes(query.toLowerCase())),
    list_dir: () => ["README.md", "src", "package.json"],
    list_tree: () => "src/\n  App.tsx\n  main.tsx",
    search_files: () => "src/App.tsx:12: example match",
    which_command: (a) => `/usr/local/bin/${a.name ?? "tool"}`,
    write_file: (a) => `wrote ${a.path}`,
    complete_once: (a) => (/\?\s*$/.test(String(a.prompt || "").trim()) ? "Yes, go ahead" : "NONE"),
  };

  // A scripted model for stream_chat. The last user message picks the scenario:
  // "demo stream", "demo plan", "demo ask", "demo risky", "demo tools", "demo offer", "demo error", "demo empty".
  const cancelled = new Set();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const chunk = (delta, finish) => "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish ?? null }] });
  const LONG = [
    "Here is a longer answer, streamed slowly so the running state can be checked.\n\n",
    "## What changed\n\n",
    "- The export button now saves to the folder you picked.\n",
    "- Long links like https://example.com/a/really/long/path/that/keeps/going/without/spaces wrap.\n\n",
    "```python\n",
    ...Array.from({ length: 30 }, (_, i) => `print("line ${i + 1}")\n`),
    "```\n\n",
    "| Step | Result |\n| --- | --- |\n| build | passed |\n| tests | passed |\n\n",
    "**Checked:** the build passes. **Not checked:** the mobile layout.",
  ];
  const toolCall = (name, args) => chunk({ tool_calls: [{ index: 0, id: "call_" + name + "_" + Date.now(), type: "function", function: { name, arguments: JSON.stringify(args) } }] });
  const SCENARIOS = {
    plan: [
      { tool: ["update_plan", { items: [{ text: "Read the failing test", status: "done" }, { text: "Fix the date parser", status: "in_progress" }, { text: "Run the tests", status: "pending" }] }] },
      { tool: ["update_plan", { items: [{ text: "Read the failing test", status: "done" }, { text: "Fix the date parser", status: "done" }, { text: "Run the tests", status: "done" }] }] },
      { text: ["All three steps are done. The date parser now handles ISO weeks."] },
    ],
    ask: [{ tool: ["ask_user", { question: "Which branch should I base the fix on?", options: ["develop", "version-16-hotfix", "version-15-hotfix"] }] }, { text: ["Got it, using that branch."] }],
    risky: [{ tool: ["run_command", { command: "rm -rf build && git push --force origin main" }] }, { text: ["Done."] }],
    tools: [
      { tool: ["list_dir", { path: "." }] },
      { tool: ["read_file", { path: "README.md" }] },
      { tool: ["search_files", { pattern: "export", path: "src" }] },
      { tool: ["run_command", { command: "npm test" }] },
      { text: ["I listed the folder, read the README, searched for exports and ran the tests. Everything passes."] },
    ],
    stream: [{ text: LONG, delay: 180 }],
    offer: [{ text: ["The login redirect is fixed. I can also add a test for it. Should I add it?"] }],
    error: "error",
    empty: [{ text: [] }],
  };
  // Recorded CLI or API output, played back turn by turn as [delayMs, line] pairs.
  const REPLAY = window.__HARNESS_REPLAY__ || {};
  const played = {};
  function followUp(a) {
    const state = window.__HARNESS_FOLLOW_UP__;
    if (!state?.followUp(a)) return false;
    const emit = state.emit;
    setTimeout(() => emit({ type: "alter_follow_up", followUpId: a.followUpId }), 0);
    return true;
  }
  function replay(cmd, a) {
    const turn = (REPLAY[cmd] || [])[played[cmd] ?? 0];
    if (!turn) return null;
    played[cmd] = (played[cmd] ?? 0) + 1;
    const ch = callbacks.get(a.onChunk?.id);
    let index = 0;
    if (window.__HARNESS_FOLLOW_UP__) {
      window.__HARNESS_FOLLOW_UP__.runs.push({ convId: a.convId, runId: a.runId, prompt: a.prompt });
      window.__HARNESS_FOLLOW_UP__.emit = event => ch({ message: JSON.stringify(event), index: index++ });
    }
    return (async () => {
      for (const [delay, line] of turn) {
        if (cancelled.has(a.id)) break;
        if (delay instanceof Promise) await delay;
        else await sleep(delay);
        if (cmd === "codex_chat" && codexInterrupted.has(a.convId)) break;
        ch && ch({ message: line, index: index++ });
      }
      cancelled.delete(a.id);
      return null;
    })();
  }
  async function fakeModel(a) {
    const body = JSON.parse(a.body || "{}");
    const msgs = body.messages || [];
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const said = typeof lastUser?.content === "string" ? lastUser.content : (lastUser?.content || []).map((c) => c.text || "").join(" ");
    const key = (said.match(/demo (\w+)/i) || [])[1]?.toLowerCase();
    const script = SCENARIOS[key] ?? [{ text: [`This is the UI harness. Type one of these examples to see a scenario: ${Object.keys(SCENARIOS).map(name => "demo " + name).join(", ")}.`] }];
    if (script === "error") {
      await sleep(600);
      throw "HTTP 502 — " + JSON.stringify({ error: { message: "upstream unavailable", type: "api_error" } });
    }
    const since = msgs.length - 1 - [...msgs].reverse().findIndex((m) => m.role === "user");
    const step = msgs.slice(since).filter((m) => m.role === "tool").length;
    const at = script[Math.min(step, script.length - 1)];
    const ch = callbacks.get(a.onChunk?.id);
    let index = 0;
    const send = (line) => ch && ch({ message: line, index: index++ });
    cancelled.delete(a.id);
    await sleep(400);
    if (at.tool) {
      send(toolCall(at.tool[0], at.tool[1]));
      send(chunk({}, "tool_calls"));
    } else {
      for (const piece of at.text) {
        if (cancelled.has(a.id)) break;
        send(chunk({ content: piece }));
        await sleep(at.delay ?? 60);
      }
      send(chunk({}, "stop"));
    }
    send("data: [DONE]");
    return null;
  }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb, once) {
      const id = nextId++;
      callbacks.set(id, cb);
      window["_" + id] = cb;
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    convertFileSrc(p) {
      return p;
    },
    async invoke(cmd, args) {
      log.push(cmd);
      if (cmd.startsWith("app_signin")) SIGNIN.calls.push({ cmd, ...args });
      if (cmd.startsWith("plugin:event|listen")) {
        listeners.push(args);
        return nextId++;
      }
      if (cmd.startsWith("plugin:")) return null;
      const fixed = (window.__HARNESS_REPLAY__ || {}).static;
      if (fixed && cmd in fixed) {
        if (fixed[cmd]?.throws) throw fixed[cmd].throws;
        return fixed[cmd];
      }
      const f = answers[cmd];
      if (!f) return null;
      return f(args || {});
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
})();
