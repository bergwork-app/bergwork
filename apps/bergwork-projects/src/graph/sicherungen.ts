import { CLASH, merge3, sameJson as same } from "../domain/doc-merge";
import { ablagenView, applyAblagen, mergeAblagen, type AblageValue } from "../domain/ablagen";
import { applyPersonalDoc, applySetupDoc, applyTimeDoc, personalToDoc, setupToDoc, timeToDoc } from "./docs";
import { unlinkCopy } from "../domain/event-copy";
import { unsendMail } from "../domain/mail-actions";
import { stableId, uid } from "../domain/id";
import type { CalendarEvent, GraphRef, State } from "../domain/types";
import { t } from "../i18n";
import "../i18n/hinweise";
import "../i18n/anmeldung";
import { accountKey, parkEntries, parkedFor, removeParked, type AccountId, type ParkedEntry } from "./account";
import { ohneGastfreigabe } from "./ops";
import { COLLECTION, mark, type OpQueue, type QueuedOp } from "./queue";
import type { GraphSyncOptions, StoreApi } from "./sync";
import type { KeyValueStore } from "./types";

function invalid(): never {
  throw new Error(t("anm.restore.failed"));
}

// Solange die erste Frage zur Einladung offen ist, hat die Neuanlage noch keinen Auftrag.
function localEvents(s: State, ops: QueuedOp[]) {
  const planned = new Set(ops.filter(o => o.kind === "event.create" || o.kind === "event.detach").map(o => o.ref));
  return s.events.filter(e => !e.graph && !e.linked && (e.draft || (e.ownerId === s.me && !planned.has(e.id))));
}

export async function parkQueue(store: StoreApi, kv: KeyValueStore, queue: OpQueue, owner: AccountId, reason: string, now: number) {
  const account = accountKey(owner);
  const state = store.getState();
  const count = queue.size + localEvents(state, queue.ops).length;
  if (!count && (await parkedFor(kv, owner)).length) return;
  const snapshot = await store.keepBeforeReset?.(reason, account) || null;
  if (!count) {
    if (snapshot) await store.releaseSession?.(account, snapshot);
    return;
  }
  const key = uid(`queue:parked:${account}:${now}`);
  const ops = queue.ops.map(ohneGastfreigabe);
  try {
    await kv.set(key, ops);
    // Ohne native Ordner braucht der Speicher selbst den zum Auftrag gehörenden Stand.
    if (!snapshot) await kv.set(key + ":state", state);
    await parkEntries(kv, [{ key, snapshot, account, email: owner.email, count, at: new Date(now).toISOString() }]);
  } catch (error) {
    // Nur den eigenen, noch nicht eingetragenen Versuch aufräumen. Das Original bleibt aktiv.
    await kv.set(key, null);
    if (!snapshot) await kv.set(key + ":state", null);
    else await store.releaseSession?.(account, snapshot);
    throw error;
  }
}

/** Früher folgte state_keep auf den Verzeichniseintrag. Nur Sicherungen dieses
 * Kontos im passenden Zeitfenster verwenden, nie eine andere Sitzung als Ersatz. */
async function resolveNames(store: StoreApi, account: string, entries: ParkedEntry[]) {
  const legacy = entries.filter(e => e.snapshot === undefined);
  if (!legacy.length) return;
  const names = (await store.sessions?.(account) ?? []).filter(n => /^vorher-\d+-(abmelden|anderes-konto|anderer-mandant)$/.test(n));
  for (const [i, entry] of legacy.entries()) {
    const start = Math.floor(Date.parse(entry.at) / 1000);
    const next = legacy[i + 1];
    const end = next ? Math.floor(Date.parse(next.at) / 1000) : Infinity;
    const match = names.filter(n => {
      const time = Number(n.split("-")[1]);
      return time >= start && time < end;
    });
    const exact = match.filter(n => Number(n.split("-")[1]) === start);
    if (exact.length === 1) entry.snapshot = exact[0];
    else if (match.length === 1) entry.snapshot = match[0];
  }
}

async function release(store: StoreApi, kv: KeyValueStore, entries: ParkedEntry[]) {
  await removeParked(kv, entries);
  for (const p of entries) if (p.snapshot) await store.releaseSession?.(p.account, p.snapshot);
}

type Item = { id: string; graph?: GraphRef };
const items = (s: State, key: keyof State) => s[key] as Item[] | undefined;
const collections: Partial<Record<string, keyof State>> = { ...COLLECTION, group: "projectGroups", mailShare: "mails", eventLink: "events", notice: "notices" };
const target = (op: QueuedOp) => collections[op.kind.split(".")[0]!];
const entryKey = (op: QueuedOp) => target(op) ? target(op) + ":" + op.ref : op.key;

