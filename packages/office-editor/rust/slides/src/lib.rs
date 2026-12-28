//! Fernwork Office – Slides: the DeckCraft engine and renderer behind a small wasm-bindgen API.
//! Contract: docs/office/PLAN.md § Shell API. Keep method names stable; add, don't rename.
use deckcraft_engine::Session;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct SlidesDoc {
    s: Session,
}

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

fn params(p: &str) -> Result<Value, JsError> {
    serde_json::from_str(if p.trim().is_empty() { "{}" } else { p }).map_err(err)
}

#[wasm_bindgen]
impl SlidesDoc {
    /// Open a presentation from bytes (pptx, potx, ppsx, odp…).
    #[wasm_bindgen(constructor)]
    pub fn new(name: &str, bytes: &[u8]) -> Result<SlidesDoc, JsError> {
        let mut s = Session::new();
        let b64 = base64_encode(bytes);
        s.execute("file.openBytes", &json!({"name": name, "data": b64})).map_err(err)?;
        Ok(SlidesDoc { s })
    }

    /// A new blank presentation.
    pub fn blank() -> Result<SlidesDoc, JsError> {
        let mut s = Session::new();
        s.execute("file.new", &json!({})).map_err(err)?;
        Ok(SlidesDoc { s })
    }

    /// Slide count, slide size in pt, revision.
    pub fn info(&self) -> Result<String, JsError> {
        let d = self.s.doc().map_err(err)?;
        Ok(json!({"slides": d.doc.slides.len(), "w": d.doc.slide_size.width, "h": d.doc.slide_size.height, "rev": d.revision}).to_string())
    }

    /// Render slide `i` at `scale` px/pt (editor view: placeholder prompts). RGBA + width, height (u32 LE).
    pub fn render(&self, i: usize, scale: f64) -> Result<Vec<u8>, JsError> {
        let d = self.s.doc().map_err(err)?;
        let opts = deckcraft_render::RenderOpts { scale: scale.clamp(0.05, 16.0), edit: true, ..Default::default() };
        let img = deckcraft_render::render_slide(&d.doc, i, &opts);
        let mut out = img.pixels;
        out.extend_from_slice(&img.width.to_le_bytes());
        out.extend_from_slice(&img.height.to_le_bytes());
        Ok(out)
    }

    /// Shapes of slide `i` in drawing order (back to front; a group before its children): id, parent group index,
    /// slide-space bounding box (pt), rotation, name, placeholder type, whether it has text, plus the current
    /// selection. The front end hit-tests front to back and draws handles from this.
    pub fn shapes(&self, i: usize) -> Result<String, JsError> {
        let d = self.s.doc().map_err(err)?;
        let placed = deckcraft_render::place_slide(&d.doc, i);
        let slide = d.doc.slides.get(i).ok_or_else(|| err("no such slide"))?;
        let find = |id| slide.shapes.iter().find(|sh| sh.id == id);
        let list: Vec<Value> = placed
            .shapes
            .iter()
            .map(|p| {
                let sh = find(p.id);
                json!({
                    "id": serde_json::to_value(p.id).unwrap_or(Value::Null), "parent": p.parent, "group": p.is_group,
                    "x": p.rect.x0, "y": p.rect.y0, "w": p.rect.width(), "h": p.rect.height(),
                    "rot": sh.and_then(|s| s.xfrm.map(|x| x.rot)).unwrap_or(0.0),
                    "name": sh.map(|s| s.name.clone()), "locked": sh.is_some_and(|s| s.locked),
                    "placeholder": sh.and_then(|s| s.ph.as_ref()).map(|ph| serde_json::to_value(ph).unwrap_or(Value::Null)),
                    "text": sh.is_some_and(|s| s.text.is_some()),
                })
            })
            .collect();
        let sel = &d.selection;
        Ok(json!({"shapes": list, "selection": {"slide": sel.slide, "shapes": serde_json::to_value(&sel.shapes).unwrap_or(Value::Null)}}).to_string())
    }

