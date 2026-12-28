//! Fernwork Office – Sheets: the GridCraft engine (model, calc, number formats, charts) behind a small wasm-bindgen
//! API. GridCraft has no renderer of its own: the grid is drawn by our canvas grid (src/sheets) from `cells`.
//! Contract: docs/office/PLAN.md § Shell API. Keep method names stable; add, don't rename.
use gridcraft_engine::Session;
use gridcraft_engine::cf::CfCache;
use gridcraft_engine::core::{CellRef, Value as CellValue};
use gridcraft_engine::model::{BorderLine, BorderStyle, Color, PatternType, Sheet, Style, Underline, Workbook};
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct SheetsDoc {
    s: Session,
}

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

fn params(p: &str) -> Result<Value, JsError> {
    serde_json::from_str(if p.trim().is_empty() { "{}" } else { p }).map_err(err)
}

#[wasm_bindgen]
impl SheetsDoc {
    /// Open a workbook from bytes (xlsx, xlsm, xls, xlsb, ods, csv, tsv…; the name's extension and the content decide).
    #[wasm_bindgen(constructor)]
    pub fn new(name: &str, bytes: &[u8], password: Option<String>) -> Result<SheetsDoc, JsError> {
        let mut s = Session::new();
        let mut p = json!({"name": name, "base64": gridcraft_engine::io::base64_encode(bytes)});
        if let Some(pw) = password {
            p["password"] = json!(pw);
        }
        s.execute("file.open", p).map_err(err)?;
        Ok(SheetsDoc { s })
    }

    /// A new blank workbook.
    pub fn blank() -> Result<SheetsDoc, JsError> {
        let mut s = Session::new();
        s.execute("file.new", json!({})).map_err(err)?;
        Ok(SheetsDoc { s })
    }

    /// Workbook overview: sheet names, active sheet, revision, title.
    pub fn info(&self) -> Result<String, JsError> {
        let d = self.s.active().ok_or_else(|| err("no workbook"))?;
        let sheets: Vec<Value> = d.wb.sheets.iter().map(|sh| json!({"name": sh.name})).collect();
        Ok(json!({"sheets": sheets, "rev": d.revision, "title": d.title}).to_string())
    }

    /// Displayed text of a block of cells (rows × cols) on sheet `sheet`, as the grid shows it.
    pub fn cells(&self, sheet: usize, r0: u32, c0: u32, rows: u32, cols: u32) -> Result<String, JsError> {
        let d = self.s.active().ok_or_else(|| err("no workbook"))?;
        let sh = d.wb.sheet(sheet).ok_or_else(|| err("no such sheet"))?;
        let rows = rows.min(2000);
        let cols = cols.min(500);
        let out: Vec<Vec<String>> = (r0..r0.saturating_add(rows))
            .map(|r| (c0..c0.saturating_add(cols)).map(|c| gridcraft_engine::display::cell_text(&d.wb, sh, gridcraft_core::CellRef { row: r, col: c })).collect())
            .collect();
        Ok(json!({"cells": out}).to_string())
    }

    /// Everything the canvas grid needs to draw rows `r0..=r1`, columns `c0..=c1` of sheet `sheet`: column widths and row
    /// heights (px at 96 dpi, 0 = hidden), merges, freeze, grid lines, and every cell that shows something with its
    /// resolved look (style, table style and conditional formatting applied, colours as `#rrggbb`). Ported from
    /// GridCraft's egui grid (`ui-egui/src/grid/cell_paint.rs` `look`/`display_text`).
    pub fn viewport(&self, sheet: usize, r0: u32, c0: u32, r1: u32, c1: u32) -> Result<String, JsError> {
        let d = self.s.active().ok_or_else(|| err("no workbook"))?;
        let wb: &Workbook = &d.wb;
        let sh: &Sheet = wb.sheet(sheet).ok_or_else(|| err("no such sheet"))?;
        let (r1, c1) = (r1.min(r0.saturating_add(400)), c1.min(c0.saturating_add(200)));
        let cols: Vec<f32> = (c0..=c1).map(|c| sh.col_width(c)).collect();
        let rows: Vec<f32> = (r0..=r1).map(|r| sh.row_height(r)).collect();
        let merges: Vec<[u32; 4]> = sh
            .merges
            .iter()
            .filter(|m| m.end.row >= r0 && m.start.row <= r1 && m.end.col >= c0 && m.start.col <= c1)
            .map(|m| [m.start.row, m.start.col, m.end.row, m.end.col])
            .collect();
        let mut cf = CfCache::new();
        let mut cells = Vec::new();
        for r in r0..=r1 {
            if sh.row_height(r) <= 0.0 {
                continue;
            }
            for c in c0..=c1 {
                let w = sh.col_width(c);
                if w <= 0.0 {
                    continue;
                }
                let at = CellRef { row: r, col: c };
                let v = sh.value(at);
                let sid = sh.style_id(at);
                let styled = sid != Default::default() || sh.table_at(at).is_some() || !sh.cond_formats.is_empty();
                if matches!(v, CellValue::Empty) && !styled {
                    continue;
                }
                if let Some(cell) = cell_json(wb, sheet, sh, at, &v, w, &mut cf) {
                    cells.push(cell);
                }
            }
        }
        let sel = &d.selection;
        Ok(json!({
            "r0": r0, "c0": c0, "cols": cols, "rows": rows,
            "defaultColWidth": sh.default_col_width, "defaultRowHeight": sh.default_row_height,
            "merges": merges, "freeze": sh.freeze, "gridlines": sh.show_gridlines, "headings": sh.show_headings,
            "rtl": sh.right_to_left, "zoom": sh.zoom,
            "selection": {"active": [sel.active.row, sel.active.col], "anchor": [sel.anchor.row, sel.anchor.col],
                          "ranges": sel.ranges.iter().map(|g| [g.start.row, g.start.col, g.end.row, g.end.col]).collect::<Vec<_>>()},
            "cells": cells,
        })
        .to_string())
    }

