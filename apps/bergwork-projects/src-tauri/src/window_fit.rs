//! Fenster beim Start an den Bildschirm anpassen: Die Startgröße (tauri.conf.json, 1440 × 900) ist größer als viele
//! Büro-Laptops (1366 × 768, 125 % Skalierung). Ohne Anpassung ragt das Fenster über den Rand – samt den eigenen
//! Fensterknöpfen oben rechts. Passt es nicht, wird es auf den Arbeitsbereich (ohne Taskleiste) verkleinert und
//! zentriert; ist selbst die Mindestgröße zu groß, sinkt sie auf den Arbeitsbereich und das Fenster wird maximiert.

use tauri::{PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

/// Rand zum Bildschirm in Prozent des Arbeitsbereichs (das Fenster soll als Fenster erkennbar bleiben)
const FILL: f64 = 0.94;

#[derive(Debug, PartialEq)]
pub enum Fit {
    Keep,
    Resize { x: i32, y: i32, width: u32, height: u32 },
    Maximize { min_width: u32, min_height: u32 },
}

/// Alles in physischen Pixeln. `frame` = Außen- minus Innengröße (unsichtbarer Rahmen für Schatten/Größenänderung).
pub fn fit(work: (i32, i32, u32, u32), inner: (u32, u32), frame: (u32, u32), min: (u32, u32)) -> Fit {
    let (wx, wy, ww, wh) = work;
    let avail = (ww.saturating_sub(frame.0), wh.saturating_sub(frame.1));
    if inner.0 <= avail.0 && inner.1 <= avail.1 {
        return Fit::Keep;
    }
    let width = inner.0.min((avail.0 as f64 * FILL) as u32);
    let height = inner.1.min((avail.1 as f64 * FILL) as u32);
    if width < min.0 || height < min.1 {
        return Fit::Maximize { min_width: min.0.min(avail.0), min_height: min.1.min(avail.1) };
    }
    let x = wx + (ww as i32 - (width + frame.0) as i32) / 2;
    let y = wy + (wh as i32 - (height + frame.1) as i32) / 2;
    Fit::Resize { x, y, width, height }
}

pub fn apply<R: Runtime>(window: &WebviewWindow<R>, min_logical: (f64, f64)) {
    let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) else { return };
    let (Ok(inner), Ok(outer)) = (window.inner_size(), window.outer_size()) else { return };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let work = (area.position.x, area.position.y, area.size.width, area.size.height);
    let frame = (outer.width.saturating_sub(inner.width), outer.height.saturating_sub(inner.height));
    let min = ((min_logical.0 * scale) as u32, (min_logical.1 * scale) as u32);
    match fit(work, (inner.width, inner.height), frame, min) {
        Fit::Keep => {}
        Fit::Resize { x, y, width, height } => {
            let _ = window.set_size(PhysicalSize::new(width, height));
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
        Fit::Maximize { min_width, min_height } => {
            let _ = window.set_min_size(Some(PhysicalSize::new(min_width, min_height)));
            let _ = window.maximize();
        }
    }
}

/// Lage behalten, aber ganz in den Arbeitsbereich schieben (Projektfenster, das aus der Seitenleiste gezogen wurde:
/// es beginnt am Zeiger, darf aber nicht über den Bildschirmrand ragen)
pub fn clamp(work: (i32, i32, u32, u32), pos: (i32, i32), outer: (u32, u32)) -> (i32, i32, u32, u32) {
    let (wx, wy, ww, wh) = work;
    let width = outer.0.min(ww);
    let height = outer.1.min(wh);
    let x = pos.0.clamp(wx, wx + (ww - width) as i32);
    let y = pos.1.clamp(wy, wy + (wh - height) as i32);
    (x, y, width, height)
}

pub fn apply_keep_position<R: Runtime>(window: &WebviewWindow<R>, min_logical: (f64, f64)) {
    let Ok(pos) = window.outer_position() else { return };
    // Bildschirm unter der Zielposition (current_monitor kennt das noch unsichtbare Fenster nicht überall)
    let monitor = window
        .available_monitors()
        .ok()
        .and_then(|list| {
            list.into_iter().find(|m| {
                let a = m.work_area();
                pos.x >= a.position.x && pos.y >= a.position.y - 40 && pos.x < a.position.x + a.size.width as i32 && pos.y < a.position.y + a.size.height as i32
            })
        })
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let (Ok(inner), Ok(outer)) = (window.inner_size(), window.outer_size()) else { return };
    let area = monitor.work_area();
    let work = (area.position.x, area.position.y, area.size.width, area.size.height);
    let (x, y, width, height) = clamp(work, (pos.x, pos.y), (outer.width, outer.height));
    let scale = monitor.scale_factor();
    let min = ((min_logical.0 * scale) as u32, (min_logical.1 * scale) as u32);
    let frame = (outer.width.saturating_sub(inner.width), outer.height.saturating_sub(inner.height));
    if width < outer.width || height < outer.height {
        let _ = window.set_size(PhysicalSize::new(width.saturating_sub(frame.0).max(min.0), height.saturating_sub(frame.1).max(min.1)));
    }
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gezogenes_fenster_bleibt_im_arbeitsbereich() {
        let work = (0, 0, 1920, 1040);
        assert_eq!(clamp(work, (100, 100), (1100, 800)), (100, 100, 1100, 800));
        // rechts unten losgelassen: nach links oben geschoben
        assert_eq!(clamp(work, (1500, 900), (1100, 800)), (820, 240, 1100, 800));
        // links oberhalb des Randes
        assert_eq!(clamp(work, (-300, -50), (1100, 800)), (0, 0, 1100, 800));
        // größer als der Bildschirm
        assert_eq!(clamp((0, 0, 1366, 728), (10, 10), (1440, 900)), (0, 0, 1366, 728));
        // zweiter Bildschirm mit Versatz
        assert_eq!(clamp((1920, -200, 1366, 728), (3000, 0), (1100, 800)), (2186, -200, 1100, 728));
    }

    const MIN: (u32, u32) = (900, 600);

    #[test]
    fn passt_bleibt() {
        // Full HD, Taskleiste 48 px
        assert_eq!(fit((0, 0, 1920, 1032), (1440, 900), (16, 8), MIN), Fit::Keep);
    }

    #[test]
    fn laptop_1366_wird_verkleinert_und_zentriert() {
        let Fit::Resize { x, y, width, height } = fit((0, 0, 1366, 728), (1440, 900), (16, 8), MIN) else { panic!() };
        assert!(width + 16 <= 1366 && height + 8 <= 728, "{width}x{height}");
        assert!(width >= MIN.0 && height >= MIN.1);
        assert_eq!(x, (1366 - (width + 16) as i32) / 2);
        assert_eq!(y, (728 - (height + 8) as i32) / 2);
    }

    #[test]
    fn zweiter_bildschirm_mit_versatz() {
        let Fit::Resize { x, y, .. } = fit((1920, -200, 1366, 728), (1440, 900), (0, 0), MIN) else { panic!() };
        assert!(x >= 1920 && y >= -200);
    }

    #[test]
    fn zu_klein_fuer_mindestgroesse_wird_maximiert() {
        // 800 × 600 mit Taskleiste: kleiner als die Mindestgröße 900 × 600
        assert_eq!(fit((0, 0, 800, 552), (1440, 900), (16, 8), MIN), Fit::Maximize { min_width: 784, min_height: 544 });
    }

    #[test]
    fn nur_hoehe_zu_gross() {
        let Fit::Resize { width, height, .. } = fit((0, 0, 1920, 720), (1440, 900), (0, 0), MIN) else { panic!() };
        assert_eq!(width, 1440);
        assert!(height <= 720);
    }
}
