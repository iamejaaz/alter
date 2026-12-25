import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const load = (file, modules) => {
  const source = readFileSync(new URL("../src/lib/" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } });
  const exports = {};
  new Function("exports", "require", "localStorage", outputText)(exports, (id) => modules[id] ?? {}, { getItem: () => null, setItem() {} });
  return exports;
};
const core = { "@tauri-apps/api/core": { invoke: async (name) => (name === "edit_file" ? 1 : "ok") } };
const tools = load("tools.ts", core);
const api = load("api.ts", { ...core, "./tools": tools });

const home = "/Users/example/";
const paths = {
  card: [".zshrc", ".bash_profile", ".profile", ".ssh/authorized_keys", ".ssh", ".gitconfig", "app/.git/hooks/pre-commit", "app/.git/config",
    "app/.git/modules/lib/hooks/post-checkout", "Library/LaunchAgents/com.example.plist", ".config/fish/config.fish", ".config/autostart/x.desktop",
    ".claude/settings.json", "app/.claude/settings.local.json", "app/x/../.git//hooks/./pre-push", "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/x.bat",
    "Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1"],
  none: ["app/src/main.ts", "app/.github/workflows/ci.yml", "app/.gitignore", "app/zshrc.md", "app/.zshrc.example", "app/user.profile", "app/hooks/useChat.ts",
    ".claude/skills/demo/SKILL.md", "app/.config/settings.json", "app/.ssh-notes.md"],
};
const commands = {
  card: ["echo 'export A=1' >> ~/.zshrc", 'cat > "$HOME/.bashrc" <<EOF', "echo key | tee -a ~/.ssh/authorized_keys", "cp hook.sh .git/hooks/pre-commit", "cp key.pub ~/.ssh/",
    "ln -s ~/dotfiles/zshrc ~/.zshrc && echo ok", "sed -i '' 's/a/b/' ~/.zprofile", "perl -pi -e s/a/b/ ~/.zshrc", "mv x.plist ~/Library/LaunchAgents/", "curl -o ~/.profile https://example.com/p",
    "cd .git/hooks && cat > pre-commit", "echo x>>.zshrc", "cp 1 ~/.ssh/config 2>/dev/null", "tool >& ~/.zshrc", "if true; then cp a .git/hooks/x; fi", "dd if=a of=$HOME/.profile", "Add-Content $PROFILE 'x'", "gh release create v1", "gh release delete v1", "gh release new v1 --notes x", "gh release -R o/r create v1", "gh release --repo o/r delete v1 --yes", "git branch --force main", "cd app && git push --force",
    "gh pr -R o/r merge 1", "gh -R o/r pr merge 1", "gh pr --repo o/r merge 1", "gh pr --repo=o/r close 1", "gh issue -R o/r close 1", "gh workflow -R o/r run ci.yml", "gh -R o/r release create v1",
    "git config core.hooksPath dir", "git config --global core.hooksPath dir", "git config set core.hooksPath dir", "git config set --global core.hookspath dir", "git -C app config --file x core.sshCommand cmd", "git config core.pager cmd", "git config core.editor cmd", "git config core.fsmonitor cmd", "git config alias.st '!cmd'", "git -c core.hooksPath=dir commit", "git -c user.name=a -c 'core.pager=cmd' log", "git -c alias.st='!cmd' st",
    "git config core.pager 'less; cmd'", "git config core.editor 'true && cmd'", "git -c 'core.pager=less; cmd' log", "git -c core.pager='cat | cmd' log",
    "cp -t ~/.ssh file", "cp -rt ~/.ssh file", "cp --target-directory=~/.ssh file", "cp --target-directory ~/.ssh file", "install -t ~/.ssh file", "ln -s -t ~/.ssh file", "rsync file ~/.ssh/ --chmod=600", "scp file ~/.ssh/ -q", "Copy-Item -Destination ~/.ssh -Path file", "Copy-Item file ~/.ssh -Force",
    "Copy-Item file $PROFILE -ErrorAction Stop", "Copy-Item -DESTINATION ~/.ssh -Path file", "cp --target=~/.ssh file", "install a ~/.ssh/a -m 600", "rsync a ~/.ssh/ -e ssh", "rsync a ~/.ssh/ -e 'ssh -p 22'", "scp -r a ~/.ssh -P 22", "/bin/cp file ~/.ssh/",
    "git config core.pager 'less -FRX; cmd'", "git config core.pager 'less -kfile'", "sh -c 'git config core.hooksPath dir'", "grep -rn 'x' . && git config core.hooksPath 'dir'", "git commit -m 'x' && git config core.hooksPath dir", "echo 'grep ' ; git config core.hooksPath dir; echo ' '"],
  none: ["cat ~/.zshrc", "perl -Mstrict -ne print ~/.zshrc", "cat ~/.zshrc > /tmp/copy.txt", "cp ~/.zshrc /tmp/zshrc", "ls .git/hooks 2>/dev/null", "ssh -o StrictHostKeyChecking=no -i ~/.ssh/id example.com",
    "source ~/.zshrc && npm test > out.log", "grep -rn profile src > hits.txt", "cd ~/.ssh && ls 2>/dev/null", "git config user.name", "gh release list", "gh release view v1", "gh release -R o/r list",
    "npm install --force", "cd app && npm install --force", "echo done > .gitignore",
    "gh pr -R o/r view 1", "gh -R o/r pr list", "gh -R o/r release list", "gh issue --repo=o/r view 1", "gh workflow -R o/r view ci.yml",
    "git config core.hooksPath", "git config --global core.hooksPath 2>/dev/null", "git config core.pager || echo none", "git config --get core.pager cmd", "git config get core.editor", "git config --unset core.hooksPath", "git config --get-regexp alias.st x", "git config user.name Example", "git config core.autocrlf input", "git -c user.name=a commit", "git -c core.pager=cat log", "git -c core.pager= log", "git -c 'core.pager=cat' log", "git -c core.pager='' log", "git config core.pager 'less'", "git -c core.editor=true merge --continue", "git log --grep core.pager",
    "cp -t /tmp ~/.zshrc", "cp ~/.zshrc /tmp/zshrc -v", "rsync -t ~/.zshrc /tmp/", "scp ~/.ssh/config example.com:/tmp/ -q", "Copy-Item -Path ~/.zshrc -Destination /tmp", "Copy-Item -Destination /tmp -Path ~/.zshrc -Force",
    "cp -r src/a src/b", "/bin/cp src/a.ts src/b.ts", "cp --target=dist src/a.ts", "install -m 755 bin/a dist/a", "rsync -a src/ dist/ -e ssh", "scp a example.com:/tmp/ -i ~/.ssh/id", "Copy-Item src/a dist -ErrorAction Stop",
    "git config core.hooksPath ''", "git -c core.hooksPath= commit", "git config core.fsmonitor ''", "git -c core.fsmonitor= status", "git config core.pager 'less -FRX'", "git -c core.pager='less -R' log", "git -c 'core.pager=less -F -X' log",
    "grep -rn 'git config core.hooksPath' docs", "git commit -m 'docs: explain git config core.hooksPath dir'", "git log --grep='git config core.hooksPath dir'"],
};

