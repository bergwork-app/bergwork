// „Nach oben“ und Pos1/Ende in der Projektliste der Seitenleiste (ui/scrollJump). Nachgeladen: die Seitenleiste liegt
// im Startpfad, der Sprung-Baustein nicht (scripts/bundle-budget.mjs).

import { useEffect } from "react";
import { useListJump } from "../ui/scrollJump";

export default function SidebarJump({ list }: { list: HTMLElement | null }) {
  const jump = useListJump();
  const { ref } = jump;
  useEffect(() => {
    ref(list);
  }, [ref, list]);
  return jump.button;
}
