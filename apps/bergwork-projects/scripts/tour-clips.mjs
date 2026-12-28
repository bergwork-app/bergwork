// Rundgang-Clips (Onboarding) headless aus der echten App aufnehmen: je Kapitel ein kurzer Ablauf mit sichtbarem
// Mauszeiger, dann mit ffmpeg auf 960 px / VP9 verkleinert (WebM + Standbild JPEG) nach public/tour/<sprache>/.
//   BERGWORK_URL=http://127.0.0.1:4591/projects/ node scripts/tour-clips.mjs [de|en|all] [kapitel …]
// Immer mit dem allgemeinen Beispielbüro: berg:work ist für jede Branche.
// BERGWORK_SEED=<name> nimmt andere Beispieldaten.
// Webseite (sites/bergwork): BERGWORK_TOUR_OUT=<ordner> statt public/tour. BERGWORK_TOUR_MP4=1 schreibt gleich H.264
// (<id>.mp4) statt VP9: einmal statt zweimal komprimiert und viel schneller.
// Nie gegen das echte Display (headless). Unter Last: über `heavy` starten.

import { chromiumPfad } from "./chromium-pfad.mjs";
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const base = process.env.BERGWORK_URL ?? "http://127.0.0.1:4591/projects/";
const [langArg = "all", ...only] = process.argv.slice(2);
const langs = langArg === "all" ? ["de", "en"] : [langArg];
const outRoot = path.resolve(process.env.BERGWORK_TOUR_OUT ?? "public/tour");
/** Beispielmandant der Clips (`?seed=…`) */
const seed = process.env.BERGWORK_SEED || "allgemein";
const sample = `?seed=${encodeURIComponent(seed)}`;
// Englisch sitzt das allgemeine Büro in England (Pfund, britische Namen): britische Datums- und Zeitformate
const enLocale = seed === "allgemein" ? "en-GB" : "en-US";
const copyTo = process.env.BERGWORK_CLIPS_COPY; // optional: zusätzliche Ablage (QA)
const W = 1280;
const H = 800;
// Die App-Clips sind dunkel; die Webseite nimmt beide Ansichten auf (BERGWORK_TOUR_THEME=light|dark)
const theme = process.env.BERGWORK_TOUR_THEME === "light" ? "light" : "dark";
const browser = await chromium.launch({ executablePath: chromiumPfad, args: ["--no-sandbox"] });