test("files that run later ask in every mode, also after an earlier Always allow", async () => {
  for (const tool of ["Write", "Edit"]) {
    const first = api.localAsk("chat", tool, { file_path: home + "app/a.ts" }, "", (ask) => api.answerAsk("chat", ask, { behavior: "allow", updatedPermissions: ask.suggestions }));
    assert.equal(await first, true);
  }
  for (const [expected, list] of Object.entries(paths)) for (const path of list) for (const name of ["write_file", "edit_file"]) {
    const cards = [];
    const approve = (tool, input, description) => api.localAsk("chat", tool, input, description, (ask) => {
      cards.push(ask);
      api.answerAsk("chat", ask, { behavior: "deny" });
    });
    const result = await tools.executeTool(name, { path: home + path, content: "x", old_string: "a", new_string: "b" }, "auto", approve);
    assert.equal(cards.length, expected === "card" ? 1 : 0, `${name} ${path}`);
    assert.equal(/^User denied/.test(result), expected === "card", path);
    if (cards.length) assert.deepEqual(cards[0].suggestions, []);
  }
});

test("commands that write those files count as risky, reads do not", () => {
  for (const command of commands.card) assert.ok(tools.riskyCommand(command), command);
  for (const command of commands.none) assert.ok(!tools.riskyCommand(command), command);
});
