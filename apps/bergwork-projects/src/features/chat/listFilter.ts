// Chat-Kanalliste (Nice-to-have M5): „Ungelesen“ und „Meine Projekte“, Ungelesene oben. Der geöffnete Kanal (`keep`)
// bleibt sichtbar, und war er beim Öffnen ungelesen (`stuck`), bleibt er auch an seinem Platz oben.

import type { ChatChannel, ID, State } from "../../domain/types";
import { personalGroup } from "../../domain/selectors";

export interface ListOptions {
  /** ungelesen und nicht stumm */
  isNew: (id: ID) => boolean;
  onlyUnread: boolean;
  /** „Meine Projekte“: Projekte mit eigener Arbeit; null = alle */
  mine: ReadonlySet<ID> | null;
  keep: ID | null;
  stuck: ID | null;
}

/** „Meine Projekte“ wie in der Projektleiste (Meine): nicht archiviert, eigene Arbeit */
export const myProjectIds = (s: State): Set<ID> => new Set(s.projects.filter((p) => !p.archived && personalGroup(s, p.id) !== "none").map((p) => p.id));

export function arrangeChannels(list: readonly ChatChannel[], o: ListOptions): ChatChannel[] {
  const top = (c: ChatChannel) => o.isNew(c.id) || c.id === o.stuck;
  const mineOk = (c: ChatChannel) => !o.mine || c.kind !== "channel" || !c.projectId || o.mine.has(c.projectId);
  const shown = list.filter((c) => c.id === o.keep || (mineOk(c) && (!o.onlyUnread || top(c))));
  return [...shown.filter(top), ...shown.filter((c) => !top(c))];
}
