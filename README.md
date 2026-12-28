# Fernwork and berg:work

Tools for everyday office work that keep your files on your own device.

| Product | What it is | Source |
| --- | --- | --- |
| **Fernwork** ([fernwork.net](https://fernwork.net)) | Free tools in the browser: PDF, images, converters, viewers, text, units, games | [sites/fernwork](sites/fernwork) |
| **berg:work Projects** ([bergwork.app](https://bergwork.app)) | Projects on top of Microsoft 365: files, mail, tasks, chat, calendar, time | [apps/bergwork-projects](apps/bergwork-projects) |
| **berg:work PDF** | The PDF editor as a desktop and Android app | [apps/bergwork-pdf](apps/bergwork-pdf) |
| **berg:work Image** | The layered image editor as a desktop app | [apps/bergwork-image](apps/bergwork-image) |

Fernwork and the apps run the same editors: [packages/pdf-editor](packages/pdf-editor) and
[packages/image-editor](packages/image-editor).

## Build it

You need Node.js 22.18 or newer and Python 3; for the desktop apps also Rust (1.88 for
PDF and Image, 1.98 or newer for Projects) and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm ci --prefix packages/image-editor
npm ci --prefix apps/bergwork-projects

npm run build -w fernwork                             # fernwork.net  -> sites/fernwork/dist
npm run build --prefix apps/bergwork-projects         # Projects (browser build with sample data)
node apps/bergwork-pdf/scripts/tauri.mjs build        # berg:work PDF, desktop
node apps/bergwork-image/scripts/tauri.mjs build      # berg:work Image, desktop
```

Run Fernwork locally: `npm run prepare:shared -w fernwork`, then `python3 sites/fernwork/serve.py 8080`. Tests and
conventions: [CONTRIBUTING.md](CONTRIBUTING.md). Map of the code: [AGENTS.md](AGENTS.md).

## Licence in plain words

The code is public, but it is not open source yet. It uses the [Business Source License 1.1](LICENSE):

- **Free:** personal use, teaching and non-commercial research at schools and universities, and organisations with up to 3
  people, who may also use it for paid work. Anyone may try and test it.
- **Paid:** everyday use in organisations with more than 3 people, and offering the software to others as a service. The price is on
  request: info@bergwork.app or info@fernwork.net.
- **Later open source:** four years after its release, each version becomes AGPL-3.0-or-later.

You may read, change and share the code under the same licence. The names and logos are not part of it. More:
[LICENSING.md](LICENSING.md). Third-party parts keep their own licences: [LICENSES/THIRD_PARTY.md](LICENSES/THIRD_PARTY.md).

## AI agents

The three apps can be used by Claude Code, Codex, Claude Desktop and VS Code through MCP. With an app installed:
`bergwork-pdf --mcp-install claude-code` (likewise `bergwork-image` and `bergwork-projects`). What an agent can do:
[Projects](apps/bergwork-projects/AGENTS-USAGE.md), [PDF](apps/bergwork-pdf/AGENTS-USAGE.md),
[Image](apps/bergwork-image/AGENTS-USAGE.md).

## Found a bug?

Use *Create bug report…* in the app or [open an issue](.github/ISSUE_TEMPLATE/bug.yml). Please never attach customer
documents. Security problems: [SECURITY.md](SECURITY.md).
