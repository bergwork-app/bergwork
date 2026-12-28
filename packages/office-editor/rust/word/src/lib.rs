//! Fernwork Office – Word: the WordCraft engine behind a small wasm-bindgen API.
//!
//! No UI lives here. The React front end (packages/office-editor/src/word) talks to this through the Office worker
//! (src/runtime/office-worker.js): every edit is an engine command (`run`), the worker renders pages or page areas
//! to RGBA and reports caret and selection geometry from the layout. Coordinates are page points (1/72 in).
//! Contract: docs/office/PLAN.md § Shell API. Keep method names stable; add, don't rename.
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use wordcraft_engine::Session;

#[wasm_bindgen]
pub struct WordDoc {
    s: Session,
}

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

fn params(p: &str) -> Result<Value, JsError> {
    serde_json::from_str(if p.trim().is_empty() { "{}" } else { p }).map_err(err)
}

/// RGBA (straight alpha) followed by width and height as u32 LE: one transferable buffer.
fn pack(img: wordcraft_render::Rendered) -> Vec<u8> {
    let mut out = img.to_straight();
    out.extend_from_slice(&img.width.to_le_bytes());
    out.extend_from_slice(&img.height.to_le_bytes());
    out
}

impl WordDoc {
    /// Render options from the session's view, as WordCraft's own canvas sets them (`page_render_options`): formatting
    /// marks, markup, ink, dark page, header/body dimming while one of them is edited. `dark` (the front end's paper
    /// switch) or the engine's View › Dark Mode inverts the page.
    fn render_opts(&self, dark: bool) -> wordcraft_render::RenderOptions {
        let v = &self.s.view;
        let mut o = wordcraft_render::RenderOptions::default();
        o.display.marks = v.marks;
        o.display.always = self.s.prefs.marks.clone();
        o.display.placeholders = true;
        o.display.markup = v.show_markup;
        o.display.hide_ink = v.hide_ink;
        o.display.revisions = self.s.prefs.markup.clone();
        o.dark = dark || (!v.read_mode && v.dark_mode);
        o.dark_paper = wordcraft_render::DARK_PAPER;
        let in_hf = self.s.in_header_footer();
        o.display.dim_header = !in_hf;
        o.display.dim_body = in_hf;
        o
    }
}

#[wasm_bindgen]
impl WordDoc {
    /// Open a document from bytes; the name's extension picks the reader (docx, docm, dotx, odt, rtf, html, md, txt…).
    #[wasm_bindgen(constructor)]
    pub fn new(name: &str, bytes: &[u8], password: Option<String>) -> Result<WordDoc, JsError> {
        let (doc, _) = wordcraft_engine::io::open_bytes_with(name, bytes, password.as_deref()).map_err(err)?;
        let mut s = Session::new(doc);
        s.file_name = Some(name.to_string());
        Ok(WordDoc { s })
    }

    /// A new blank document; `locale` (BCP 47, e.g. "de-DE") picks paper size and defaults.
    pub fn blank(name: &str, locale: &str) -> WordDoc {
        let mut s = Session::new(wordcraft_engine::blank_document(&wordcraft_geom::Region::from_tag(locale)));
        s.file_name = Some(name.to_string());
        WordDoc { s }
    }

    /// Pages (size in pt, displayed number), layout time, revision and dirty flag.
    pub fn info(&mut self) -> String {
        let l = self.s.layout();
        let pages: Vec<Value> = l.pages.iter().map(|p| json!({"w": p.w, "h": p.h, "number": p.number})).collect();
        json!({"pages": pages, "layoutMs": l.ms, "rev": self.s.rev(), "dirty": self.s.dirty, "name": self.s.file_name}).to_string()
    }

