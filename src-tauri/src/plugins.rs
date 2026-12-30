use std::path::{Path, PathBuf};

pub(crate) const OWNER: &str = ".alter-plugin";
const ONCE_BUNDLED: [&str; 3] = ["frappe-debugging", "frappe-support-diagnosis", "frappe-pr-review"];

#[derive(serde::Serialize, Default)]
pub struct Plugin {
    name: String,
    title: String,
    description: String,
    version: String,
    source: String,
    skills: Vec<String>,
    sites: Vec<String>,
    skipped: Vec<String>,
    replaced: Vec<String>,
    page: Option<crate::plugin_page::Page>,
}

const OFFICIAL: [&str; 2] = ["https://github.com/iamejaaz/alter-frappe", "https://github.com/iamejaaz/alter-frappe-support"];

fn source(root: &Path, name: &str) -> String {
    let old = root.join(name).join(".alter-source");
    std::fs::read_to_string(source_file(root, name)).ok()
        .or_else(|| std::fs::read_to_string(&old).ok().filter(|_| old.symlink_metadata().is_ok_and(|meta| meta.is_file())))
        .unwrap_or_default().trim().to_string()
}

fn official(root: &Path, name: &str) -> bool {
    let source = source(root, name).to_lowercase().replace("git@github.com:", "https://github.com/");
    OFFICIAL.contains(&source.trim().trim_end_matches('/').trim_end_matches(".git"))
}

fn root() -> PathBuf {
    crate::bridge::alter_skills_dir().with_file_name("plugins")
}

pub(crate) fn skills_home() -> Result<PathBuf, String> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".claude/skills")).ok_or_else(|| "No home folder.".into())
}

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(dir).args(args).env("GIT_TERMINAL_PROMPT", "0");
    let out = crate::run_within(&mut cmd, crate::bridge::CLI_SECS).map_err(crate::worktree::not_run)?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(reason(&String::from_utf8_lossy(&out.stderr)))
    }
}

fn reason(err: &str) -> String {
    if ["could not read Username", "Authentication failed", "Repository not found", "Permission denied", "Host key verification failed"].iter().any(|sign| err.contains(sign)) {
        return "Git could not open this repository. Check the link. If the repository is private, sign in to Git on this computer first.".into();
    }
    let last = |signs: &[&str]| err.lines().rev().find(|line| signs.iter().any(|sign| line.starts_with(sign)));
    last(&["ssh:"]).or_else(|| last(&["fatal:", "ERROR:"])).or_else(|| err.lines().last()).unwrap_or("git failed").trim().to_string()
}

fn folder_name(source: &str) -> Result<String, String> {
    let last = source.trim().trim_end_matches('/').trim_end_matches(".git").rsplit(['/', '\\', ':']).next().unwrap_or_default();
    let name: String = last.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).collect();
    if name.is_empty() || name.starts_with('.') {
        return Err("Enter a Git repository link or a folder.".into());
    }
    Ok(name.to_lowercase())
}

fn allowed(source: &str) -> bool {
    let source = source.trim();
    source.starts_with("https://") || source.starts_with("git@") || source.starts_with("ssh://") || Path::new(source).is_absolute()
}

fn real_dir(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_dir())
}

fn source_file(root: &Path, name: &str) -> PathBuf {
    root.join(format!(".{name}.source"))
}

