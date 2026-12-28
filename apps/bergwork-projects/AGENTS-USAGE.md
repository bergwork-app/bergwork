# berg:work Projects for AI agents

For Claude Code, Codex, Claude Desktop, VS Code/Copilot and other MCP clients that *use* berg:work Projects. Developers
of the app read AGENTS.md; the full interface is [docs/API-MCP.md](docs/API-MCP.md) and
[docs/openapi.json](docs/openapi.json).

## Connect (an agent does it itself)

When the user says „use berg:work …“ and the app is installed, run its program once with:

```sh
bergwork-projects --mcp-install claude-code   # or codex, claude-desktop, vscode, all (= every installed assistant)
bergwork-projects --mcp-status --json         # what is connected ({"v":1, "assistants":[…]})
bergwork-projects --mcp-uninstall all         # remove exactly this entry again
```

Exit codes: 0 done, 1 error, 2 waiting for the user to confirm in the app, 3 declined, 4 assistant not installed.
berg:work Projects comes to the front and asks the user first („Codex wants to use berg:work Projects“: switch the
interface on, an own access with confirmation of every change, the entry). The command waits up to 110 seconds; on exit
code 2 check again with `--mcp-status`, do not repeat the install. Connecting works before the user has signed in, the
tools answer only afterwards. `--mcp-uninstall` does not ask; it also revokes the access, the interface stays on.

It adds the entry `bergwork-projects` (this program with `--mcp-stdio`) after a backup in the app's data folder; the token
goes only into the system keychain. In the files of Codex, Claude Desktop and VS Code every other byte stays as it was,
and `--mcp-uninstall` restores them exactly. Claude Code writes its own file (`claude mcp add-json` / `remove`): only
this entry comes and goes there, the formatting is Claude Code's. Restart or reload the assistant afterwards so it sees
the new server. Checked on Linux; Windows and macOS are not checked yet.

Where the program usually is (installer defaults): Windows `%LOCALAPPDATA%\bergwork Projects\bergwork-projects.exe`, macOS `/Applications/bergwork Projects.app/Contents/MacOS/bergwork-projects`, Linux the AppImage where it was saved (`bergwork-projects*.AppImage`).
In the app the same is under Account › My settings › Connections › AI assistant (optional).

## What you can do

About 160 tools, one per action of the app. Projects, people and statuses accept names: a project as ID, number (`26-014`),
name or a unique part of it (`Sonnenhain`); a person as ID, email, name, first name or `me`.

| Task | Tools |
| --- | --- |
| Overview, open work per project | `projects_list`, `project_get`, `search` |
| New tasks since … / my due tasks | `tasks_list` (`projectId`, `createdSince`, `assignee: "me"`, `dueBefore`) |
| Create, change, finish a task | `task_create`, `task_update` (`done: true`), `task_move`, `task_comment` |
| Calendar | `events_list` (`from`, `to`, `projectId`), `event_create`, `event_update` |
| Emails of a project, file one, task from an email | `mails_list` (`projectId`, `query`), `mail_assign`, `mail_task_create`, `mail_draft_create` |
| Files in the project storage | `files_list`, `files_search`, `file_read`, `file_write` (`text` or `base64`), `files_move` |
| Time for billing | `time_segments`, `time_export` (`format: "csv"`) |
| Automations | `automations_list`, `automation_run` (`dryRun`) |
| A bug in berg:work | `bug_report` |

Example – "Are there new to-dos in project Sonnenhain? If not, add a calendar entry":

```text
tasks_list  { "projectId": "Sonnenhain", "createdSince": "2026-12-14" }      → total: 0
event_create { "title": "Sonnenhain: check status", "start": "2026-12-22T09:00", "end": "2026-12-22T09:30", "projectId": "Sonnenhain" }
```

## Rules

- Every change takes effect at once in the app and in Microsoft 365 and can be undone there (Ctrl Z). Depending on the
  connection the user confirms changes in the app; a refusal comes back as an error (403) – do not retry.
- `mail_send`, `chat_send`, `chat_forward` and `event_respond` reach other people and cannot be undone: only when the
  user asked for exactly that.
- Errors come back as tool errors with a reason (`isError`). A project that is not unique lists the candidates.
- The app has to run and be signed in; otherwise the interface answers 503.

## Report a bug

1. `bug_report { "summary": "…", "steps": "…" }` returns the issue text, `issueUrl` (the prefilled form of the public
   repository) and `searchUrl`. It contains version, commit, platform, counts and redacted log lines – no mails, names,
   paths or tokens. It sends nothing.
2. Search `searchUrl` for an existing issue. Show the user the text and the link; the user submits it.
3. To find the cause in the code: see "Bug in berg:work" in the repository's [AGENTS.md](../../AGENTS.md#bug-in-bergwork).