    /// Render page `page` at `scale` px/pt. `dark` inverts lightness for a dark page (screen only).
    pub fn render(&mut self, page: usize, scale: f32, dark: bool) -> Result<Vec<u8>, JsError> {
        let l = self.s.layout();
        let p = l.pages.get(page).ok_or_else(|| err("no such page"))?;
        let opts = self.render_opts(dark);
        Ok(pack(wordcraft_render::render_page(&self.s.doc, p, scale.clamp(0.05, 16.0), &opts)))
    }

    /// Render the area (x, y, w, h in pt) of a page at `scale` px/pt: tiles and the dirty band after an edit.
    #[wasm_bindgen(js_name = renderArea)]
    pub fn render_area(&mut self, page: usize, x: f32, y: f32, w: f32, h: f32, scale: f32, dark: bool) -> Result<Vec<u8>, JsError> {
        let l = self.s.layout();
        let p = l.pages.get(page).ok_or_else(|| err("no such page"))?;
        let opts = self.render_opts(dark);
        let area = wordcraft_geom::Rect { x, y, w, h };
        Ok(pack(wordcraft_render::render_area(&self.s.doc, p, area, scale.clamp(0.05, 16.0), &opts)))
    }

    /// Run an engine command by id with JSON params; returns the JSON result. Errors carry the engine's message.
    pub fn run(&mut self, id: &str, p: &str) -> Result<String, JsError> {
        let p = params(p)?;
        Ok(self.s.run(id, &p).map_err(err)?.to_string())
    }

    /// IME composition commands (`ime.*`) go through the engine's IME path.
    #[wasm_bindgen(js_name = runIme)]
    pub fn run_ime(&mut self, id: &str, p: &str) -> Result<String, JsError> {
        let p = params(p)?;
        Ok(self.s.run_ime(id, &p).map_err(err)?.to_string())
    }

    /// Command metadata: `[{id, label, location, shortcut, params, mutates}]`.
    pub fn commands(&self) -> String {
        self.s.registry.describe().to_string()
    }

    /// Ribbon catalog: `[{tab, group, label, id}]` in ribbon order.
    pub fn catalog() -> String {
        let rows: Vec<Value> = wordcraft_engine::catalog::CATALOG
            .lines()
            .filter_map(|l| {
                let mut it = l.split('|');
                Some(json!({"tab": it.next()?, "group": it.next()?, "label": it.next()?, "id": it.next()?}))
            })
            .collect();
        Value::Array(rows).to_string()
    }

    /// Pointer at page coordinates. `kind`: "down" (place caret), "drag" (extend to here), "double" (word),
    /// "triple" (paragraph). `extend` (Shift) extends from the anchor. Returns `caret()`.
    pub fn pointer(&mut self, page: usize, x: f32, y: f32, kind: &str, extend: bool) -> Result<String, JsError> {
        if kind == "drag" || extend {
            let l = self.s.layout();
            if let Some(pos) = l.hit(page, x, y, self.s.sel.focus.story) {
                let pv = serde_json::to_value(&pos).map_err(err)?;
                self.s.run("caret.set", &json!({"pos": pv, "extend": true})).map_err(err)?;
            }
        } else {
            self.s.run("caret.set", &json!({"page": page, "x": x, "y": y})).map_err(err)?;
            match kind {
                "double" => {
                    self.s.run("select.word", &json!({})).map_err(err)?;
                }
                "triple" => {
                    self.s.run("select.paragraph", &json!({})).map_err(err)?;
                }
                _ => {}
            }
        }
        Ok(self.caret())
    }

    /// Caret geometry `{page, x, top, height}` and selection rectangles `[{page, x, y, w, h}]` in pt.
    pub fn caret(&mut self) -> String {
        let l = self.s.layout();
        let c = l.caret_on(&self.s.sel.focus, self.s.page_hint);
        let rects: Vec<Value> = if self.s.sel.anchor == self.s.sel.focus {
            Vec::new()
        } else {
            wordcraft_engine::cmd::table_mouse::selection_rects(&l, &self.s.doc, &self.s.sel.anchor, &self.s.sel.focus, self.s.page_hint)
                .into_iter()
                .map(|(p, r)| json!({"page": p, "x": r.x, "y": r.y, "w": r.w, "h": r.h}))
                .collect()
        };
        json!({
            "caret": c.map(|c| json!({"page": c.page, "x": c.x, "top": c.top, "height": c.height})),
            "selection": rects,
            "rev": self.s.rev(),
            "dirty": self.s.dirty,
        })
        .to_string()
    }

