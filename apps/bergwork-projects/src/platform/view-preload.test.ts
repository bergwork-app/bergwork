// @vitest-environment happy-dom
// #264: main.tsx lädt die Ansicht der Startadresse vor, bevor die Plattform bereit ist (Karte aus scripts/vite-start-preload.ts).
// Gebaut prüft scripts/bundle-budget.mjs, dass die Karte die Mail-Startansicht enthält; hier: richtige Ansicht je Adresse,
// keine doppelten Links, Beispieldaten nur mit `?seed=`, ohne Karte (Entwicklungsserver) nichts.
import { beforeEach, describe, expect, it } from "vitest";
import { preloadStartView, viewTab } from "./view-preload";

const MAP = {
  base: "/projects/",
  views: {
    mail: { js: ["assets/MailView-a.js", "assets/VerlaufMail-b.js"], css: ["assets/MailView-c.css"] },
    tasks: { js: ["assets/TasksView-d.js"], css: [] },
    files: { js: ["assets/FilesView-e.js"], css: [] },
  },
  seeds: ["assets/seed-f.js"],
};

function withMap(map: unknown = MAP) {
  const meta = document.createElement("meta");
  meta.name = "bw-views";
  meta.content = JSON.stringify(map);
  document.head.append(meta);
}

const links = () => [...document.head.querySelectorAll("link")].map((l) => `${l.rel}${l.getAttribute("as") ? `:${l.getAttribute("as")}` : ""} ${l.getAttribute("href")}`);

beforeEach(() => {
  document.head.innerHTML = "";
});

describe("Ansicht der Startadresse vorladen (#264)", () => {
  it("Reiter aus der Adresse wie features/registry.tsx", () => {
    expect(viewTab("")).toBe("mail");
    expect(viewTab("#/personal/mail?item=conv-1")).toBe("mail");
    expect(viewTab("#/personal/tasks")).toBe("tasks");
    expect(viewTab("#/company")).toBe("projects");
    expect(viewTab("#/project/p-1")).toBe("files");
    expect(viewTab("#/project/p-1/mail")).toBe("mail");
  });

  it("Mail: JS als modulepreload, CSS als preload; zweiter Aufruf hängt nichts doppelt an", () => {
    withMap();
    expect(preloadStartView(document, "#/personal/mail", "")).toHaveLength(3);
    expect(links()).toEqual(["modulepreload /projects/assets/MailView-a.js", "modulepreload /projects/assets/VerlaufMail-b.js", "preload:style /projects/assets/MailView-c.css"]);
    expect(preloadStartView(document, "#/personal/mail", "")).toEqual([]);
    expect(document.head.querySelectorAll("link")).toHaveLength(3);
  });

  it("andere Ansicht, Beispieldaten nur mit ?seed=", () => {
    withMap();
    preloadStartView(document, "#/project/p-1", "?seed=verlauf");
    expect(links()).toEqual(["modulepreload /projects/assets/FilesView-e.js", "modulepreload /projects/assets/seed-f.js"]);
  });

  it("ohne Karte (Entwicklungsserver) oder kaputte Karte: nichts, kein Fehler", () => {
    expect(preloadStartView(document, "#/personal/mail", "")).toEqual([]);
    const meta = document.createElement("meta");
    meta.name = "bw-views";
    meta.content = "{kaputt";
    document.head.append(meta);
    expect(preloadStartView(document, "#/personal/mail", "")).toEqual([]);
  });
});
