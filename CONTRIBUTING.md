# Contributing to ZhaiZhai Glean

Thanks for helping improve ZhaiZhai Glean.

## Requirements

- Node.js 22 or newer and npm
- Obsidian 1.7.0 or newer for manual testing

## Setup and checks

```bash
npm install
npm run typecheck
npm test
npm run build
npm run release:check
```

- `npm test` runs the Node-based test suite against a mock Obsidian API; no Obsidian instance is required.
- `npm run dev` starts esbuild in watch mode.
- `npm run install:dev` builds and copies `main.js`, `manifest.json`, and `styles.css` to `$ZHAIZHAI_VAULT/.obsidian/plugins/zhaizhai/` (set `ZHAIZHAI_VAULT`; use `npm run install:dev -- --dry-run` to preview). If the plugin is already enabled in `community-plugins.json`, disable it in Obsidian first or set `ZHAIZHAI_ALLOW_ENABLED_INSTALL=1`.
- `npm run release:check` validates release metadata, version consistency, and the bundled `yaml` license in `main.js`. On CI, run it after `npm run build`.

## Commits and pull requests

- Keep changes focused and describe what changed and how you tested it.
- Run `npm run typecheck && npm test && npm run build && npm run release:check` before opening a pull request.
- Update `README.md`, `README.zh-CN.md`, and `CHANGELOG.md` when behavior or documentation changes.
- Do not commit `main.js`, `node_modules/`, build artifacts, API keys, or personal vault data.
- For UI copy, add matching `zh` and `en` entries in `src/i18n/`; keep stored data values unchanged (reading statuses, default mood names, file prefixes, command IDs, and CSS classes stay as-is even when the interface language changes).
- Preserve compatibility with existing Markdown and frontmatter formats; never automatically rename or rewrite existing user notes.
- Keep the plugin ID `zhaizhai` and the release asset names (`main.js`, `manifest.json`, `styles.css`) unchanged unless a release migration is explicitly planned.

## Reporting issues

Use the GitHub issue templates for bugs and feature requests. Report security issues privately as described in [SECURITY.md](SECURITY.md).
