// Gemeinsame Helfer der Link-Specs (#297): mitschreiben, was die eine Öffnen-Stelle bekommt, und Beispieldaten ändern.
import type { Page } from "@playwright/test";

export const KEY = "bergwork-projects:v3";

/**
 * Was geöffnet wird, mitschreiben – byte-gleich so, wie es die Öffnen-Stelle weitergibt (Web: `window.open(url)` bzw.
 * ein Link mit Schema, dessen `href`-Attribut; nicht `a.href`, das der Browser normalisiert). Nichts öffnet wirklich.
 */
export async function recordOpens(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { opened: string[] };
    w.opened = [];
    window.open = ((u?: string | URL) => (w.opened.push(String(u)), null)) as typeof window.open;
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.isConnected) return click.call(this);
      w.opened.push(this.getAttribute("href") ?? "");
    };
  });
}
export const opened = (page: Page) => page.evaluate(() => (window as unknown as { opened: string[] }).opened);

/** Gespeicherten Stand ändern (Beispieldaten; erst nach der ersten Änderung gespeichert); danach neu laden */
export async function patch(page: Page, fn: string, arg: unknown) {
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
  await page.evaluate(
    async ({ k, fn, arg }) => {
      // Ausstehendes Speichern der App zuerst: sonst schrieb es ihr Neuladen (`beforeunload`) über diese Änderung (22.12.)
      await ((await window.__bergworkMod("store/store")) as { flush(): Promise<void> }).flush();
      const raw = JSON.parse(localStorage.getItem(k)!);
      const s = raw.state ?? raw;
      // eslint-disable-next-line no-new-func
      new Function("s", "arg", fn)(s, arg);
      localStorage.setItem(k, JSON.stringify(raw));
    },
    { k: KEY, fn, arg },
  );
}

/** Wert aus dem gespeicherten Stand lesen */
export const read = <T>(page: Page, fn: string): Promise<T> =>
  page.evaluate(
    ({ k, fn }) => {
      const raw = JSON.parse(localStorage.getItem(k)!);
      // eslint-disable-next-line no-new-func
      return new Function("s", fn)(raw.state ?? raw);
    },
    { k: KEY, fn },
  ) as Promise<T>;

/** Erste Änderung, damit der Stand gespeichert ist (Chat mit Jana) */
export async function seedSaved(page: Page) {
  await page.goto("#/personal/chat?item=chat-jana");
  const composer = page.locator(".cht-conv .cht-composer textarea");
  await composer.fill("Start");
  await composer.press("Enter");
  await page.waitForFunction((k) => !!localStorage.getItem(k), KEY);
}

/** Eingehende Mail im eigenen Postfach (Alex) */
export const myInboxConversation = (page: Page) => read<string>(page, `return s.mails.find((m) => m.direction === "in" && m.mailboxId === "mb-alex").conversationId;`);

/** Notizseite in einem Projekt-Notizbuch */
export const projectPage = (page: Page) =>
  read<{ id: string; projectId: string }>(
    page,
    `for (const pg of s.pages) { const sec = s.sections.find((x) => x.id === pg.sectionId); const nb = sec && s.notebooks.find((x) => x.id === sec.notebookId); if (nb && nb.projectId) return { id: pg.id, projectId: nb.projectId }; } throw new Error("keine Projekt-Notizseite");`,
  );
