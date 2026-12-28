// Nachgeladen: Vorlagen, Projekt-Einstellungen und Neues Projekt ziehen den Automations-Teil erst beim Aufklappen
import type { ComponentProps } from "react";
import { nachladen } from "../../ui/nachladen";
import type { LevelAutomations as Eager } from "./LevelAutomations";

const Level = nachladen("automationen-ebene", () => import("./LevelAutomations").then((m) => ({ default: m.LevelAutomations })));

export function LevelAutomations(props: ComponentProps<typeof Eager>) {
  return (
    <Level {...props} />
  );
}