function keepDraft(state: State, old: CalendarEvent) {
  const { graph, seriesId, ...copy } = unlinkCopy({ ...old });
  const id = stableId("ev", JSON.stringify(copy));
  if (!state.events.some(e => e.id === id)) state.events.push({ ...copy, id, draft: true });
}

/** Dokumentaufträge lesen beim Ausführen die Werte aus dem Zustand. */
function mergeDocument(s: State, op: QueuedOp) {
  function apply<T extends object>(current: T | null, write: (doc: T) => void) {
    const doc = { ...current } as Record<string, unknown>;
    for (const k of new Set([...Object.keys(op.fields ?? {}), ...Object.keys(op.base ?? {})])) {
      const value = merge3(op.base?.[k], op.fields?.[k], doc[k]);
      if (value === CLASH) return false;
      doc[k] = value;
    }
    write(doc as T);
    return true;
  }
  switch (op.kind) {
    case "doc.setup": return apply(setupToDoc(s), doc => applySetupDoc(s, doc));
    case "doc.personal": return apply(personalToDoc(s), doc => applyPersonalDoc(s, doc));
    case "doc.time": return apply(timeToDoc(s), doc => applyTimeDoc(s, doc, () => true));
    case "doc.ablagen": return apply(ablagenView(s), doc => {
      const changes: Record<string, AblageValue | null> = {};
      for (const k of Object.keys(op.fields ?? {})) changes[k] = doc[k] ?? null;
      applyAblagen(s, mergeAblagen(null, changes, new Date(op.createdAt).toISOString(), undefined));
    });
    default: return true;
  }
}

/** Neueste Sitzung zuerst. Aus älteren nur die offenen Einträge übernehmen,
 * niemals den ganzen inzwischen veralteten Posteingang oder Kalender. */
async function merge(state: State, ops: QueuedOp[], old: State, pending: QueuedOp[], conflicts: QueuedOp[]) {
  const newer = new Map(ops.map(o => [entryKey(o), o]));
  const wanted = new Map<string, QueuedOp[]>();
  for (const op of pending) {
    const key = entryKey(op);
    if (!wanted.has(key)) wanted.set(key, []);
    wanted.get(key)!.push(op);
  }
  for (const e of old.events) {
    if (!e.draft || e.graph || wanted.has("events:" + e.id)) continue;
    const cur = state.events.find(x => x.id === e.id);
    if (!cur && !newer.has("events:" + e.id)) state.events.push(e);
    else if (!same(e, cur)) {
      keepDraft(state, e);
      mark(state, { kind: "event.create", key: "event.create:" + e.id, ref: e.id }, t("hw.warum.clash"));
    }
  }
  for (const [key, group] of wanted) {
    const op = group[0]!;
    const collection = target(op);
    const previous = collection && items(old, collection)?.find(x => x.id === op.ref);
    const current = collection && items(state, collection)?.find(x => x.id === op.ref);
    const next = newer.get(key);
    const clash = next || (current && previous && (!current.graph || current.graph.id !== previous.graph?.id ||
      !current.graph.etag || current.graph.etag !== previous.graph.etag));
    const differs = !same(previous, current) || group.some(o => !ops.some(x => x.key === o.key && same(o.fields, x.fields) && same(o.data, x.data)));
    if (clash ? differs : !mergeDocument(state, op)) {
      if (collection === "events" && previous) keepDraft(state, previous as CalendarEvent);
      if (collection === "mails" && previous && (op.kind === "mail.draft" || op.kind === "mail.send")) {
        const { eigeneFassung } = await import("./exec-entwurf");
        const id = stableId("mail", JSON.stringify(previous));
        if (!state.mails.some(m => m.id === id)) eigeneFassung(state, previous as State["mails"][number], id);
      }
      mark(state, op, t("hw.warum.clash"));
      conflicts.push(op);
      continue;
    }
    if (next) continue;
    if (collection && previous) {
      const list = items(state, collection);
      if (list && current) list[list.indexOf(current)] = previous;
      else if (list) list.push(previous);
      else Object.assign(state, { [collection]: [previous] });
    }
    for (const o of group) {
      const at = old.graph?.aufrufe?.[o.key];
      if (at) (state.graph!.aufrufe ??= {})[o.key] ??= at;
      const tx = old.graph?.terminTransaktionen?.[o.key];
      if (tx) (state.graph!.terminTransaktionen ??= {})[o.key] ??= tx;
      if (o.kind === "mailLink.set" && o.ref in old.conversations) state.conversations[o.ref] = old.conversations[o.ref]!;
      ops.push(o);
    }
  }
}

