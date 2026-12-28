#!/usr/bin/env python3
"""Dev server with fresh files and headers needed by WASM worker imports.

Also accepts debug reports (POST /__debug/report) from the in-app capture
dialog and the corpus sweep, and writes them to
test/reports/<session>/<NN>-<slug>/ (override the root
with FERNWORK_REPORT_DIR). This endpoint exists only in this local server.
"""
import base64
import datetime
import errno
import http.server
import json
import os
import re
import subprocess
import sys

REPORT_ENDPOINT = "/__debug/report"
# GET /__server/<id> answers 200 only for the id this process was started with (FW_SERVER_ID), else 404: a test run can
# tell its own server from one of another worktree on the same port (test/support/test-server.mjs).
SERVER_ENDPOINT = "/__server/"
SERVER_ID = os.environ.get("FW_SERVER_ID", "")
MAX_REPORT_BYTES = 25 * 1024 * 1024
TIMELINE_SECONDS = 30
ROOT = os.path.dirname(os.path.abspath(__file__))
PACKAGES_ROOT = os.path.realpath(os.path.join(ROOT, "..", "..", "packages"))
REPORT_ROOT = os.environ.get("FERNWORK_REPORT_DIR") or os.path.join(
    ROOT, "test", "reports"
)


def _safe_segment(value, fallback):
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", str(value or "")).strip("-")
    return cleaned[:60] or fallback


def _slug(note):
    words = re.findall(r"[A-Za-z0-9]+", note or "")[:6]
    return "-".join(words).lower()[:48] or "report"


def _next_index(session_dir):
    numbers = [
        int(name.split("-", 1)[0])
        for name in os.listdir(session_dir)
        if re.match(r"^\d+-", name)
    ]
    return max(numbers, default=0) + 1


def _clock(ms):
    return datetime.datetime.fromtimestamp(ms / 1000).strftime("%H:%M:%S.%f")[:-3]


def _short_json(value, limit=240):
    if value is None:
        return ""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return text if len(text) <= limit else text[:limit] + "…"


EXPECTED_RENDER_ERRORS = {"revision-conflict", "render-cancelled", "cancelled"}


# Successful engine requests that only support rendering and caching; edits,
# exports and session changes stay in the timeline.
ROUTINE_ENGINE_REQUESTS = {"cancelRender", "inspectPage", "putResource", "releaseResource", "checkpoint", "recoverySnapshot"}


def _is_render_noise(entry):
    data = entry.get("data") or {}
    kind = str(data.get("type", ""))
    if entry.get("event") != "engine.response":
        return False
    if data.get("ok") is not False:
        return kind.startswith("render") or kind in ROUTINE_ENGINE_REQUESTS
    return kind.startswith("render") and (data.get("error") or {}).get("code") in EXPECTED_RENDER_ERRORS


# Continuous gestures (pinch zoom, scrolling) emit one event per frame.
COLLAPSIBLE_EVENTS = {"ui.zoom", "ui.page"}


def _run_signature(entry):
    data = entry.get("data") or {}
    event = entry.get("event")
    if event in COLLAPSIBLE_EVENTS:
        return (event,)
    if event != "engine.response" or data.get("type") != "applyTransaction" or data.get("ok") is False:
        return None
    commands = data.get("commands") or [{"type": kind} for kind in data.get("commandTypes") or []]
    return (event,) + tuple((command.get("type"), command.get("targetId")) for command in commands)


def _entry_details(entry):
    data = entry.get("data")
    if entry.get("event") != "engine.response" or not isinstance(data, dict):
        return _short_json(data)
    ordered = {key: data[key] for key in ("type", "ok", "error") if key in data}
    ordered.update({key: value for key, value in data.items() if key not in ordered})
    return _short_json(ordered, 600)


def _timeline(events, captured_ms, marker_seq):
    cutoff = captured_ms - TIMELINE_SECONDS * 1000
    lines = []
    hidden = 0
    run_signature = None
    run_count = 0
    run_first = ""
    for entry in events:
        if entry.get("t", 0) < cutoff:
            continue
        if _is_render_noise(entry):
            hidden += 1
            continue
        level = entry.get("level", "info")
        label = "**ERROR**" if level == "error" else "**WARN**" if level == "warn" else level
        marker = "  <- report captured" if entry.get("seq") == marker_seq else ""
        details = _entry_details(entry)
        details = " `" + details.replace("`", "'") + "`" if details else ""
        signature = _run_signature(entry)
        # Consecutive identical edits (a drag, a held arrow key) and gesture
        # events collapse into one line that keeps the last payload.
        if signature is not None and signature == run_signature and not marker:
            run_count += 1
            lines[-1] = "- {} {} {} ×{} (last shown){} (first{})".format(
                _clock(entry.get("t", 0)), label, entry.get("event", ""), run_count, details, run_first)
            continue
        run_signature, run_count, run_first = signature, 1, details
        lines.append("- {} {} {}{}{}".format(_clock(entry.get("t", 0)), label, entry.get("event", ""), details, marker))
    if hidden:
        lines.append("- ({} routine engine responses (render, inspect, resources) hidden; see events.jsonl)".format(hidden))
    return lines or ["- (no events in the last {} s)".format(TIMELINE_SECONDS)]


