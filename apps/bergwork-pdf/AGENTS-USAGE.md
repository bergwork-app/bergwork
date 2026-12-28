# berg:work PDF for AI agents

For Claude Code, Codex, Claude Desktop, VS Code/Copilot and other MCP clients that *use* berg:work PDF. Details of
every command and its limits: [cli/README.md](cli/README.md).

## Connect (an agent does it itself)

When the user says „use berg:work …“ and the app is installed, run its program once with:

```sh
bergwork-pdf --mcp-install claude-code   # or codex, claude-desktop, vscode, all (= every installed assistant)
bergwork-pdf --mcp-status --json         # what is connected ({"v":1, "assistants":[…]})
bergwork-pdf --mcp-uninstall all         # remove exactly this entry again
```

Exit codes: 0 done, 1 error, 4 assistant not installed. It adds the entry `bergwork-pdf` (this program with `--mcp-stdio`),
after a backup in the app's data folder. In the files of Codex, Claude Desktop and VS Code every other byte stays as it
was, and `--mcp-uninstall` restores them exactly. Claude Code writes its own file (`claude mcp add-json` / `remove`):
only this entry comes and goes there, the formatting is Claude Code's. Restart or reload the assistant afterwards so it
sees the new server. No token and no network: the assistant starts the app as a process; the tools run the app's own
engine in a hidden window (needs a desktop session). Checked on Linux; Windows and macOS are not checked yet.

Where the program usually is (installer defaults): Windows `%LOCALAPPDATA%\bergwork PDF\bergwork-pdf.exe`, macOS `/Applications/bergwork PDF.app/Contents/MacOS/bergwork-pdf`, Linux the AppImage where it was saved (`bergwork-pdf*.AppImage`).
In the app the same is under Info › Connect AI assistant… (optional).

From a checkout of the repository (developers, no installed app):

```sh
npm ci && npm run build:web -w @bergwork/pdf && npm ci --prefix apps/bergwork-image
claude mcp add bergwork-pdf -- node /path/to/repo/apps/bergwork-pdf/cli/bin/bergwork-pdf-cli.mjs mcp
```

Everything stays on the computer: local paths only, no URLs, no upload.

## What you can do

| Task | Tool |
| --- | --- |
| What is in this PDF (pages, text per page – 0 = scan –, forms, encryption) | `pdf_info` |
| Read the text | `pdf_text` |
| Merge PDFs | `pdf_merge` (`files`, `output`) |
| Rotate, delete, move, extract, split pages | `pdf_pages` (`action`, `pages: "1-3,5"`) |
| Black out names, numbers, a pattern – really removed, checked after saving | `pdf_redact` (`term`, `regex`) |
| Fill a form | `pdf_form_fields`, then `pdf_fill_form` (`values`, `flatten`) |
| Make a scan searchable | `pdf_ocr` (`lang: "deu"`, `output`) |
| Smaller file | `pdf_optimize` (`profile: "images"` keeps text) |
| Page as image | `pdf_render` (`inline: true` to look at it) |
| Password on/off | `pdf_protect`, `pdf_unlock` |
| Title, author, remove metadata | `pdf_metadata` |
| A bug in berg:work PDF | `pdf_bug_report` |

## Rules

- Inputs are never changed. Every tool writes a new file to `output`; an existing file is only replaced with
  `force: true`. Ask the user before you overwrite.
- Errors have a code: `refused`, `unsupported`, `no-match` mean nothing was written (the reason is in `message`);
  `password-required`/`wrong-password` need `password`.
- Not possible yet: signing, watermarks, page numbers, placing new text or images, Office conversion, images to PDF.

## Report a bug

`pdf_bug_report { "summary": "…", "steps": "…", "file": "the.pdf" }` returns issue text, `issueUrl` (the prefilled
form of the public repository) and `searchUrl`. With `file`, only technical facts of the PDF go in (pages, version,
encryption, forms) – never its name, title or text. It sends nothing: show the user the text and link. To find the
cause in the code: "Bug in berg:work" in the repository's [AGENTS.md](../../AGENTS.md#bug-in-bergwork).