pub(crate) fn copy(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)?.flatten() {
        let kind = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if kind.is_dir() {
            copy(&entry.path(), &to)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

fn only_a_skill(skill: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(skill.join(".claude-plugin")) {
        Err(e) if !matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => Err(e),
        _ => Ok(()),
    }
}

pub fn tidy() {
    for skill in skills_home().and_then(|home| std::fs::read_dir(home).map_err(|e| e.to_string())).into_iter().flatten().flatten() {
        if real_dir(&skill.path()) && skill.path().join(OWNER).symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            let _ = only_a_skill(&skill.path());
        }
    }
}

fn owned(skill: &Path, plugin: &str) -> bool {
    std::fs::read_to_string(skill.join(OWNER)).is_ok_and(|owner| owner.trim() == plugin)
}

fn kept(root: &Path, skill: &str) -> PathBuf {
    root.join(".replaced").join(skill)
}

fn keep(root: &Path, skill: &str, from: &Path) -> Result<(), String> {
    let to = kept(root, skill);
    if to.symlink_metadata().is_ok() {
        std::fs::rename(&to, to.with_file_name(format!("{skill}-{}", uuid::Uuid::new_v4()))).map_err(|e| e.to_string())?;
    }
    std::fs::create_dir_all(root.join(".replaced")).and_then(|()| std::fs::rename(from, &to))
        .map_err(|e| format!("Couldn't keep your own copy of {skill}: {e}"))
}

fn give_back(root: &Path, home: &Path, skill: &str) -> Result<(), String> {
    let to = home.join(skill);
    let own = kept(root, skill);
    if own.symlink_metadata().is_err() {
        return std::fs::remove_dir_all(&to).map_err(|e| e.to_string());
    }
    let old = own.with_file_name(format!("{skill}-{}", uuid::Uuid::new_v4()));
    std::fs::rename(&to, &old).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&own, &to) {
        let _ = std::fs::rename(&old, &to);
        return Err(format!("Couldn't put your own copy of {skill} back: {e}"));
    }
    let _ = std::fs::remove_dir_all(old);
    Ok(())
}

fn sync(dir: &Path, name: &str, home: &Path) -> Result<(Vec<String>, Vec<String>), String> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir.join("skills")).into_iter().flatten().flatten() {
        if real_dir(&entry.path()) && entry.path().join("SKILL.md").symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            found.push(entry.file_name().to_string_lossy().into_owned());
        }
    }
    found.sort();
    for entry in std::fs::read_dir(home).into_iter().flatten().flatten() {
        let skill = entry.file_name().to_string_lossy().into_owned();
        if owned(&entry.path(), name) && !found.contains(&skill) {
            if let Some(root) = dir.parent() {
                give_back(root, home, &skill)?;
            }
        }
    }
    let mut skipped = Vec::new();
    let mut replaced = Vec::new();
    for skill in &found {
        let to = home.join(skill);
        if to.exists() && !owned(&to, name) && (to.join(OWNER).exists() || !ONCE_BUNDLED.contains(&skill.as_str()) || !dir.parent().is_some_and(|root| official(root, name))) {
            skipped.push(skill.clone());
            continue;
        }
        let from = dir.join("skills").join(skill);
        if let Err(e) = std::fs::remove_file(from.join(OWNER)) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("Couldn't install the skill {skill}: {e}"));
            }
        }
        if let Some(root) = dir.parent().filter(|_| to.exists() && !owned(&to, name)) {
            keep(root, skill, &to)?;
            replaced.push(skill.clone());
        }
        let _ = std::fs::remove_dir_all(&to);
        let written = std::fs::create_dir_all(&to).and_then(|()| std::fs::write(to.join(OWNER), name)).and_then(|()| copy(&from, &to)).and_then(|()| only_a_skill(&to)).and_then(|()| std::fs::write(to.join(OWNER), name));
        if let Err(e) = written {
            if let Some(root) = dir.parent() {
                let _ = give_back(root, home, skill);
            }
            return Err(format!("Couldn't install the skill {skill}: {e}"));
        }
    }
    Ok((skipped, replaced))
}