def _context_lines(snapshot):
    pdf = snapshot.get("pdf") or {}
    doc = pdf.get("document") or {}
    lines = []
    if doc:
        page = pdf.get("pageIndex")
        lines.append("- PDF: {} (page {} of {}, zoom {}%)".format(
            doc.get("name", "?"),
            page + 1 if isinstance(page, int) else "?",
            doc.get("pageCount", "?"),
            round(pdf["zoom"] * 100) if isinstance(pdf.get("zoom"), (int, float)) else "?",
        ))
    else:
        lines.append("- PDF: none open")
    if pdf:
        lines.append("- Tool: {}".format(pdf.get("tool")))
        if pdf.get("selection"):
            lines.append("- Selection: `{}`".format(_short_json(pdf["selection"])))
        if pdf.get("selectedAnnotations"):
            lines.append("- Selected annotation properties: `{}`".format(_short_json(pdf["selectedAnnotations"], 800)))
        if pdf.get("selectedObjectBoxes"):
            lines.append("- Selected object boxes: `{}`".format(_short_json(pdf["selectedObjectBoxes"], 400)))
        if pdf.get("engine"):
            lines.append("- Engine: `{}`".format(_short_json(pdf["engine"], 400)))
        if pdf.get("lastError"):
            lines.append("- Last live PDF error: {}".format(pdf["lastError"]))
        lines.append("- Build: {}".format(pdf.get("bundleVersion", "?")))
    lines.append("- Page URL: {}".format(snapshot.get("url", "")))
    if snapshot.get("browser"):
        lines.append("- Browser: {}".format(snapshot["browser"]))
    if snapshot.get("viewport"):
        lines.append("- Viewport: `{}`".format(_short_json(snapshot["viewport"])))
    return lines


def _region_argument(region):
    if not isinstance(region, dict):
        return []
    try:
        x, y, width, height = (int(round(float(region[key]))) for key in ("x", "y", "width", "height"))
    except (KeyError, TypeError, ValueError):
        return []
    if width <= 0 or height <= 0:
        return []
    return ["-R{},{},{},{}".format(x, y, width, height)]


def _capture_screen(path, region=None):
    if sys.platform != "darwin":
        return False
    try:
        subprocess.run(["screencapture", "-x", "-t", "png"] + _region_argument(region) + [path], check=True, timeout=10)
        return os.path.exists(path)
    except Exception:
        return False


def _write_screenshot(payload, path):
    data_url = payload.get("screenshot")
    if isinstance(data_url, str) and data_url.startswith("data:image/png;base64,"):
        with open(path, "wb") as handle:
            handle.write(base64.b64decode(data_url.split(",", 1)[1]))
        return True
    if payload.get("captureScreen") is not True:
        return False
    return _capture_screen(path, payload.get("screenshotRegion"))


