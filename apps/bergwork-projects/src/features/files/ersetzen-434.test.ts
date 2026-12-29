// @vitest-environment happy-dom
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { inLang, initLocale, currentLang } from "../../i18n";
import { ConflictDialog } from "./dialogs";

afterEach(cleanup);
it.each(["de", "en"] as const)("nennt beim Hochladen die neue Version (%s)", async (lang) => {
  await initLocale([lang]);
  const dialog = (mode: "upload" | "move") => createElement(ConflictDialog, { mode, names: ["Wald.txt"], targetName: "Büro", onClose: vi.fn(), onResolve: vi.fn() });
  inLang(lang, () => {
    expect(currentLang()).toBe(lang);
    const ui = render(dialog("upload"));
    const text = () => document.querySelector(".fx-choice .app-muted")?.textContent;
    expect(text()).toMatch(/Version/i);
    expect(text()).not.toMatch(/Papierkorb|trash/i);
    ui.rerender(dialog("move"));
    expect(text()).toMatch(lang === "de" ? /Papierkorb/ : /trash/i);
  });
});
