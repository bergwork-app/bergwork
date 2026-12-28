// Sandbox für Automationscode: QuickJS (MIT) als WebAssembly, eigener Speicher und eigene Zeitgrenze. Der Code sieht
// nur, was hier hineingereicht wird: `bw` (jede Operation der Schnittstelle als Funktion, z. B. `bw.file_write({...})`),
// `bw.xml` (gezielte Änderungen in XML, domain/xml-edit.ts), `bw.log`/`console.log` (Protokoll des Laufs). Kein Zugriff
// auf die App, die Platte oder Tauri. `bw.notify(text, { level, folder })`: eine Meldung am Ende des Laufs (nur Text,
// kein Dialog, kein HTML; die Engine zeigt sie als Hinweis, ggf. mit „Ordner öffnen“). Jeder Aufruf geht durch `execute` (Rechte, Bestätigung, Rückgängig). Netz nur über
// `bw.http` zu Hosts, die das Manifest als `net:<host>` nennt (engine.ts, domain/permissions.ts `netAllowed`).
//
// Ablauf: Modul auswerten → `manifest` lesen (beim Speichern) bzw. `default(event, bw, settings)` aufrufen und auf das
// Ergebnis warten (asynchrone Aufrufe der Operationen werden als Promises in die Sandbox gereicht).

import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSHandle, type QuickJSRuntime, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { xmlGet, xmlGetAll, xmlSet } from "../../domain/xml-edit";

/** Grenzen je Lauf */
export const LIMITS = { memoryBytes: 64 * 1024 * 1024, stackBytes: 1024 * 1024, cpuMs: 10_000, totalMs: 5 * 60_000, calls: 500, logLines: 200 };

let module: Promise<QuickJSWASMModule> | null = null;

/** QuickJS laden; ein Fehlschlag (Netz, Pfad) wird nicht gemerkt – der nächste Lauf versucht es neu */
function quickjs(): Promise<QuickJSWASMModule> {
  module ??= import("@jitl/quickjs-wasmfile-release-sync")
    .then((m) => newQuickJSWASMModuleFromVariant(m.default))
    .catch((error: unknown) => {
      module = null;
      throw error;
    });
  return module;
}

/** Für Tests: Lader austauschen */
export const __setLoader = (load: (() => Promise<QuickJSWASMModule>) | null) => {
  module = load ? load().catch((error: unknown) => ((module = null), Promise.reject(error))) : null;
};

export interface SandboxHost {
  /** Operation der Schnittstelle ausführen (wirft bei Fehler; die Meldung landet im Code als Error) */
  call(op: string, args: unknown): Promise<unknown>;
  log(line: string): void;
  /** Meldung an den Nutzer am Ende des Laufs (die letzte zählt) */
  notify?(text: string, options: unknown): void;
  /** verfügbare Operationen (für `bw.<name>`) */
  ops: string[];
  /** Abbrechen (⚡-Menü): unterbricht Rechnen und wartende Aufrufe */
  signal?: AbortSignal;
}

export class AutomationError extends Error {}

/** Fehlertext eines abgebrochenen Laufs (Engine erkennt ihn) */
export const ABORTED = "aborted";

/** Läuft im Kopf jeder Automation: baut `bw` aus der Liste der Operationen */
const PRELUDE = `
const __ops = JSON.parse(__opsJson);
const bw = {};
for (const name of __ops) bw[name] = (args) => __call(name, JSON.stringify(args === undefined ? {} : args)).then((r) => JSON.parse(r));
bw.call = (name, args) => __call(String(name), JSON.stringify(args === undefined ? {} : args)).then((r) => JSON.parse(r));
const __fmt = (v) => (typeof v === "string" ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })());
bw.log = (...a) => __log(a.map(__fmt).join(" "));
bw.notify = (text, options) => { __notify(String(__fmt(text) ?? ""), JSON.stringify(options || {})); };
bw.http = (url, options) => __call("bw.http", JSON.stringify(Object.assign({}, options || {}, { url: String(url) }))).then((r) => {
  const res = JSON.parse(r);
  res.json = () => JSON.parse(res.text);
  return res;
});
bw.xml = {
  get: (text, path) => { const r = __xml("get", String(text), String(path), "", "{}"); return JSON.parse(r); },
  getAll: (text, path) => JSON.parse(__xml("getAll", String(text), String(path), "", "{}")),
  set: (text, path, value, options) => JSON.parse(__xml("set", String(text), String(path), String(value), JSON.stringify(options || {}))),
};
globalThis.bw = bw;
globalThis.console = { log: bw.log, info: bw.log, warn: bw.log, error: bw.log };
`;

