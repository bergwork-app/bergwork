import { describe, expect, it } from "vitest";
import { PROJECT_TABS, COMPANY_TABS } from "../store/nav";
import { MOBILE_TAB_SLOTS, pinnedTabs } from "./mobileTabs";

describe("mobile Tab-Leiste", () => {
  it("zeigt höchstens vier Bereiche neben „Mehr“, in der Reihenfolge der Reiterleiste", () => {
    expect(pinnedTabs("project", PROJECT_TABS)).toEqual(["files", "mail", "tasks", "chat"]);
    expect(pinnedTabs("personal", PROJECT_TABS)).toEqual(["mail", "tasks", "chat", "calendar"]);
    expect(pinnedTabs("company", COMPANY_TABS)).toHaveLength(MOBILE_TAB_SLOTS);
  });

  it("übernimmt die eigene Auswahl, sortiert nach Reiterleiste, und verwirft Unbekanntes", () => {
    expect(pinnedTabs("project", PROJECT_TABS, ["notes", "chat", "people", "mail"])).toEqual(["mail", "chat", "notes"]);
  });

  it("braucht kein „Mehr“, wenn alle Bereiche passen", () => {
    expect(pinnedTabs("project", ["files", "mail", "tasks"], ["mail"])).toEqual(["files", "mail", "tasks"]);
  });

  it("fällt auf die ersten Bereiche zurück, wenn die Auswahl leer ist", () => {
    expect(pinnedTabs("personal", PROJECT_TABS, [])).toEqual(PROJECT_TABS.slice(0, MOBILE_TAB_SLOTS));
  });
});