fn describe(dir: &Path, name: &str, home: &Path) -> Plugin {
    let manifest: serde_json::Value = [".claude-plugin/plugin.json", "plugin.json"].iter()
        .find_map(|file| std::fs::read_to_string(dir.join(file)).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .unwrap_or_default();
    let field = |key: &str| manifest[key].as_str().unwrap_or_default().to_string();
    let mut skills: Vec<String> = std::fs::read_dir(home).into_iter().flatten().flatten()
        .filter(|entry| owned(&entry.path(), name))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    skills.sort();
    let title = Some(field("name")).filter(|title| !title.is_empty()).unwrap_or_else(|| name.to_string());
    Plugin {
        name: name.to_string(),
        page: crate::plugin_page::read(&manifest, name, &title, dir.parent().is_some_and(|root| official(root, name))),
        title,
        description: field("description"),
        version: field("version"),
        source: dir.parent().map(|root| source(root, name)).unwrap_or_default(),
        sites: Vec::new(),
        skills,
        skipped: Vec::new(),
        replaced: Vec::new(),
    }
}

fn same_place(source: &str) -> String {
    source.trim().trim_end_matches('/').trim_end_matches(".git").to_string()
}

fn installed_from(root: &Path, name: &str) -> Option<String> {
    let dir = root.join(name);
    if !dir.exists() {
        return None;
    }
    let saved = source(root, name);
    Some(if saved.is_empty() && dir.join(".git").exists() { git(&dir, &["remote", "get-url", "origin"]).unwrap_or_default() } else { saved })
}

fn take_folder(root: &Path, name: &str, from: &Path) -> Result<(), String> {
    if !real_dir(&from.join("skills")) {
        return Err(if from.is_dir() { "This folder has no skills folder, so it is not a plugin.".into() } else { format!("The folder {} was not found.", from.display()) });
    }
    let (fresh, old, dir) = (root.join(format!(".{name}.new")), root.join(format!(".{name}.old")), root.join(name));
    let _ = std::fs::remove_dir_all(&fresh);
    let _ = std::fs::remove_dir_all(&old);
    let copied = (|| {
        copy(&from.join("skills"), &fresh.join("skills"))?;
        if real_dir(&from.join(".claude-plugin")) {
            copy(&from.join(".claude-plugin"), &fresh.join(".claude-plugin"))?;
        }
        if from.join("plugin.json").symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            std::fs::copy(from.join("plugin.json"), fresh.join("plugin.json"))?;
        }
        if dir.exists() {
            std::fs::rename(&dir, &old)?;
        }
        std::fs::rename(&fresh, &dir).inspect_err(|_| {
            let _ = std::fs::rename(&old, &dir);
        })
    })();
    let _ = std::fs::remove_dir_all(&fresh);
    copied.map_err(|e| format!("Couldn't copy this folder: {e}"))?;
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

fn slug(title: &str) -> String {
    let dashed: String = title.trim().chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    dashed.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-").chars().take(40).collect::<String>().trim_end_matches('-').to_string()
}

fn create(base: &Path, title: &str) -> Result<PathBuf, String> {
    let title = title.trim();
    let name = slug(title);
    if name.is_empty() {
        return Err("Use a name with English letters or digits.".into());
    }
    let dir = base.join(&name);
    if dir.exists() {
        return Err(format!("{} already exists. Paste this path in Add a plugin to install it.", dir.display()));
    }
    let manifest = serde_json::json!({
        "name": title, "description": "What this plugin helps with", "version": "0.1.0",
        "settings": { "title": title, "sections": [{ "title": "Account", "fields": [
            { "key": "site", "label": "Site", "type": "text", "placeholder": "https://example.com" },
            { "key": "token", "label": "Token", "type": "secret" },
        ] }] },
    });
    let (site, token) = (crate::plugin_page::env_name(&name, "site"), crate::plugin_page::env_name(&name, "token"));
    let skill = format!("---\nname: {name}\ndescription: {}\n---\n\nWrite here what the agent should do.\n\nThe settings page of this plugin gives scripts these environment variables: `{site}` and `{token}`. Never print a secret.\n", serde_json::json!(format!("Use for tasks about {title}.")));
    let readme = format!("# {title}\n\nA plugin for Alter.\n\n- `.claude-plugin/plugin.json` holds the name and the settings page.\n- `skills/{name}/SKILL.md` tells the agent what to do.\n\nField types: `text`, `secret`, `folder`, `switch` and `choice`. A choice needs `options`, each with a `value` and a `label`.\n\nA field with the key `site` reaches scripts as `{site}`.\n\nAfter a change, open Settings, Plugins and choose Update to see it.\n");
    let write = |file: &str, text: String| {
        let path = dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap_or(&dir))?;
        std::fs::write(path, text)
    };
    write(".claude-plugin/plugin.json", format!("{manifest:#}\n"))
        .and_then(|_| write(&format!("skills/{name}/SKILL.md"), skill))
        .and_then(|_| write("README.md", readme))
        .map_err(|e| e.to_string())?;
    Ok(dir)
}