    /// What lies under the pointer (pt on `page`), for the cursor and object selection: the story there, the
    /// object (picture, shape, text box) with its bounds and whether it floats, and the header/footer zone.
    #[wasm_bindgen(js_name = hitInfo)]
    pub fn hit_info(&mut self, page: usize, x: f32, y: f32) -> String {
        let l = self.s.layout();
        let story = l.story_at(page, x, y);
        let object = l.object_at(page, x, y, 4.0).map(|o| {
            let b = o.bounds();
            json!({"x": b.x, "y": b.y, "w": b.w, "h": b.h, "floating": o.floating(), "behind": o.behind(), "textBox": o.text_box,
                   "pos": serde_json::to_value(o.pos()).unwrap_or(Value::Null)})
        });
        let hf = l.header_footer_zone(page, y).map(|(_, header)| if header { "header" } else { "footer" });
        // The hyperlink on the character under the point (not beside it), as GridCraft's egui canvas finds it.
        let link = story.and_then(|st| l.hit(page, x, y, st)).and_then(|pos| {
            let para = self.s.doc.para_at(&pos)?;
            let at = wordcraft_geom::Point::new(x, y);
            [(pos.off, para.next_boundary(pos.off)), (para.prev_boundary(pos.off), pos.off)].into_iter().filter(|(a, b)| a < b).find_map(|(a, b)| {
                let link = para.props_of_char(a).link.clone().filter(|k| !k.is_empty())?;
                let (from, to) = (wordcraft_engine::doc::Pos { off: a, ..pos.clone() }, wordcraft_engine::doc::Pos { off: b, ..pos.clone() });
                l.selection_rects(&self.s.doc, &from, &to, page).into_iter().any(|(pi, r)| pi == page && r.contains(at)).then_some(link)
            })
        });
        json!({"story": story.map(|s| serde_json::to_value(s).unwrap_or(Value::Null)), "object": object, "headerFooter": hf, "link": link})
            .to_string()
    }

    /// The picture or shape the selection holds (after Insert › Picture/Shape, or a click on one), with its bounds on
    /// its page in pt, as `hitInfo` reports objects; `null` when none.
    #[wasm_bindgen(js_name = selectedObject)]
    pub fn selected_object(&mut self) -> String {
        let Some((pos, _)) = wordcraft_engine::cmd::objects::selected(&self.s) else { return "null".into() };
        let l = self.s.layout();
        match l.object(&pos, self.s.page_hint) {
            Some(o) => {
                let b = o.bounds();
                json!({"page": o.page, "x": b.x, "y": b.y, "w": b.w, "h": b.h, "floating": o.floating(), "behind": o.behind(), "textBox": o.text_box,
                       "pos": serde_json::to_value(o.pos()).unwrap_or(Value::Null)})
                .to_string()
            }
            None => "null".into(),
        }
    }

    /// Lay the document out again (after fonts were added with `addFont`: text set in a family that was missing
    /// now resolves to it). Returns `info()`.
    pub fn relayout(&mut self) -> String {
        self.s.relayout();
        self.info()
    }