function setup(vm: QuickJSContext, rt: QuickJSRuntime, host: SandboxHost, deadline: { cpu: number }) {
  const err = (message: string) => vm.newError(message);
  const call = vm.newFunction("__call", (nameH, argsH) => {
    const name = vm.getString(nameH);
    const args = JSON.parse(vm.getString(argsH)) as unknown;
    const d = vm.newPromise();
    host.call(name, args).then(
      (value) => {
        if (!vm.alive) return;
        const h = vm.newString(JSON.stringify(value ?? null));
        d.resolve(h);
        h.dispose();
        deadline.cpu = Date.now() + LIMITS.cpuMs;
        runJobs(rt);
      },
      (error: unknown) => {
        if (!vm.alive) return;
        const h = err(error instanceof Error ? error.message : String(error));
        d.reject(h);
        h.dispose();
        deadline.cpu = Date.now() + LIMITS.cpuMs;
        runJobs(rt);
      },
    );
    d.settled.then(() => d.dispose());
    return d.handle;
  });
  vm.setProp(vm.global, "__call", call);
  call.dispose();
  const log = vm.newFunction("__log", (lineH) => {
    host.log(vm.getString(lineH));
  });
  vm.setProp(vm.global, "__log", log);
  log.dispose();
  const notify = vm.newFunction("__notify", (textH, optionsH) => {
    let options: unknown = {};
    try {
      options = JSON.parse(vm.getString(optionsH));
    } catch {
      // kaputte Optionen: nur der Text
    }
    host.notify?.(vm.getString(textH), options);
  });
  vm.setProp(vm.global, "__notify", notify);
  notify.dispose();
  const xml = vm.newFunction("__xml", (kindH, textH, pathH, valueH, optionsH) => {
    const kind = vm.getString(kindH);
    const text = vm.getString(textH);
    const path = vm.getString(pathH);
    try {
      const out = kind === "get" ? xmlGet(text, path) : kind === "getAll" ? xmlGetAll(text, path) : xmlSet(text, path, vm.getString(valueH), JSON.parse(vm.getString(optionsH)) as object);
      return vm.newString(JSON.stringify(out));
    } catch (error) {
      return { error: err(error instanceof Error ? error.message : String(error)) };
    }
  });
  vm.setProp(vm.global, "__xml", xml);
  xml.dispose();
  const opsJson = vm.newString(JSON.stringify(host.ops));
  vm.setProp(vm.global, "__opsJson", opsJson);
  opsJson.dispose();
  const r = vm.evalCode(PRELUDE, "prelude.js");
  if (r.error) {
    const e = vm.dump(r.error);
    r.error.dispose();
    throw new AutomationError(String(e?.message ?? e));
  }
  r.value.dispose();
}

function errorText(vm: QuickJSContext, h: QuickJSHandle): string {
  const e = vm.dump(h) as { name?: string; message?: string; stack?: string } | string;
  if (typeof e === "string") return e;
  const where = e?.stack?.split("\n").find((l) => l.includes("automation.js"))?.trim();
  return `${e?.message ?? JSON.stringify(e)}${where ? ` (${where})` : ""}`;
}

/** Modul auswerten; liefert den Namensraum (Handle) oder wirft */
function loadModule(vm: QuickJSContext, rt: QuickJSRuntime, code: string): QuickJSHandle {
  const r = vm.evalCode(code, "automation.js", { type: "module" });
  if (r.error) {
    const text = errorText(vm, r.error);
    r.error.dispose();
    throw new AutomationError(text);
  }
  runJobs(rt);
  const state = vm.getPromiseState(r.value);
  if (state.type === "pending") {
    r.value.dispose();
    throw new AutomationError("Top-level await is not supported in automations");
  }
  if (state.type === "rejected") {
    const text = errorText(vm, state.error);
    state.error.dispose();
    r.value.dispose();
    throw new AutomationError(text);
  }
  if (state.value !== r.value) r.value.dispose();
  return state.value;
}

async function withVm<T>(host: SandboxHost, fn: (vm: QuickJSContext, rt: QuickJSRuntime, deadline: { cpu: number }) => Promise<T>): Promise<T> {
  const Q = await quickjs();
  const rt = Q.newRuntime();
  rt.setMemoryLimit(LIMITS.memoryBytes);
  rt.setMaxStackSize(LIMITS.stackBytes);
  const deadline = { cpu: Date.now() + LIMITS.cpuMs };
  rt.setInterruptHandler(() => Date.now() > deadline.cpu || !!host.signal?.aborted);
  const vm = rt.newContext();
  let failed = false;
  try {
    setup(vm, rt, host, deadline);
    return await fn(vm, rt, deadline);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    // Aufräumen entscheidet nie über den Lauf: der Code ist fertig, seine Aufrufe sind ausgeführt. Ein Abbruch hier
    // lässt das WASM-Modul unbrauchbar zurück, also beim nächsten Lauf neu laden.
    for (const free of [() => vm.dispose(), () => rt.dispose()]) {
      try {
        free();
      } catch (error) {
        module = null;
        const message = error instanceof Error ? error.message : String(error);
        console.warn("automation sandbox cleanup failed", error);
        if (!failed) host.log(`[sandbox] cleanup failed, run kept as successful: ${message.slice(0, 300)}`);
      }
    }
  }
}

