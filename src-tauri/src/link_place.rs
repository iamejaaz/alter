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
    for _ in 0..40 {
        let (there, real) = path.ancestors().find_map(|p| Some((p, p.canonicalize().ok()?)))?;
        let mut rest = path.strip_prefix(there).ok()?.components();
        let Some(next) = rest.next() else { return Some(real) };
        let next = real.join(next);
        path = match next.read_link() {
            Ok(link) => real.join(link).join(rest.as_path()),
            Err(_) => return Some(plain(&next.join(rest.as_path()))),
        };
    }
    None
}

fn link_place(folder: &Path, path: &str) -> Option<String> {
    let path = folder.join(path);
    if !path.is_absolute() || crate::agent_browser::on_other_computer(&path, folder) {
        return None;
    }
    let named = plain(&path);
    let named = match (named.strip_prefix(folder), folder.canonicalize()) {
        (Ok(inside), Ok(root)) => root.join(inside),
        _ => named,
    };
    let shown = |path: &Path| {
        let text = path.to_string_lossy().into_owned();
        if cfg!(windows) { text.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(text) } else { text }
    };
    let place = shown(&write_place(&path)?);
    (place != shown(&named)).then_some(place)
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
        ] {
            assert_eq!(link_place(&root, path), place, "{path}");
            assert_eq!(link_place(&root, root.join(path).to_str().unwrap()), place, "{path}");
            assert_eq!(link_place(&base.join("alias"), base.join("alias").join(path).to_str().unwrap()), place, "{path}");
        }
        assert_eq!(link_place(Path::new(""), "a.txt"), None);
        assert_eq!(link_place(Path::new(""), root.join("link.txt").to_str().unwrap()), away("b.txt"));
    }
}