    /// The text being edited (after `text.edit`): shape, caret line `[x0, y0, x1, y1]` and selection polygons (four
    /// corners each) in slide pt, as drawn (rotation and flips applied). `null` when no text is being edited.
    #[wasm_bindgen(js_name = textCaret)]
    pub fn text_caret(&self) -> Result<String, JsError> {
        let d = self.s.doc().map_err(err)?;
        let Some(t) = d.selection.text.as_ref() else { return Ok("null".into()) };
        let caret = deckcraft_engine::cmd::text::caret_line(d, t).map(|(a, b)| [a.x, a.y, b.x, b.y]);
        let mut polys = Vec::new();
        if t.anchor != t.caret
            && let Some((l, m)) = deckcraft_engine::cmd::text::text_frame(d, t)
        {
            let pos = |(para, ch): (usize, usize)| deckcraft_text::Pos { para, ch };
            for r in l.selection_rects(pos(t.anchor), pos(t.caret)) {
                let pts = [(r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1)].map(|(x, y)| {
                    let q = m * deckcraft_geom::Point::new(x, y);
                    [q.x, q.y]
                });
                polys.push(pts);
            }
        }
        Ok(json!({"shape": serde_json::to_value(t.shape).unwrap_or(Value::Null), "anchor": t.anchor, "caret": t.caret,
                  "cell": t.cell, "line": caret, "selection": polys})
        .to_string())
    }

    /// The text position `[paragraph, char]` under slide point (x, y) in the text being edited, for clicks and
    /// drags (`text.select {anchor, caret}`); `null` when no text is being edited.
    #[wasm_bindgen(js_name = textHit)]
    pub fn text_hit(&self, x: f64, y: f64) -> Result<String, JsError> {
        let d = self.s.doc().map_err(err)?;
        let Some(t) = d.selection.text.as_ref() else { return Ok("null".into()) };
        let p = deckcraft_engine::cmd::text::text_pos_at(d, t, deckcraft_geom::Point::new(x, y));
        Ok(json!(p).to_string())
    }

    pub fn run(&mut self, id: &str, p: &str) -> Result<String, JsError> {
        let p = params(p)?;
        Ok(self.s.execute(id, &p).map_err(err)?.to_string())
    }

    /// Command metadata: `[{id, label, menu, shortcut, params, enabled, disabled_reason?}]`.
    pub fn commands(&self) -> String {
        serde_json::to_value(self.s.commands()).unwrap_or(Value::Null).to_string()
    }

    /// Ribbon catalog `[{tab, group, label, id}]` from each command's menu path.
    pub fn catalog(&self) -> String {
        let rows: Vec<Value> = self
            .s
            .commands()
            .iter()
            .filter(|c| !c.menu.is_empty())
            .map(|c| json!({"tab": c.menu[0], "group": c.menu.get(1).copied().unwrap_or(""), "label": c.label, "id": c.id}))
            .collect();
        Value::Array(rows).to_string()
    }

    /// Make a font (TTF/OTF/TTC bytes) available to layout and rendering; returns the faces added.
    /// The wasm build has only a last-resort face built in, so the front end loads its font set through this.
    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(bytes: Vec<u8>) -> usize {
        deckcraft_fonts::FontDb::global().add_font(bytes)
    }

    /// Font families the slides use that are neither installed nor bundled.
    #[wasm_bindgen(js_name = missingFonts)]
    pub fn missing_fonts(&self) -> Result<String, JsError> {
        let d = self.s.doc().map_err(err)?;
        Ok(json!(deckcraft_engine::fonts::missing_fonts(&d.doc)).to_string())
    }

    /// Save as pptx (or the format of `name`'s extension the exporter knows).
    pub fn save(&self, name: &str) -> Result<Vec<u8>, JsError> {
        let d = self.s.doc().map_err(err)?;
        let ext = name.rsplit('.').next().unwrap_or("pptx");
        deckcraft_pptx_export(&d.doc, ext)
    }
}

fn deckcraft_pptx_export(p: &deckcraft_model::Presentation, ext: &str) -> Result<Vec<u8>, JsError> {
    deckcraft_pptx::export_as(p, ext).map_err(err)
}

fn base64_encode(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut o = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        o.push(T[(n >> 18) as usize & 63] as char);
        o.push(T[(n >> 12) as usize & 63] as char);
        o.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        o.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    o
}