    /// The text the formula bar shows and edits for a cell (formula with `=`, or the value as typed).
    #[wasm_bindgen(js_name = editText)]
    pub fn edit_text(&self, sheet: usize, row: u32, col: u32) -> Result<String, JsError> {
        let d = self.s.active().ok_or_else(|| err("no workbook"))?;
        let sh = d.wb.sheet(sheet).ok_or_else(|| err("no such sheet"))?;
        Ok(gridcraft_engine::display::edit_text(&d.wb, sh, CellRef { row, col }))
    }

    /// Charts of a sheet: anchor (cell, offsets, size in px) and the chart drawn as an `<svg>` element.
    pub fn charts(&self, sheet: usize) -> Result<String, JsError> {
        let d = self.s.active().ok_or_else(|| err("no workbook"))?;
        let sh = d.wb.sheet(sheet).ok_or_else(|| err("no such sheet"))?;
        let out: Vec<Value> = sh
            .charts
            .iter()
            .map(|ch| {
                json!({"id": ch.id, "anchor": serde_json::to_value(&ch.anchor).unwrap_or(Value::Null),
                       "svg": gridcraft_engine::chart_svg::chart_svg(&d.wb, sheet, ch, "")})
            })
            .collect();
        Ok(Value::Array(out).to_string())
    }

    pub fn run(&mut self, id: &str, p: &str) -> Result<String, JsError> {
        let p = params(p)?;
        Ok(self.s.execute(id, p).map_err(err)?.to_string())
    }

    /// Command metadata: `[{id, label, menu, shortcut, shortcut_mac, params, enabled, disabled_reason?}]`.
    pub fn commands(&self) -> String {
        serde_json::to_value(self.s.commands()).unwrap_or(Value::Null).to_string()
    }

    /// Ribbon catalog: `[{tab, group, label, id}]` in ribbon order.
    pub fn catalog() -> String {
        let rows: Vec<Value> = gridcraft_engine::catalog::CATALOG.iter().map(|(id, tab, group, label)| json!({"tab": tab, "group": group, "label": label, "id": id})).collect();
        Value::Array(rows).to_string()
    }

    /// Save in the format of `name`'s extension (xlsx, ods, csv, …).
    pub fn save(&self, name: &str) -> Result<Vec<u8>, JsError> {
        let d = self.s.active().ok_or_else(|| err("no workbook"))?;
        gridcraft_engine::io::save_bytes(&d.wb, name).map_err(err)
    }
}