interface RuntimeInternals {
  ffi?: { QTS_ExecutePendingJob?: (rt: number, max: number, ctxOut: number) => number; QTS_FreeValuePointerRuntime?: (rt: number, value: number) => void };
  module?: { _malloc?: (bytes: number) => number; _free?: (ptr: number) => void; HEAPU8?: Uint8Array };
  rt?: { value?: number };
}

/** Wartende Jobs (Promise-Fortsetzungen) ausführen. Ersetzt `rt.executePendingJobs()` aus quickjs-emscripten 0.32:
 * die liest den Kontext des letzten Jobs über eine Sicht auf den WASM-Speicher, die sie vor dem Aufruf anlegt. Wächst
 * der Speicher im Job (große Dateien, viele Objekte), ist die Sicht leer, der Zeiger `undefined`, und sie legt einen
 * zweiten Kontext an, den nichts freigibt – `rt.dispose()` bricht dann mit `list_empty(&rt->gc_obj_list)` ab. */
function runJobs(rt: QuickJSRuntime): void {
  const i = rt as unknown as RuntimeInternals;
  const exec = i.ffi?.QTS_ExecutePendingJob;
  const freeValue = i.ffi?.QTS_FreeValuePointerRuntime;
  const mod = i.module;
  const rtPtr = i.rt?.value;
  if (!exec || !freeValue || !mod?._malloc || !mod._free || !mod.HEAPU8 || typeof rtPtr !== "number") {
    rt.executePendingJobs().dispose();
    return;
  }
  const out = mod._malloc(4);
  let valuePtr: number;
  try {
    new Int32Array(mod.HEAPU8.buffer, out, 1)[0] = 0;
    valuePtr = exec.call(i.ffi, rtPtr, -1, out);
  } finally {
    mod._free(out);
  }
  // Ergebnis (Zahl der Jobs oder Fehler eines Jobs) nur freigeben; ein Fehler kommt über die Promise im Code an
  freeValue.call(i.ffi, rtPtr, valuePtr);
}

const NO_HOST: SandboxHost = { call: () => Promise.reject(new Error("not available")), log: () => undefined, ops: [] };

/** Kopf aus dem Code lesen (ohne die Funktion auszuführen); wirft bei Syntaxfehlern */
export async function readManifest(code: string): Promise<{ manifest: unknown; hasDefault: boolean }> {
  return withVm(NO_HOST, async (vm, rt) => {
    const ns = loadModule(vm, rt, code);
    // `manifest` wie im App-Paket; `meta` als älterer/naheliegender Name (KI schreibt das gern)
    let meta = vm.getProp(ns, "manifest");
    if (vm.typeof(meta) === "undefined") {
      meta.dispose();
      meta = vm.getProp(ns, "meta");
    }
    const def = vm.getProp(ns, "default");
    const out = { manifest: vm.dump(meta) as unknown, hasDefault: vm.typeof(def) === "function" };
    meta.dispose();
    def.dispose();
    ns.dispose();
    return out;
  });
}

/** `default(event, bw, settings)` ausführen; liefert den Rückgabewert (JSON) */
export async function runCode(code: string, event: unknown, settings: unknown, host: SandboxHost): Promise<unknown> {
  return withVm(host, async (vm, rt, deadline) => {
    const ns = loadModule(vm, rt, code);
    const fn = vm.getProp(ns, "default");
    ns.dispose();
    if (vm.typeof(fn) !== "function") {
      fn.dispose();
      throw new AutomationError("The automation has no `export default async function`");
    }
    const json = (v: unknown) => {
      const r = vm.evalCode(`(${JSON.stringify(JSON.stringify(v ?? null))})`);
      const s = vm.unwrapResult(r);
      const parsed = vm.evalCode("JSON.parse");
      const parse = vm.unwrapResult(parsed);
      const out = vm.unwrapResult(vm.callFunction(parse, vm.undefined, s));
      s.dispose();
      parse.dispose();
      return out;
    };
    const ev = json(event);
    const st = json(settings);
    const bw = vm.getProp(vm.global, "bw");
    deadline.cpu = Date.now() + LIMITS.cpuMs;
    const called = vm.callFunction(fn, vm.undefined, ev, bw, st);
    fn.dispose();
    ev.dispose();
    st.dispose();
    bw.dispose();
    if (called.error) {
      const text = errorText(vm, called.error);
      called.error.dispose();
      throw new AutomationError(text);
    }
    const result = called.value;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AutomationError(`Timeout after ${LIMITS.totalMs / 1000} s`)), LIMITS.totalMs)));
    const settled = vm.resolvePromise(result);
    runJobs(rt);
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new AutomationError(ABORTED));
      if (host.signal?.aborted) onAbort();
      else host.signal?.addEventListener("abort", onAbort, { once: true });
    });
    const out = await Promise.race([settled, timeout, aborted]).finally(() => {
      clearTimeout(timer);
      if (onAbort) host.signal?.removeEventListener("abort", onAbort);
    });
    result.dispose();
    if (out.error) {
      const text = errorText(vm, out.error);
      out.error.dispose();
      throw new AutomationError(text);
    }
    const value = vm.dump(out.value) as unknown;
    out.value.dispose();
    return value;
  });
}