/** Eine wiederhergestellte Mail oder Chatnachricht erst nach erneutem Senden verschicken. */
function holdMessages(state: State, ops: QueuedOp[]) {
  return ops.filter(o => {
    if (o.kind === "mail.send") {
      unsendMail(state, o.ref);
      return false;
    }
    if (o.kind === "mailShare.put" && !state.mails.some(m => m.id === o.ref)) return false;
    if (o.kind === "message.post") {
      const m = state.chat.find(x => x.id === o.ref);
      if (m) m.sendError = { at: new Date().toISOString(), text: t("chat.notSent") };
      return false;
    }
    return true;
  });
}

async function readOps(kv: KeyValueStore, entry: ParkedEntry, key: string) {
  const ops = await kv.get<QueuedOp[]>(entry.key);
  if (!Array.isArray(ops) || ops.some(o => o.konto && o.konto !== key)) invalid();
  return ops.map(o => {
    if (o.kind.startsWith("task.") && o.data?.aussen) {
      return { ...o, data: { ...o.data, aussen: { ...o.data.aussen, ok: false } } };
    }
    return ohneGastfreigabe(o);
  });
}

export async function finishRestore(store: StoreApi, kv: KeyValueStore, queue: OpQueue, account: AccountId, now: number) {
  const marker = store.getState().graph?.wiederaufnahme;
  if (!marker) return;
  const entries = (await parkedFor(kv, account)).filter(e => marker.keys.includes(e.key));
  if (entries.length) {
    if (store.persistDurably && !(await store.persistDurably())) throw new Error(t("hw.save.failed"));
    const ops = (await Promise.all(entries.map(e => readOps(kv, e, accountKey(account))))).flat();
    const byId = new Map(ops.map(o => [o.id, o]));
    await queue.restore(marker.ids.map(id => byId.get(id) ?? invalid()), now);
    await resolveNames(store, accountKey(account), entries);
    await release(store, kv, entries);
  }
  store.applyExternal(d => { delete d.graph!.wiederaufnahme; });
}

export async function offerRestore(store: StoreApi, options: GraphSyncOptions, queue: OpQueue, account: AccountId, now: number, conflicts: QueuedOp[]) {
  const key = accountKey(account);
  const entries = await parkedFor(options.kv, account);
  const pending = entries.reduce((n, p) => n + p.count, 0);
  if (!pending || !store.startReal) return false;
  const choice = await options.decideRestore?.({ email: account.email, at: entries.at(-1)!.at, pending });
  if (choice !== "restore" && choice !== "fresh") return false;
  await resolveNames(store, key, entries);
  if (choice === "fresh") {
    await release(store, options.kv, entries);
    return false;
  }
  let state: State | undefined;
  const ops: QueuedOp[] = [];
  const available = entries.filter(e => e.snapshot !== undefined);
  if (!available.length) invalid();
  for (const p of available.reverse()) {
    const old = p.snapshot === null ? await options.kv.get<State>(p.key + ":state") : p.snapshot && await store.readSession?.(key, p.snapshot);
    if (!old || !old.graph?.account || accountKey(old.graph.account) !== key) invalid();
    const saved = await readOps(options.kv, p, key);
    const pending = saved.filter(o => !queue.erledigtSeitSicherung(o.id));
    // Eine erledigte Neuanlage darf auch beim Nachreihen aus dem Zustand nicht wiederkommen.
    for (const o of saved) {
      if (!queue.erledigtSeitSicherung(o.id) || !/\.(create|send|post|detach)$/.test(o.kind)) continue;
      const collection = target(o);
      const list = collection && items(old, collection);
      const at = list?.findIndex(x => x.id === o.ref && !x.graph);
      if (list && at !== undefined && at >= 0) list.splice(at, 1);
    }
    for (const e of localEvents(old, pending)) e.draft = true;
    if (!state) {
      state = old;
      ops.push(...pending);
    } else await merge(state, ops, old, pending, conflicts);
  }
  if (!state) return false;
  const seen = new Set(queue.ops.map(o => o.key));
  const open = holdMessages(state, ops).filter(o => {
    if (seen.has(o.key)) return false;
    seen.add(o.key);
    return true;
  });
  state.wiederhergestellt = new Date(now).toISOString();
  state.graph!.wiederaufnahme = { keys: available.map(e => e.key), ids: open.map(o => o.id) };
  store.startReal(state);
  await finishRestore(store, options.kv, queue, account, now);
  if (entries.length !== available.length) options.restoreWarning?.(t("anm.restore.failed"));
  return true;
}
