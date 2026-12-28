// Mitschnitt aller Graph-Anfragen für die OpenAPI-Teilmenge (mock-graph/update-openapi-subset.sh, GRAPH_DUMP=<datei>):
// zentral für JEDE Testdatei. Vorher schrieben nur 5 Dateien ihren Mitschnitt (afterAll je Datei) – die Anfragen aller
// anderen fehlten in der Teilmenge, und jede Zusammenführung wurde rot (0.1.15).
import { afterAll } from "vitest";

afterAll(async () => {
  if (!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.GRAPH_DUMP) return;
  const { dumpRequests } = await import("./testing");
  await dumpRequests();
});
