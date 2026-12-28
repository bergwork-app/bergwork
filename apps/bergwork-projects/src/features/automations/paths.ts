import type { ID, State } from "../../domain/types";

/** Pfad einer Datei in ihrer Ablage („Ordner/Unterordner/Name“) */
export function statePathOf(s: State, id: ID): string {
  const parts: string[] = [];
  let n = s.files.find((f) => f.id === id);
  while (n) {
    parts.unshift(n.name);
    n = n.parentId ? s.files.find((f) => f.id === n!.parentId) : undefined;
  }
  return parts.join("/");
}
