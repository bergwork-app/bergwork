// @vitest-environment happy-dom
// #411: Wählt eine Ansicht nach dem Laden selbst ihre erste Zeile (Notizen: erste Seite), während die Adresse schon einen
// anderen Ort zeigt (Link kurz nach dem Start, `hashchange` steht noch aus), darf diese Auswahl den neuen Ort nicht
// überschreiben. Oracle 24.12.: `#/project/…/notes?item=…` wurde zu `#/personal/notes?item=pg-alex-1`.
import { openTarget, rememberTargets } from "../platform/notify";
import { describe, expect, it } from "vitest";
import { getNav, navigate, revalidateTab, selectItem } from "./nav";

describe("automatische Auswahl und neuer Ort (#411)", () => {
  it("Auswahl der eben noch gezeigten Ansicht überschreibt den neuen Ort nicht; der neue Ort gilt", async () => {
    navigate({ scope: "personal", projectId: null, tab: "notes" });
    await new Promise((r) => setTimeout(r, 0));
    expect(location.hash).toBe("#/personal/notes");
    // Link: Adresse sofort neu, `hashchange` kommt erst danach
    location.hash = "#/project/p-sonnenhain/notes?item=pg-p-1";
    // die persönliche Notizansicht wählt in dieser Lücke ihre erste Seite
    selectItem("pg-alex-1");
    expect(location.hash).toBe("#/project/p-sonnenhain/notes?item=pg-p-1");
    await new Promise((r) => setTimeout(r, 0));
    expect(getNav()).toMatchObject({ projectId: "p-sonnenhain", tab: "notes", item: "pg-p-1" });
  });

  it.each(["notes", "calendar", "tasks", "mail"] as const)("Reiterprüfung vor hashchange behält das Ziel in %s (#437)", (tab) => {
    navigate({ scope: "personal", projectId: null, tab, item: null });
    const href = `#/project/p-talweg/${tab}?item=ziel`;
    if (tab === "notes") location.hash = href; // aus dem Nebenfenster
    else {
      rememberTargets([{ id: 437, href }]);
      openTarget(437);
    }
    expect(location.hash).toBe(href);
    revalidateTab(); // MainApp prüft die Reiter, bevor das Ereignis zugestellt ist
    if (tab === "notes") selectItem("pg-alt");
    expect(location.hash).toBe(href);
    window.dispatchEvent(new Event("hashchange"));
    expect(getNav()).toMatchObject({ projectId: "p-talweg", tab, item: "ziel" });
  });

  it("Meldung im selben Postfach vor der ersten Auswahl (#437)", () => {
    navigate({ scope: "personal", tab: "mail", item: null });
    location.hash = "#/personal/mail?item=ziel";
    selectItem("alt");
    expect(location.hash).toBe("#/personal/mail?item=ziel");
    window.dispatchEvent(new Event("hashchange"));
    expect(getNav().item).toBe("ziel");
  });

  it("gewöhnliche Auswahl am gezeigten Ort schreibt wie bisher", async () => {
    navigate({ scope: "personal", projectId: null, tab: "notes" });
    await new Promise((r) => setTimeout(r, 0));
    selectItem("pg-alex-2");
    expect(location.hash).toBe("#/personal/notes?item=pg-alex-2");
    expect(getNav().item).toBe("pg-alex-2");
  });

  it("Adresse weicht ab, ohne dass ein Sprung-Ereignis kommt: Klicks sperren nicht dauerhaft (#412)", async () => {
    navigate({ scope: "personal", projectId: null, tab: "notes" });
    await new Promise((r) => setTimeout(r, 0));
    // Adresse ändert sich, das `hashchange` kommt nie an (im Test unterdrückt)
    const halt = (e: Event) => e.stopImmediatePropagation();
    window.addEventListener("hashchange", halt, { capture: true });
    window.addEventListener("popstate", halt, { capture: true });
    try {
      location.hash = "#/project/p-sonnenhain/files";
      await new Promise((r) => setTimeout(r, 10));
      selectItem("f-1");
      expect(location.hash).toBe("#/project/p-sonnenhain/files");
      // nach kurzer Zeit ohne Ereignis gilt die Adresse; der nächste Klick wirkt dort
      await new Promise((r) => setTimeout(r, 150));
      expect(getNav()).toMatchObject({ projectId: "p-sonnenhain", tab: "files" });
      selectItem("f-2");
      expect(location.hash).toBe("#/project/p-sonnenhain/files?item=f-2");
    } finally {
      window.removeEventListener("hashchange", halt, { capture: true });
      window.removeEventListener("popstate", halt, { capture: true });
    }
  });

});