const NO_SKILLS: &str = "This repository has no skills folder, so it is not a plugin.";

fn update(dir: &Path) -> Result<(), String> {
    git(dir, &["fetch", "--depth", "1", "origin", "HEAD"])?;
    if git(dir, &["cat-file", "-t", "FETCH_HEAD:skills"]).ok().as_deref() != Some("tree") {
        return Err(NO_SKILLS.into());
    }
    git(dir, &["reset", "--hard", "FETCH_HEAD"]).map(|_| ())
}

fn install(root: &Path, home: &Path, source: &str) -> Result<Plugin, String> {
    let source = source.trim();
    if !allowed(source) {
        return Err("Enter a Git repository link that starts with https:// or git@, or a full folder path.".into());
    }
    let name = folder_name(source)?;
    let dir = root.join(&name);
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    if installed_from(root, &name).is_some_and(|from| same_place(&from) != same_place(source)) {
        return Err(format!("Another plugin named {name} is already installed. Remove it first."));
    }
    if Path::new(source).is_absolute() {
        take_folder(root, &name, Path::new(source))?;
    } else if dir.join(".git").exists() {
        update(&dir)?;
    } else {
        let _ = std::fs::remove_dir_all(&dir);
        git(root, &["clone", "--depth", "1", "--", source, &name])?;
    }
    if !real_dir(&dir.join("skills")) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(NO_SKILLS.into());
    }
    std::fs::write(source_file(root, &name), source).map_err(|e| e.to_string())?;
    let (skipped, replaced) = sync(&dir, &name, home)?;
    Ok(Plugin { skipped, replaced, ..describe(&dir, &name, home) })
}

