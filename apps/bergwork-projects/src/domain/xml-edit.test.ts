import { describe, expect, it } from "vitest";
import { xmlGet, xmlGetAll, xmlSet, XmlError } from "./xml-edit";

// Wie eine Projektdatei eines Fremdprogramms (z. B. Tiefbau-Kalkulation): Kodierungszeile, Kommentar, Namensraum,
// Einträge als Attribute und als Text
const CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<!-- vom Programm erzeugt, nicht von Hand ändern -->
<cfg:Configuration xmlns:cfg="urn:example">
  <Project>
    <Name>Vorlage</Name>
    <Number/>
    <Path><![CDATA[C:\\Projekte\\<neu>]]></Path>
  </Project>
  <Settings>
    <Entry key="ProjectName" value="Vorlage" />
    <Entry key='Client' value='—'/>
    <Entry key="Units">m</Entry>
  </Settings>
</cfg:Configuration>
`;

describe("xmlGet", () => {
  it("liest Text, Attribute, CDATA und Präfix-Namen", () => {
    expect(xmlGet(CONFIG, "/Configuration/Project/Name")).toBe("Vorlage");
    expect(xmlGet(CONFIG, "//Name")).toBe("Vorlage");
    expect(xmlGet(CONFIG, "//Project/Path")).toBe("C:\\Projekte\\<neu>");
    expect(xmlGet(CONFIG, "//Entry[@key='ProjectName']/@value")).toBe("Vorlage");
    expect(xmlGet(CONFIG, '//Entry[@key="Client"]/@value')).toBe("—");
    expect(xmlGet(CONFIG, "//Settings/Entry[3]")).toBe("m");
    expect(xmlGet(CONFIG, "//Number")).toBe("");
    expect(xmlGet(CONFIG, "//Fehlt")).toBeNull();
    expect(xmlGetAll(CONFIG, "//Entry/@key")).toEqual(["ProjectName", "Client", "Units"]);
  });
});

describe("xmlSet", () => {
  it("ändert nur die Stelle, der Rest bleibt Byte für Byte", () => {
    const out = xmlSet(CONFIG, "//Entry[@key='ProjectName']/@value", "26-014 Neubau <Meier> & Söhne");
    expect(out).toBe(CONFIG.replace('value="Vorlage"', 'value="26-014 Neubau &lt;Meier&gt; &amp; Söhne"'));
    expect(xmlGet(out, "//Entry[@key='ProjectName']/@value")).toBe("26-014 Neubau <Meier> & Söhne");
  });

  it("setzt Text, füllt leere Elemente und ergänzt fehlende Attribute", () => {
    let out = xmlSet(CONFIG, "/Configuration/Project/Name", "Neubau Meier");
    out = xmlSet(out, "//Number", "26-014");
    out = xmlSet(out, "//Entry[@key='Units']/@scale", 1000);
    out = xmlSet(out, "//Entry[@key='Client']/@value", 'Stadt "Nord"');
    expect(xmlGet(out, "//Project/Name")).toBe("Neubau Meier");
    expect(out).toContain("<Number>26-014</Number>");
    expect(xmlGet(out, "//Entry[@key='Units']/@scale")).toBe("1000");
    expect(out).toContain(`value='Stadt "Nord"'`);
    expect(out.split("\n")[1]).toBe("<!-- vom Programm erzeugt, nicht von Hand ändern -->");
  });

  it("alle Treffer, fehlende Treffer, kaputtes XML", () => {
    const all = xmlSet(CONFIG, "//Entry/@value", "x", { all: true });
    // das dritte Entry hatte kein value-Attribut: es wird ergänzt
    expect(xmlGetAll(all, "//Entry/@value")).toEqual(["x", "x", "x"]);
    expect(() => xmlSet(CONFIG, "//Fehlt", "x")).toThrow(XmlError);
    expect(xmlSet(CONFIG, "//Fehlt", "x", { missing: "ignore" })).toBe(CONFIG);
    expect(() => xmlGet("<a><b></a>", "//b")).toThrow(/does not match/);
  });
});
