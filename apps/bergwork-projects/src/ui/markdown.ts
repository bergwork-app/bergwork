// Markdown → bereinigtes HTML (marked MIT + DOMPurify Apache-2.0), beide erst beim ersten Aufruf nachgeladen – nie im
// Startpfad. Genutzt von der Datei-Vorschau (features/preview/views/TextView.tsx) und den READMEs der Automationen.

/** Keine Skripte/Formulare/Rahmen/Stile, keine Bilder aus dem Netz (Verfolgung), Links öffnen außerhalb */
export async function markdownHtml(text: string): Promise<string> {
  const [{ marked }, { default: DOMPurify }] = await Promise.all([import("marked"), import("dompurify")]);
  const raw = await marked.parse(text, { gfm: true, breaks: false });
  const purify = DOMPurify();
  purify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "IMG" && /^(https?:)?\/\//i.test(node.getAttribute("src") ?? "")) node.removeAttribute("src");
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });
  return purify.sanitize(raw, { FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed"], FORBID_ATTR: ["style"] });
}