fn remove(root: &Path, home: &Path, name: &str) -> Result<(), String> {
    let name = folder_name(name)?;
    for entry in std::fs::read_dir(home).into_iter().flatten().flatten() {
        if owned(&entry.path(), &name) {
            give_back(root, home, &entry.file_name().to_string_lossy())?;
        }
    }
    let _ = std::fs::remove_file(source_file(root, &name));
    match std::fs::remove_dir_all(root.join(&name)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub async fn plugin_install(source: String) -> Result<Plugin, String> {
    let home = skills_home()?;
    install(&root(), &home, &source).map(|plugin| with_sites(plugin, &home))
}

#[tauri::command]
pub async fn plugin_remove(name: String) -> Result<(), String> {
    remove(&root(), &skills_home()?, &name)
}

#[tauri::command]
pub async fn plugin_create(title: String) -> Result<String, String> {
    let home = std::env::var_os("HOME").ok_or("No home folder.")?;
    create(&PathBuf::from(home).join("Alter plugins"), &title).map(|dir| dir.to_string_lossy().into_owned())
}

pub fn pages() -> std::collections::BTreeMap<String, crate::plugin_page::Page> {
    listed().into_iter().filter_map(|plugin| Some((plugin.name, plugin.page?))).collect()
}

fn with_sites(plugin: Plugin, home: &Path) -> Plugin {
    Plugin { sites: crate::panels::sites(home, &plugin.skills), ..plugin }
}

#[tauri::command]
pub fn plugin_list() -> Vec<Plugin> {
    let Ok(home) = skills_home() else { return Vec::new() };
    listed().into_iter().map(|plugin| with_sites(plugin, &home)).collect()
}

fn listed() -> Vec<Plugin> {
    let Ok(home) = skills_home() else { return Vec::new() };
    let mut list: Vec<Plugin> = std::fs::read_dir(root()).into_iter().flatten().flatten()
        .filter(|entry| real_dir(&entry.path().join("skills")))
        .map(|entry| describe(&entry.path(), &entry.file_name().to_string_lossy(), &home))
        .collect();
    list.sort_by(|a, b| a.title.cmp(&b.title));
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_updates_and_removes_only_its_own_skills() {
        let base = std::env::temp_dir().join(format!("alter-plugin-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (repo, root, home) = (base.join("Example-Plugin"), base.join("plugins"), base.join("skills"));
        for (file, text) in [
            (".claude-plugin/plugin.json", r#"{"name":"Example","description":"Two skills","version":"1.0.0"}"#),
            ("skills/one/SKILL.md", "one"),
            ("skills/one/scripts/run.sh", "echo one"),
            ("skills/one/.claude-plugin/plugin.json", "{}"),
            ("skills/two/SKILL.md", "two"),
            ("skills/notes/README.md", "not a skill"),
        ] {
            std::fs::create_dir_all(repo.join(file).parent().unwrap()).unwrap();
            std::fs::write(repo.join(file), text).unwrap();
        }
        git(&repo, &["init", "-q"]).unwrap();
        git(&repo, &["add", "."]).unwrap();
        git(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one"]).unwrap();
        std::fs::create_dir_all(home.join("two")).unwrap();
        std::fs::write(home.join("two/SKILL.md"), "mine").unwrap();

        assert!(install(&root, &home, "http://example.com/x").is_err());
        let plugin = install(&root, &home, repo.to_str().unwrap()).unwrap();
        assert_eq!((plugin.name.as_str(), plugin.title.as_str(), plugin.version.as_str()), ("example-plugin", "Example", "1.0.0"));
        assert!(home.join("one/scripts/run.sh").is_file() && !home.join("one/.claude-plugin").exists());
        assert_eq!((plugin.skills, plugin.skipped), (vec!["one".to_string()], vec!["two".to_string()]));
        assert_eq!(std::fs::read_to_string(home.join("one/scripts/run.sh")).unwrap(), "echo one");
        assert_eq!(std::fs::read_to_string(home.join("two/SKILL.md")).unwrap(), "mine");
        assert!(!home.join("notes").exists());
        std::fs::write(root.join("example-plugin/.alter-source"), OFFICIAL[0]).unwrap();
        assert!(!official(&root, "example-plugin"));
        std::fs::write(source_file(&root, "example-plugin"), format!("{}.git", OFFICIAL[0])).unwrap();
        assert!(official(&root, "example-plugin"));

        assert!(install(&root, &home, repo.to_str().unwrap()).is_err());
        std::fs::write(source_file(&root, "example-plugin"), repo.to_str().unwrap()).unwrap();

        std::fs::remove_dir_all(repo.join("skills/one")).unwrap();
        std::fs::create_dir_all(repo.join("skills/three")).unwrap();
        std::fs::write(repo.join("skills/three/SKILL.md"), "three").unwrap();
        git(&repo, &["add", "-A"]).unwrap();
        git(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "two"]).unwrap();
        assert_eq!(install(&root, &home, repo.to_str().unwrap()).unwrap().skills, vec!["three".to_string()]);
        assert!(!home.join("one").exists());
        std::fs::rename(&repo, base.join("moved")).unwrap();
        assert!(install(&root, &home, repo.to_str().unwrap()).is_err());
        assert!(root.join("example-plugin/skills/three").exists());

        remove(&root, &home, "example-plugin").unwrap();
        assert!(!home.join("three").exists() && !root.join("example-plugin").exists());
        assert_eq!(std::fs::read_to_string(home.join("two/SKILL.md")).unwrap(), "mine");
        std::fs::remove_dir_all(&base).unwrap();
    }
    #[test]
    fn an_update_without_skills_keeps_the_installed_version() {
        let base = std::env::temp_dir().join(format!("alter-plugin-update-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (repo, dir) = (base.join("example"), base.join("plugins/example"));
        let commit = || {
            git(&repo, &["add", "-A"]).unwrap();
            git(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "next"]).unwrap();
        };
        std::fs::create_dir_all(repo.join("skills/one")).unwrap();
        std::fs::write(repo.join("skills/one/SKILL.md"), "one").unwrap();
        git(&repo, &["init", "-q"]).unwrap();
        commit();
        let link = format!("file://{}{}", if cfg!(windows) { "/" } else { "" }, repo.to_string_lossy().replace('\\', "/"));
        git(&base, &["clone", "-q", "--depth", "1", "--", &link, "plugins/example"]).unwrap();

        std::fs::rename(repo.join("skills"), repo.join("moved")).unwrap();
        commit();
        assert_eq!(update(&dir), Err(NO_SKILLS.into()));
        assert_eq!(std::fs::read_to_string(dir.join("skills/one/SKILL.md")).unwrap(), "one");

        std::fs::rename(repo.join("moved"), repo.join("skills")).unwrap();
        std::fs::write(repo.join("skills/one/SKILL.md"), "two").unwrap();
        git(&repo, &["branch", "-m", "renamed"]).unwrap();
        commit();
        update(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("skills/one/SKILL.md")).unwrap(), "two");
        std::fs::remove_dir_all(&base).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn links_in_a_plugin_are_not_followed() {
        let base = std::env::temp_dir().join(format!("alter-plugin-link-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (repo, root, home) = (base.join("linked"), base.join("plugins"), base.join("skills"));
        std::fs::create_dir_all(repo.join("skills/real")).unwrap();
        std::fs::create_dir_all(base.join("outside")).unwrap();
        std::fs::write(repo.join("skills/real/SKILL.md"), "real").unwrap();
        std::fs::write(base.join("outside/SKILL.md"), "private").unwrap();
        std::fs::write(base.join("kept.txt"), "kept").unwrap();
        std::os::unix::fs::symlink("../../outside", repo.join("skills/away")).unwrap();
        std::os::unix::fs::symlink("../../kept.txt", repo.join(".alter-source")).unwrap();
        git(&repo, &["init", "-q"]).unwrap();
        git(&repo, &["add", "."]).unwrap();
        git(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one"]).unwrap();

        let plugin = install(&root, &home, repo.to_str().unwrap()).unwrap();
        assert_eq!(plugin.skills, ["real"]);
        assert_eq!(plugin.source, repo.to_str().unwrap());
        assert!(!home.join("away").exists());
        assert_eq!(std::fs::read_to_string(base.join("kept.txt")).unwrap(), "kept");
        remove(&root, &home, "linked").unwrap();
        assert!(!source_file(&root, "linked").exists());

        std::fs::remove_dir_all(repo.join("skills")).unwrap();
        std::os::unix::fs::symlink("../outside", repo.join("skills")).unwrap();
        git(&repo, &["add", "-A"]).unwrap();
        git(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "two"]).unwrap();
        assert!(install(&root, &home, repo.to_str().unwrap()).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_plugin_folder_keeps_its_own_name() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("alter-plugin-name-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (from, root, home) = (base.join("example"), base.join("plugins"), base.join("skills"));
        let skill = from.join("skills/one");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(skill.join("SKILL.md"), "one").unwrap();
        std::fs::write(skill.join(OWNER), "alter-frappe").unwrap();
        std::fs::set_permissions(skill.join(OWNER), std::fs::Permissions::from_mode(0o444)).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(source_file(&root, "alter-frappe"), OFFICIAL[0]).unwrap();
        assert_eq!(install(&root, &home, from.to_str().unwrap()).unwrap().skills, ["one"]);
        assert!(owned(&home.join("one"), "example"));

        std::fs::write(skill.join("blocked"), "").unwrap();
        install(&root, &home, from.to_str().unwrap()).unwrap();
        std::fs::set_permissions(root.join("example/skills/one/blocked"), std::fs::Permissions::from_mode(0)).unwrap();
        assert!(sync(&root.join("example"), "example", &home).is_err());
        assert!(!home.join("one").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }
    #[test]
    fn a_new_plugin_installs_with_its_page_and_gives_back_a_replaced_skill() {
        let base = std::env::temp_dir().join(format!("alter-plugin-new-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (root, home) = (base.join("plugins"), base.join("skills"));
        assert!(create(&base, "  ").is_err());
        let dir = create(&base, "My \"first\" plugin").unwrap();
        assert!(dir.ends_with("my-first-plugin") && create(&base, "my first plugin").is_err());
        let plugin = install(&root, &home, dir.to_str().unwrap()).unwrap();
        assert_eq!((plugin.title.as_str(), plugin.skills), ("My \"first\" plugin", vec!["my-first-plugin".to_string()]));
        assert_eq!(plugin.page.unwrap().sections[0].fields[1].env, "PLUGIN_MY_FIRST_PLUGIN_TOKEN");

        let support = root.join("alter-frappe-support");
        let own = home.join(ONCE_BUNDLED[1]);
        for (folder, text) in [(support.join("skills").join(ONCE_BUNDLED[1]), "new"), (own.clone(), "mine")] {
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join("SKILL.md"), text).unwrap();
        }
        std::fs::write(source_file(&root, "alter-frappe-support"), OFFICIAL[1]).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            symlink(base.join("elsewhere"), own.join("linked")).unwrap();
            let blocked = support.join("skills").join(ONCE_BUNDLED[1]).join("blocked");
            std::fs::write(&blocked, "").unwrap();
            std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0)).unwrap();
            assert!(sync(&support, "alter-frappe-support", &home).is_err());
            assert_eq!(std::fs::read_to_string(own.join("SKILL.md")).unwrap(), "mine");
            std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        assert_eq!(sync(&support, "alter-frappe-support", &home).unwrap(), (vec![], vec![ONCE_BUNDLED[1].to_string()]));
        assert_eq!(sync(&support, "alter-frappe-support", &home).unwrap(), (vec![], vec![]));
        assert_eq!(std::fs::read_to_string(own.join("SKILL.md")).unwrap(), "new");
        let shipped = support.join("skills").join(ONCE_BUNDLED[1]);
        std::fs::rename(&shipped, base.join("dropped")).unwrap();
        sync(&support, "alter-frappe-support", &home).unwrap();
        assert_eq!(std::fs::read_to_string(own.join("SKILL.md")).unwrap(), "mine");
        std::fs::rename(base.join("dropped"), &shipped).unwrap();
        sync(&support, "alter-frappe-support", &home).unwrap();
        remove(&root, &home, "alter-frappe-support").unwrap();
        assert_eq!(std::fs::read_to_string(own.join("SKILL.md")).unwrap(), "mine");
        #[cfg(unix)]
        assert!(own.join("linked").symlink_metadata().is_ok());
        assert_eq!(std::fs::read_dir(root.join(".replaced")).unwrap().count(), 0);
        std::fs::remove_dir_all(&base).unwrap();
    }
    #[test]
    #[ignore = "clones the public plugin repositories"]
    fn official_plugins_install() {
        let base = std::env::temp_dir().join(format!("alter-plugin-live-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (root, home) = (base.join("plugins"), base.join("skills"));
        std::fs::create_dir_all(home.join("frappe-debugging")).unwrap();
        std::fs::write(home.join("frappe-debugging/SKILL.md"), "old").unwrap();
        let frappe = install(&root, &home, "https://github.com/iamejaaz/alter-frappe").unwrap();
        assert!(frappe.skills.contains(&"frappe-bench-setup".to_string()) && frappe.skills.contains(&"frappe-debugging".to_string()), "{:?}", frappe.skills);
        assert!(frappe.skipped.is_empty());
        assert_ne!(std::fs::read_to_string(home.join("frappe-debugging/SKILL.md")).unwrap(), "old");
        let support = install(&root, &home, "https://github.com/iamejaaz/alter-frappe-support").unwrap();
        assert_eq!(support.skills, ["frappe-support-diagnosis", "frappe-support-reply"]);
        assert!(home.join("frappe-support-diagnosis/prompts.json").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }
}