def write_report(payload):
    kind = "idea" if payload.get("kind") == "idea" else "bug"
    note = str(payload.get("note") or "").strip()
    session = _safe_segment(payload.get("sessionId"), datetime.datetime.now().strftime("%Y-%m-%d_%H%M"))
    session_dir = os.path.join(REPORT_ROOT, session)
    os.makedirs(session_dir, exist_ok=True)
    index = _next_index(session_dir)
    folder_name = "{:02d}-{}".format(index, _slug(note))
    folder = os.path.join(session_dir, folder_name)
    os.makedirs(folder)

    snapshot = payload.get("snapshot") or {}
    events = payload.get("events") or []
    captured_at = str(payload.get("capturedAt") or datetime.datetime.now().isoformat())
    try:
        captured_ms = datetime.datetime.fromisoformat(captured_at.replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        captured_ms = events[-1]["t"] if events else 0

    has_screenshot = _write_screenshot(payload, os.path.join(folder, "screenshot.png"))
    with open(os.path.join(folder, "state.json"), "w", encoding="utf-8") as handle:
        json.dump(snapshot, handle, indent=2, ensure_ascii=False)
    if events:
        with open(os.path.join(folder, "events.jsonl"), "w", encoding="utf-8") as handle:
            for entry in events:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    pdf = snapshot.get("pdf") or {}
    doc = pdf.get("document") or {}
    title = note.splitlines()[0] if note else "(no description)"
    source = str(payload.get("source") or "manual")
    front = [
        "---",
        "kind: {}".format(kind),
        "status: open",
        "source: {}".format(source),
        "session: {}".format(session),
        "captured: {}".format(captured_at),
        "pdf: {}".format(json.dumps(doc.get("name", ""), ensure_ascii=False)),
        "tool: {}".format(pdf.get("tool", "")),
        "---",
        "",
        "# {}: {}".format("Bug" if kind == "bug" else "Idea", title),
        "",
    ]
    body = []
    if note and "\n" in note:
        body += [note, ""]
    if payload.get("details"):
        body += ["## Check details", "", "```json", json.dumps(payload["details"], indent=2, ensure_ascii=False), "```", ""]
    if has_screenshot:
        body += ["![screenshot](./screenshot.png)", ""]
    body += ["## Context", ""] + _context_lines(snapshot) + [""]
    if kind == "bug":
        body += ["## Timeline (last {} s before capture)".format(TIMELINE_SECONDS), ""]
        body += _timeline(events, captured_ms, payload.get("markerSeq")) + [""]
        body += ["Files: `events.jsonl` (full log, last 2 min before the report dialog opened), `state.json` (app state at that moment)", ""]
    with open(os.path.join(folder, "note.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(front + body))

    index_path = os.path.join(session_dir, "index.md")
    if not os.path.exists(index_path):
        with open(index_path, "w", encoding="utf-8") as handle:
            handle.write("# Test session {}\n\n".format(session))
    with open(index_path, "a", encoding="utf-8") as handle:
        handle.write("- [{:02d} {}: {}](./{}/note.md)\n".format(index, kind, title, folder_name))

    return {"folder": os.path.relpath(folder, ROOT), "screenshot": has_screenshot}


def _static_redirects():
    """The exact-path rules of _redirects (what Cloudflare applies in front of the assets): {source: (target, code)}."""
    rules = {}
    try:
        with open(os.path.join(ROOT, "_redirects"), encoding="utf-8") as handle:
            for line in handle:
                parts = [] if line.lstrip().startswith("#") else line.split()
                if len(parts) >= 2 and "*" not in parts[0] and ":" not in parts[0]:
                    rules[parts[0]] = (parts[1], int(parts[2]) if len(parts) > 2 else 302)
    except OSError:
        pass
    return rules


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def _redirect(self):
        path = self.path.split("?", 1)[0]
        rule = _static_redirects().get(path)
        if not rule:
            return False
        target, code = rule
        query = self.path[len(path):]
        if query and "?" not in target:
            fragment = ""
            if "#" in target:
                target, fragment = target.split("#", 1)
                fragment = "#" + fragment
            target = target + query + fragment
        self.send_response(code)
        self.send_header("Location", target)
        self.send_header("Content-Length", "0")
        self.end_headers()
        return True

    def do_GET(self):
        if self.path.startswith(SERVER_ENDPOINT):
            own = bool(SERVER_ID) and self.path[len(SERVER_ENDPOINT):] == SERVER_ID
            self._send_json(200 if own else 404, {"own": own})
            return
        if not self._redirect():
            super().do_GET()

    def do_HEAD(self):
        if not self._redirect():
            super().do_HEAD()

    def translate_path(self, path):
        clean = path.split("?", 1)[0].split("#", 1)[0].lstrip("/")
        # /packages/web-kit/… is shared code the site's assets/*.js re-export; build.mjs copies it into dist/.
        # /packages/pdf-editor/src/… is dev-only: e2e specs import editor modules in the page (never in dist/).
        for served in ("web-kit", os.path.join("pdf-editor", "src"), os.path.join("office-editor", "src")):
            prefix = "packages/" + served.replace(os.sep, "/") + "/"
            if clean.startswith(prefix):
                candidate = os.path.realpath(os.path.join(PACKAGES_ROOT, clean[len("packages/"):]))
                if candidate.startswith(os.path.join(PACKAGES_ROOT, served) + os.sep):
                    return candidate
        translated = super().translate_path(path)
        if os.path.exists(translated):
            return translated
        root = os.getcwd()
        if clean and not os.path.splitext(clean)[1]:
            html_candidate = os.path.join(root, clean + ".html")
            if os.path.exists(html_candidate):
                return html_candidate
        return translated

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()

    def _send_json(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path.split("?", 1)[0] != REPORT_ENDPOINT:
            self._send_json(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_REPORT_BYTES:
            self._send_json(413, {"error": "report size out of range"})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("report must be a JSON object")
            result = write_report(payload)
        except Exception as error:
            sys.stderr.write("[debug-report] failed: {}\n".format(error))
            self._send_json(400, {"error": str(error)})
            return
        sys.stderr.write("[debug-report] saved {}\n".format(result["folder"]))
        self._send_json(200, result)

    def log_message(self, fmt, *args):
        pass  # suppress noise; remove to see requests


class BurstThreadingHTTPServer(http.server.ThreadingHTTPServer):
    # Four browser workers can request many JS/CSS modules together. The
    # inherited listen backlog of five can refuse connections before a
    # request thread has a chance to accept them.
    request_queue_size = 128

if __name__ == "__main__":
    port = int(os.environ.get("PORT") or os.environ.get("PW_PORT") or (sys.argv[1] if len(sys.argv) > 1 else 8765))
    try:
        http.server.test(HandlerClass=NoCacheHandler, ServerClass=BurstThreadingHTTPServer,
                         port=port, bind="127.0.0.1")
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        sys.exit("serve.py: port {} is taken by another server, maybe of another worktree (ss -ltnp | grep :{}). "
                 "Choose another port; a Playwright run finds a free one itself when PW_PORT is not set.".format(port, port))
