use std::path::{Path, PathBuf};

fn plain(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        if part == std::path::Component::ParentDir { out.pop(); } else { out.push(part); }
    }
    out
}

fn write_place(path: &Path) -> Option<PathBuf> {
    let mut path = path.to_path_buf();
    let mut links = 0;
    while links < 40 {
        let (there, real) = path.ancestors().find_map(|p| Some((p, p.canonicalize().ok()?)))?;
        let mut rest = path.strip_prefix(there).ok()?.components();
        let Some(next) = rest.next() else { return Some(real) };
        let next = real.join(next);
        path = match next.read_link() {
            Ok(link) => {
                links += 1;
                real.join(link).join(rest.as_path())
            }
            Err(_) => {
                let mut place = next;
                while place != real {
                    match rest.next() {
                        Some(std::path::Component::ParentDir) => { place.pop(); }
                        Some(part) => place.push(part),
                        None => return Some(plain(&place)),
                    }
                }
                real.join(rest.as_path())
            }
        };
    }
    None
}

fn shown(path: &Path) -> String {
    let text = crate::panel_limits::plain(path);
    text.strip_prefix(r"\\?\UNC\").map(|share| format!(r"\\{share}")).unwrap_or(text)
}

fn link_place(folder: &Path, path: &str) -> Option<String> {
    let path = folder.join(path);
    if !path.is_absolute() || crate::agent_browser::on_other_computer(&path, folder) {
        return None;
    }
    let flat = plain(&path);
    let (named, above) = match (flat.strip_prefix(folder), folder.canonicalize()) {
        (Ok(inside), Ok(root)) => (root.join(inside), folder),
        _ => (flat.clone(), Path::new("")),
    };
    if path == flat && !path.ancestors().take_while(|part| *part != above).any(Path::is_symlink) {
        return None;
    }
    let (place, named) = (shown(&write_place(&path)?), shown(&named));
    let system_link = cfg!(target_os = "macos") && place.strip_prefix("/private") == Some(named.as_str());
    (place != named && !system_link).then_some(place)
}

#[tauri::command]
pub async fn link_places(folder: Option<String>, paths: Vec<String>) -> Vec<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = PathBuf::from(folder.unwrap_or_default());
        paths.iter().map(|path| link_place(&folder, path)).collect()
    }).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_real_place_is_written_as_windows_shows_it() {
        for (path, text) in [
            (r"\\?\C:\w\a.txt", r"C:\w\a.txt"), (r"\\?\UNC\server\share\a.txt", r"\\server\share\a.txt"),
            (r"\\server\share\a.txt", r"\\server\share\a.txt"), ("/w/a.txt", "/w/a.txt"),
        ] {
            assert_eq!(shown(Path::new(path)), text);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_change_through_a_link_names_the_real_file() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().canonicalize().unwrap();
        let (root, away) = (base.join("project"), base.join("away"));
        for dir in [root.join("src"), away.clone()] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(root.join("src/a.txt"), "").unwrap();
        std::fs::write(away.join("b.txt"), "").unwrap();
        symlink(away.join("b.txt"), root.join("link.txt")).unwrap();
        symlink("../away", root.join("dir")).unwrap();
        symlink("later.txt", away.join("soon.txt")).unwrap();
        symlink("dir/soon.txt", root.join("new.txt")).unwrap();
        symlink("loop.txt", root.join("loop.txt")).unwrap();
        symlink(&root, base.join("alias")).unwrap();
        let away = |name: &str| Some(away.join(name).to_string_lossy().into_owned());
        for (path, place) in [
            ("src/a.txt", None), ("src/deep/new.txt", None), ("src/../src/a.txt", None), ("loop.txt", None), ("/dev/null/x", None),
            ("link.txt", away("b.txt")), ("dir/b.txt", away("b.txt")), ("dir/deep/c.txt", away("deep/c.txt")), ("new.txt", away("later.txt")),
            ("new/../link.txt", away("b.txt")), ("new/../dir/c.txt", away("c.txt")), ("new/../src/a.txt", None),
            ("new/../dir/../away/c.txt", away("c.txt")), ("new/deep/../../link.txt", away("b.txt")), (&("new/../".repeat(50) + "link.txt"), away("b.txt")),
        ] {
            assert_eq!(link_place(&root, path), place, "{path}");
            assert_eq!(link_place(&root, root.join(path).to_str().unwrap()), place, "{path}");
            assert_eq!(link_place(&base.join("alias"), base.join("alias").join(path).to_str().unwrap()), place, "{path}");
        }
        assert_eq!(link_place(&base.join("alias"), "../alias/src/a.txt"), None);
        assert_eq!(link_place(&base.join("alias"), "../away/b.txt"), None);
        assert_eq!(link_place(&root, base.join("alias/src/a.txt").to_str().unwrap()), Some(root.join("src/a.txt").to_string_lossy().into_owned()));
        assert_eq!(link_place(Path::new(""), "a.txt"), None);
        assert_eq!(link_place(Path::new(""), root.join("link.txt").to_str().unwrap()), away("b.txt"));
    }
}
