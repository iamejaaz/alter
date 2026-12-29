use serde::{Deserialize, Serialize};
use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    full: bool,
}

struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn file() -> std::path::PathBuf {
    crate::data_dir().join("window.json")
}

fn unit(scale: f64) -> f64 {
    if cfg!(target_os = "macos") { scale } else { 1.0 }
}

fn reachable(place: &Place, screens: &[Area]) -> bool {
    let (x, y) = (place.x + place.width / 2.0, place.y + 10.0);
    screens.iter().any(|s| x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height)
}

pub fn restore(window: &WebviewWindow) {
    let saved = std::fs::read(file()).ok().and_then(|text| serde_json::from_slice::<Place>(&text).ok());
    let screens: Vec<Area> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let by = unit(m.scale_factor());
            Area {
                x: m.position().x as f64 / by,
                y: m.position().y as f64 / by,
                width: m.size().width as f64 / by,
                height: m.size().height as f64 / by,
            }
        })
        .collect();
    let Some(place) = saved.filter(|p| reachable(p, &screens)) else {
        let _ = window.maximize();
        return;
    };
    if cfg!(target_os = "macos") {
        let _ = window.set_position(LogicalPosition::new(place.x, place.y));
        if !place.full {
            let _ = window.set_size(LogicalSize::new(place.width, place.height));
        }
    } else {
        let _ = window.set_position(PhysicalPosition::new(place.x, place.y));
        let _ = window.set_size(PhysicalSize::new(place.width, place.height));
    }
    if place.full {
        let _ = window.maximize();
    }
}

pub fn save(window: &WebviewWindow) {
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(at), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else {
        return;
    };
    let by = unit(scale);
    let place = Place {
        x: at.x as f64 / by,
        y: at.y as f64 / by,
        width: size.width as f64 / by,
        height: size.height as f64 / by,
        full: window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false),
    };
    if let Ok(text) = serde_json::to_vec(&place) {
        let _ = std::fs::write(file(), text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_from_an_unplugged_screen_is_not_reachable() {
        let place = |x, y| Place { x, y, width: 1200.0, height: 800.0, full: false };
        let screens = [Area { x: 0.0, y: 0.0, width: 1728.0, height: 1117.0 }, Area { x: -1920.0, y: 0.0, width: 1920.0, height: 1080.0 }];
        assert!(reachable(&place(100.0, 50.0), &screens));
        assert!(reachable(&place(-1500.0, 20.0), &screens));
        assert!(!reachable(&place(-1500.0, 20.0), &screens[..1]));
        assert!(!reachable(&place(100.0, 1200.0), &screens));
        assert!(!reachable(&place(0.0, 0.0), &[]));
    }
}