/** sichtbarer Mauszeiger mit Klick-Welle (Playwright-Videos zeigen sonst keinen Zeiger) */
const cursor = () => {
  const make = () => {
    if (document.getElementById("__tour-cursor")) return;
    const c = document.createElement("div");
    c.id = "__tour-cursor";
    c.style.cssText = "position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;pointer-events:none;transform:translate(-80px,-80px)";
    c.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M5 3l14 10.2-6.4.9L9.2 21z" fill="#fff" stroke="#141312" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    const place = (e) => (c.style.transform = `translate(${e.clientX - 5}px,${e.clientY - 3}px)`);
    addEventListener("mousemove", place, true);
    addEventListener("pointermove", (e) => e.pointerType === "mouse" && place(e), true);
    // Natives Ziehen (Datei auf Mail, Mail auf Projekt): Chromium schickt währenddessen keine mousemove-Ereignisse –
    // ohne dragover blieb der Zeiger an der Datei stehen (wie sites/bergwork/media/pointer.mjs)
    addEventListener("dragover", (e) => (e.clientX || e.clientY) && place(e), true);
    addEventListener("drop", (e) => (e.clientX || e.clientY) && place(e), true);
    addEventListener(
      "mousedown",
      (e) => {
        const r = document.createElement("div");
        r.style.cssText = `position:fixed;left:${e.clientX - 16}px;top:${e.clientY - 16}px;width:32px;height:32px;border-radius:50%;background:rgba(140,180,245,.5);z-index:2147483646;pointer-events:none;transition:transform 450ms ease-out,opacity 450ms ease-out`;
        document.documentElement.appendChild(r);
        requestAnimationFrame(() => {
          r.style.transform = "scale(1.9)";
          r.style.opacity = "0";
        });
        setTimeout(() => r.remove(), 500);
      },
      true,
    );
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", make);
  else make();
};

const center = async (l) => {
  const b = await l.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

function helpers(page) {
  let pos = { x: W / 2, y: H / 2 };
  const moveTo = async (target, steps = 22) => {
    const p = "x" in target ? target : await center(target);
    await page.mouse.move(p.x, p.y, { steps });
    pos = p;
    await page.waitForTimeout(120);
  };
  const click = async (l, wait = 700) => {
    await moveTo(l);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(wait);
  };
  const drag = async (from, stations) => {
    await moveTo(from);
    await page.mouse.down();
    await page.mouse.move(pos.x + 10, pos.y + 6, { steps: 4 });
    for (const st of stations) {
      const p = typeof st.to === "function" ? await st.to() : "x" in st.to ? st.to : await center(st.to);
      await page.mouse.move(p.x, p.y, { steps: 26 });
      if (st.wait) {
        await page.waitForTimeout(st.wait);
        await page.mouse.move(p.x + 1, p.y + 1);
      }
    }
    await page.waitForTimeout(250);
    await page.mouse.up();
    await page.waitForTimeout(900);
  };
  return { moveTo, click, drag };
}

const tab = (page, name) => page.locator(`.tab[data-tab="${name}"]`);

const CHAPTERS = {
  async projects(page, h) {
    await page.goto(`${base}${sample}#/personal/mail`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    return async () => {
      await h.click(page.locator('.project-row[data-project="p-sonnenhain"]'), 1100);
      for (const name of ["mail", "tasks", "calendar", "files"]) await h.click(tab(page, name), 1100);
    };
  },
  async intake(page, h) {
    await page.goto(`${base}${sample}#/personal/mail`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    return async () => {
      await h.moveTo(page.locator(".area-row").first());
      await page.waitForTimeout(500);
      const row = page.locator(".vl-row[data-conv], .ml-row[data-conv]").first();
      await h.drag(row, [{ to: page.locator('.project-row[data-project="p-uferbogen"]') }]);
      await page.waitForTimeout(500);
      const next = page.locator(".vl-row[data-conv], .ml-row[data-conv]").first();
      await h.click(next, 800);
      const assign = page.locator(".ml-assign").first();
      if (await assign.count()) {
        await h.click(assign, 600);
        const item = page.getByRole("menuitem").nth(1);
        if (await item.count()) await h.click(item, 900);
      }
      await h.moveTo(page.locator(".area-row").first());
      await page.waitForTimeout(900);
    };
  },
  async work(page, h) {
    await page.goto(`${base}${sample}#/project/p-sonnenhain/tasks`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    return async () => {
      const cols = page.locator(".tk-col:not(.is-collapsed)");
      const card = cols.nth(1).locator(".tk-card").first();
      await h.drag(card, [{ to: async () => { const b = await cols.nth(2).boundingBox(); return { x: b.x + b.width / 2, y: b.y + 120 }; } }]);
      const second = cols.nth(0).locator(".tk-card").first();
      await h.drag(second, [{ to: async () => { const b = await cols.nth(1).boundingBox(); return { x: b.x + b.width / 2, y: b.y + 120 }; } }]);
      await h.click(cols.nth(1).locator(".tk-card").first(), 1300);
    };
  },
  async drag(page, h) {
    await page.goto(`${base}${sample}#/project/p-sonnenhain/mail`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    await page.locator(".ml-toolbar .app-btn.is-primary").first().click();
    await page.waitForTimeout(300);
    await tab(page, "files").click();
    await page.waitForTimeout(700);
    await page.locator(".fx-item[data-kind=folder]").filter({ hasText: /07_(Bilder|Images)/ }).dblclick().catch(() => undefined);
    await page.waitForTimeout(700);
    return async () => {
      const file = page.locator(".fx-item[data-kind=file]").first();
      await h.drag(file, [{ to: tab(page, "mail"), wait: 1300 }, { to: page.locator(".ml-composer") }]);
      await page.waitForTimeout(900);
    };
  },
  async commands(page, h, lang) {
    await page.goto(`${base}${sample}#/project/p-sonnenhain/files`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    return async () => {
      const item = page.locator(".fx-item[data-kind=file], .fx-item").first();
      await h.moveTo(item);
      await page.mouse.click((await center(item)).x, (await center(item)).y, { button: "right" });
      await page.waitForTimeout(1500);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(500);
      await page.keyboard.type(lang === "en" ? "Riverbend" : "Uferbogen", { delay: 110 });
      await page.waitForTimeout(1300);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(500);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(1100);
    };
  },
  async sharedMail(page, h) {
    await page.goto(`${base}${sample}#/project/p-sonnenhain/mail`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    return async () => {
      const rows = page.locator(".vl-row[data-conv], .ml-row[data-conv]");
      await h.click(rows.nth(0), 1300);
      await h.click(rows.nth(1), 1300);
      await h.click(rows.nth(2), 1300);
    };
  },
  async time(page, h) {
    await page.goto(`${base}${sample}#/personal/calendar`, { waitUntil: "networkidle" });
    await page.waitForTimeout(700);
    return async () => {
      const bar = page.locator(".timebar");
      await h.moveTo(bar);
      await page.waitForTimeout(700);
      // Tätigkeit wechseln: Start-Knopf in der Projektzeile (beim Überfahren sichtbar)
      const row = page.locator('.project-row[data-project="p-waldterrassen"]');
      await h.moveTo(row);
      await page.waitForTimeout(500);
      const play = row.locator("button:has(svg.lucide-play)").first();
      if (await play.count()) await h.click(play, 1200);
      await h.moveTo(bar);
      await page.waitForTimeout(1500);
    };
  },
  async templates(page, h, lang) {
    await page.goto(`${base}${sample}#/company/templates`, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    return async () => {
      await h.moveTo(page.locator(".app-view, .view").first());
      await page.waitForTimeout(600);
      await h.click(page.locator(".new-project"), 1000);
      const dlg = page.locator(".app-dialog");
      const second = dlg.getByText(/^(Kleinauftrag|Small job)$/).first();
      if (await second.count()) await h.click(second, 700);
      await h.click(dlg.locator(".app-dialog-foot .app-btn").first(), 900);
      const name = dlg.locator("input:visible").first();
      if (await name.count()) {
        await h.click(name, 300);
        await page.keyboard.type(lang === "en" ? "Team workshop March" : "Teamworkshop März", { delay: 90 });
      }
      await page.waitForTimeout(1600);
    };
  },
};

async function record(lang, id) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tour-"));
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, locale: lang === "en" ? enLocale : "de-DE", recordVideo: { dir, size: { width: W, height: H } }, colorScheme: theme });
  await ctx.addInitScript((t) => localStorage.setItem("bergwork-projects:theme", t), theme);
  await ctx.addInitScript(cursor);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000); // ein umbenanntes Element soll auffallen, nicht eine halbe Minute Standbild aufnehmen
  page.setDefaultNavigationTimeout(60_000);
  const t0 = Date.now();
  const h = helpers(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const run = await CHAPTERS[id](page, h, lang);
  // Die Emoji kommen nach dem ersten Bild (ui/emoji.tsx)
  await page.waitForFunction(() => { const e = [...document.querySelectorAll("svg.app-emoji")]; return e.length > 0 && e.every((x) => x.childElementCount > 0); }).catch(() => undefined);
  await page.mouse.move(W / 2, H / 2 + 120);
  await page.waitForTimeout(400);
  const start = (Date.now() - t0) / 1000;
  await run().catch((e) => errors.push(String(e)));
  await page.waitForTimeout(500);
  const end = (Date.now() - t0) / 1000;
  const video = page.video();
  await ctx.close();
  const raw = await video.path();
  const out = path.join(outRoot, lang);
  fs.mkdirSync(out, { recursive: true });
  const mp4 = process.env.BERGWORK_TOUR_MP4 === "1";
  const webm = path.join(out, `${id}.${mp4 ? "mp4" : "webm"}`);
  const codec = mp4
    ? ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-color_range", "tv", "-movflags", "+faststart"]
    : ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "40", "-row-mt", "1", "-deadline", "good", "-cpu-used", "3"];
  const jpg = path.join(out, `${id}.jpg`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", start.toFixed(2), "-to", end.toFixed(2), "-i", raw, "-vf", `fps=20,scale=960:-2:flags=lanczos${mp4 ? ":out_range=tv" : ""}`, ...codec, "-an", webm]);
  // Standbild aus dem fertigen Clip: gleiche Farben wie das Video (aus der Rohaufnahme wurde es leicht grünlich)
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-sseof", "-0.6", "-i", webm, "-frames:v", "1", "-vf", "scale=960:-2:flags=lanczos:out_range=pc,format=yuvj420p", "-q:v", "5", jpg]);
  fs.rmSync(dir, { recursive: true, force: true });
  // Unter Überlast liefert der Browser keine Bilder: lieber abbrechen als einen leeren Clip ausliefern
  if (fs.statSync(webm).size < 20_000) throw new Error(`${lang}/${id}: Clip leer (${fs.statSync(webm).size} Byte)`);
  if (copyTo) {
    fs.mkdirSync(path.join(copyTo, lang), { recursive: true });
    for (const f of [webm, jpg]) fs.copyFileSync(f, path.join(copyTo, lang, path.basename(f)));
  }
  console.log(`${lang}/${id}: ${(end - start).toFixed(1)} s, ${Math.round(fs.statSync(webm).size / 1024)} kB${errors.length ? ` – Fehler: ${errors.join(" | ")}` : ""}`);
  if (errors.length) process.exitCode = 1; // der Clip zeigt nicht, was er soll
}

for (const lang of langs) {
  for (const id of Object.keys(CHAPTERS)) if (!only.length || only.includes(id)) await record(lang, id);
}
await browser.close();
