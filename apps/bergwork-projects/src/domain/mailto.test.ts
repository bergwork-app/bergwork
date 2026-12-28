// #248: berg:work als Standard-Mail-App – mailto:-Links aus Webseiten, PDFs, Word
import { describe, expect, it } from "vitest";
import { parseMailto, webcalToHttps } from "./mailto";

describe("mailto", () => {
  it("Empfänger, Kopie, Betreff und Text", () => {
    expect(parseMailto("mailto:max@example.com,Anna%20B%20%3Canna@example.com%3E?cc=chef@example.com&subject=Plan%20%C3%84nderung&body=Hallo%0D%0Azweite%20Zeile")).toEqual({
      to: [{ name: "", email: "max@example.com" }, { name: "Anna B", email: "anna@example.com" }],
      cc: [{ name: "", email: "chef@example.com" }],
      bcc: [],
      subject: "Plan Änderung",
      body: "Hallo\nzweite Zeile",
    });
  });

  it("to= im Query, Groß-/Kleinschreibung, „+“ bleibt", () => {
    const p = parseMailto("MAILTO:?To=a@b.de&SUBJECT=1+1&bcc=x@y.de")!;
    expect(p.to).toEqual([{ name: "", email: "a@b.de" }]);
    expect(p.subject).toBe("1+1");
    expect(p.bcc).toEqual([{ name: "", email: "x@y.de" }]);
  });

  it("keine Adresse ohne @, kaputte Kodierung bleibt lesbar, anderes Schema nicht", () => {
    expect(parseMailto("mailto:keine-adresse")!.to).toEqual([]);
    expect(parseMailto("mailto:a@b.de?subject=100%")!.subject).toBe("100%");
    expect(parseMailto("https://example.com")).toBeNull();
  });

  it("webcal → https", () => {
    expect(webcalToHttps("webcal://example.com/feed.ics")).toBe("https://example.com/feed.ics");
    expect(webcalToHttps("WEBCALS://x.de/a")).toBe("https://x.de/a");
    expect(webcalToHttps("mailto:a@b")).toBeNull();
  });
});
