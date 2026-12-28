# berg:work Image for AI agents

For Claude Code, Codex, Claude Desktop, VS Code/Copilot and other MCP clients that *use* berg:work Image. Details:
[cli/README.md](cli/README.md).

## Connect (an agent does it itself)

When the user says „use berg:work …“ and the app is installed, run its program once with:

```sh
bergwork-image --mcp-install claude-code   # or codex, claude-desktop, vscode, all (= every installed assistant)
bergwork-image --mcp-status --json         # what is connected ({"v":1, "assistants":[…]})
bergwork-image --mcp-uninstall all         # remove exactly this entry again
```

Exit codes: 0 done, 1 error, 4 assistant not installed. It adds the entry `bergwork-image` (this program with `--mcp-stdio`),
after a backup in the app's data folder. In the files of Codex, Claude Desktop and VS Code every other byte stays as it
was, and `--mcp-uninstall` restores them exactly. Claude Code writes its own file (`claude mcp add-json` / `remove`):
only this entry comes and goes there, the formatting is Claude Code's. Restart or reload the assistant afterwards so it
sees the new server. No token and no network: the assistant starts the app as a process; the tools run the app's own
engine in a hidden window (needs a desktop session). Checked on Linux; Windows and macOS are not checked yet.

Where the program usually is (installer defaults): Windows `%LOCALAPPDATA%\bergwork Image\bergwork-image.exe`, macOS `/Applications/bergwork Image.app/Contents/MacOS/bergwork-image`, Linux the AppImage where it was saved (`bergwork-image*.AppImage`).
In the app the same is under Help › Connect AI assistant… (optional).

From a checkout of the repository (developers, no installed app):

```sh
npm ci && npm ci --prefix packages/image-editor
claude mcp add bergwork-image -- node /path/to/repo/apps/bergwork-image/cli/bin/bergwork-image-cli.mjs mcp
```

Everything stays on the computer: local paths only, no URLs, no upload.

## What you can do

| Task | Tool |
| --- | --- |
| What is this image (format, size, layers) | `image_info` |
| Other format, smaller file, no metadata | `image_convert` (`output: "x.webp"`, `quality`, `stripMetadata`) |
| Smaller or larger | `image_resize` (`longEdge`, `width`, `height` or `scale`) |
| Cut out | `image_crop` (`rect: "x,y,width,height"` or `aspect: "16:9"`) |
| Turn | `image_rotate` (`angle`) |
| Many images the same way | `image_batch` (`files`, `outDir`, `format`, `aspect`, `longEdge`, `recipe`) |
| A look saved in the editor | `image_apply_recipe` (`recipe: "look.fwrecipe"`) |
| A bug in berg:work Image | `image_bug_report` |

## Rules

- Inputs are never changed; outputs never replace a file unless `force: true`. Ask the user before you overwrite.
- Errors have a code (`unsupported`, `not-image`, `output-exists`, `bad-argument` …) and a message; nothing was written.
- Not possible yet: HEIC input, flipping, removing backgrounds, retouching, text.

## Report a bug

`image_bug_report { "summary": "…", "steps": "…", "file": "the.png" }` returns issue text, `issueUrl` and `searchUrl`;
with `file` only format, size and layer count go in. It sends nothing. From the symptom to the code: "Bug in berg:work"
in the repository's [AGENTS.md](../../AGENTS.md#bug-in-bergwork).