fn hex(c: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

fn color(c: Color, wb: &Workbook) -> Option<String> {
    c.resolve(&wb.theme).map(hex)
}

fn border(b: BorderLine, wb: &Workbook) -> Value {
    if b.style == BorderStyle::None {
        return Value::Null;
    }
    json!([serde_json::to_value(b.style).unwrap_or(Value::Null), color(b.color, wb)])
}

/// One cell's text and resolved look, `None` when it shows nothing.
fn cell_json(wb: &Workbook, si: usize, sh: &Sheet, c: CellRef, v: &CellValue, width_px: f32, cf: &mut CfCache) -> Option<Value> {
    let mut style: Style = wb.styles.get(sh.style_id(c)).clone();
    if let Some(t) = sh.table_at(c) {
        style = gridcraft_engine::tables::table_cell_style(wb, si, t, c);
    }
    let cfl = cf.look(wb, si, c);
    if let Some(st) = cfl.as_ref().and_then(|l| l.style.as_ref()) {
        if st.fill.pattern != PatternType::None {
            style.fill = st.fill;
        }
        if st.font.color != Color::Auto {
            style.font.color = st.font.color;
        }
        style.font.bold |= st.font.bold;
        style.font.italic |= st.font.italic;
        if st.font.underline != Underline::None {
            style.font.underline = st.font.underline;
        }
        style.font.strike |= st.font.strike;
        if st.num_fmt.as_str() != "General" {
            style.num_fmt = st.num_fmt.clone();
        }
        for (dst, src) in [
            (&mut style.borders.left, st.borders.left),
            (&mut style.borders.right, st.borders.right),
            (&mut style.borders.top, st.borders.top),
            (&mut style.borders.bottom, st.borders.bottom),
        ] {
            if !src.is_none() {
                *dst = src;
            }
        }
    }
    let mut fill = match style.fill.pattern {
        PatternType::None => None,
        PatternType::Solid => style.fill.fg.resolve(&wb.theme),
        _ => {
            let fg = style.fill.fg.resolve(&wb.theme).unwrap_or([0, 0, 0]);
            let bg = style.fill.bg.resolve(&wb.theme).unwrap_or([255, 255, 255]);
            Some([0, 1, 2].map(|i| ((u16::from(fg[i]) + u16::from(bg[i]) * 3) / 4) as u8))
        }
    };
    if let Some(rgb) = cfl.as_ref().and_then(|l| l.scale_fill) {
        fill = Some(rgb);
    }
    // Text as the grid shows it (General narrowed to the column, 7 px per digit of the default font).
    let hide = cfl.as_ref().is_some_and(|l| l.hide_value) || (!sh.show_zeros && v.as_f64() == Some(0.0));
    let code = style.num_fmt.as_str();
    let (text, num_color, numeric, repeat) = if hide || matches!(v, CellValue::Empty) {
        (String::new(), None, false, None)
    } else if sh.show_formulas
        && let Some(f) = sh.cell(c).and_then(|x| x.formula.as_ref())
    {
        (format!("={}", f.text), None, false, None)
    } else if code == "General"
        && let CellValue::Number(n) = v
    {
        let max_chars = ((width_px - 4.0) / 7.0).floor().max(1.0) as usize;
        match gridcraft_engine::numfmt::format_general_fit(*n, max_chars.min(11)) {
            Some(t) => (t, None, true, None),
            None => ("#".repeat(max_chars.max(1)), None, true, None),
        }
    } else {
        let f = gridcraft_engine::display::format(v, code, wb);
        (f.text, f.color, f.numeric, f.fill)
    };
    let b = &style.borders;
    let borders = [border(b.left, wb), border(b.right, wb), border(b.top, wb), border(b.bottom, wb)];
    let has_border = borders.iter().any(|x| !x.is_null());
    if text.is_empty() && fill.is_none() && !has_border && cfl.as_ref().is_none_or(|l| l.bar.is_none() && l.icon.is_none()) {
        return None;
    }
    let mut o = json!({"r": c.row, "c": c.col, "t": text});
    let m = o.as_object_mut()?;
    if numeric {
        m.insert("num".into(), json!(true));
    }
    if let Some(fc) = num_color.and_then(|k| k.rgb()).map(hex).or_else(|| color(style.font.color, wb)) {
        m.insert("color".into(), json!(fc));
    }
    if let Some(f) = fill {
        m.insert("fill".into(), json!(hex(f)));
    }
    let font = &style.font;
    m.insert("font".into(), json!({"name": font.name, "size": font.size, "b": font.bold, "i": font.italic,
        "u": serde_json::to_value(font.underline).unwrap_or(Value::Null), "s": font.strike}));
    m.insert("align".into(), json!({"h": serde_json::to_value(style.align.h).unwrap_or(Value::Null), "v": serde_json::to_value(style.align.v).unwrap_or(Value::Null),
        "wrap": style.align.wrap, "shrink": style.align.shrink, "indent": style.align.indent, "rot": style.align.rotation}));
    if has_border {
        m.insert("bd".into(), json!(borders));
    }
    if let Some((ch, at)) = repeat {
        m.insert("repeat".into(), json!([ch.to_string(), at]));
    }
    if let Some(l) = &cfl {
        if let Some((frac, rgb, grad)) = l.bar {
            m.insert("bar".into(), json!([frac, hex(rgb), grad]));
        }
        if let Some((set, i)) = &l.icon {
            m.insert("icon".into(), json!([set, i]));
        }
    }
    if sh.comments.contains_key(&c) {
        m.insert("comment".into(), json!(true));
    }
    if sh.hyperlinks.contains_key(&c) {
        m.insert("link".into(), json!(true));
    }
    Some(o)
}