    /// Selection rectangles `[{page, x, y, w, h}]` (pt) between two positions (`Pos` JSON as `document.selection`
    /// and `edit.find*` report them), without moving the selection: for highlighting all find matches.
    #[wasm_bindgen(js_name = selectionRects)]
    pub fn selection_rects(&mut self, from: &str, to: &str) -> Result<String, JsError> {
        let a: wordcraft_engine::doc::Pos = serde_json::from_str(from).map_err(err)?;
        let b: wordcraft_engine::doc::Pos = serde_json::from_str(to).map_err(err)?;
        let l = self.s.layout();
        let rects: Vec<Value> = wordcraft_engine::cmd::table_mouse::selection_rects(&l, &self.s.doc, &a, &b, self.s.page_hint)
            .into_iter()
            .map(|(p, r)| json!({"page": p, "x": r.x, "y": r.y, "w": r.w, "h": r.h}))
            .collect();
        Ok(Value::Array(rects).to_string())
    }

    /// The requests the engine queued for the front end since the last call (`{"open": "font"}`, `{"open":
    /// "insertPicture"}`, `{"toggle": …}`, `{"scrollTo": "caret"}`, `{"close": true}` …), oldest first; the queue is
    /// emptied. Without this a command like Insert › Chart or Format › Font… did nothing visible.
    #[wasm_bindgen(js_name = takeUiRequests)]
    pub fn take_ui_requests(&mut self) -> String {
        Value::Array(std::mem::take(&mut self.s.ui_requests)).to_string()
    }

    /// Whether commands can run now: `{id: null | "reason"}` for the ids given (JSON array), from each command's own
    /// availability check (nothing to undo, no comment, not in a table …). Unknown ids answer "unknown command".
    pub fn available(&mut self, ids: &str) -> Result<String, JsError> {
        let ids: Vec<String> = serde_json::from_str(ids).map_err(err)?;
        let mut out = serde_json::Map::new();
        // What the engine's own checks leave open but the document answers: history, comments, tracked changes.
        // Both lists are pure commands (no undo step, no change).
        let mut count = |id: &str| self.s.run(id, &json!({})).ok().and_then(|v| v.as_array().map(Vec::len)).unwrap_or(1);
        let (comments, changes) = (count("review.comments"), count("review.changes"));
        for id in ids {
            let reason = match self.s.registry.get(&id) {
                Some(spec) => (spec.enabled)(&self.s).map(str::to_string).or_else(|| match id.as_str() {
                    "edit.undo" | "edit.undoTo" if !self.s.can_undo() => Some("nothing to undo".into()),
                    "edit.redo" if !self.s.can_redo() => Some("nothing to redo".into()),
                    "review.nextComment" | "review.previousComment" | "review.deleteComment" | "review.deleteAllComments" | "review.resolveComment"
                        if comments == 0 =>
                    {
                        Some("the document has no comments".into())
                    }
                    "review.nextChange" | "review.previousChange" | "review.accept" | "review.reject" | "review.acceptAll" | "review.rejectAll"
                        if changes == 0 =>
                    {
                        Some("the document has no tracked changes".into())
                    }
                    _ => None,
                }),
                None => Some("unknown command".to_string()),
            };
            out.insert(id, reason.map_or(Value::Null, Value::String));
        }
        Ok(Value::Object(out).to_string())
    }

    /// Make a font (TTF/OTF/TTC/WOFF bytes) available to layout and rendering; returns the faces added. Built in are
    /// Source Sans 3, Source Serif 4, Inter and JetBrains Mono; the front end adds metric-compatible substitutes.
    /// Installed as a session font (`install_font`): the engine then forgets the faces it had chosen for missing
    /// families, so `relayout()` draws text in the new font. 0 when every face was there already or unreadable.
    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(bytes: Vec<u8>) -> usize {
        wordcraft_fonts::FontDb::global().install_font("added.ttf", &bytes).map_or(0, |i| i.font.faces.len())
    }

    /// Save in the format of `name`'s extension (docx, odt, rtf, pdf, html, md, txt…).
    pub fn save(&mut self, name: &str) -> Result<Vec<u8>, JsError> {
        let bytes = wordcraft_engine::io::save_bytes(name, &self.s.doc).map_err(err)?;
        Ok(bytes)
    }
}
