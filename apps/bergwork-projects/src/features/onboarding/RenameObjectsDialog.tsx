// Dialog „Bestehende Namen angleichen“ als globaler Dialog (z. B. aus dem Hinweis nach dem Umbenennen eines Projekts)

import type { DialogProps } from "../registry";
import type { ID } from "../../domain/types";
import { RenameDialog } from "./naming";

export default function RenameObjectsDialog({ request, onClose }: DialogProps<{ type: "rename-objects"; projectIds?: ID[] }>) {
  return <RenameDialog projectIds={request.projectIds} onClose={onClose} />;
}
