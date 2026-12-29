# Glean

English | [简体中文](README.zh-CN.md)

Glean is a local-first Obsidian plugin for capturing books and highlights as Markdown, turning highlights into Feynman-style thinking cards, and reviewing reading stats. The AI coach is optional and off by default. This is a desktop-only plugin (macOS, Windows, and Linux); mobile (iOS and Android) is not supported.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/en/01-shelf.png" alt="Bookshelf"><br><sub>Bookshelf: three-column book cards</sub></td>
    <td width="50%"><img src="docs/images/en/02-book-detail.png" alt="Book details"><br><sub>Book details: metadata and excerpt list</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/en/03-all-excerpts.png" alt="All excerpts"><br><sub>All excerpts: master-detail reading view</sub></td>
    <td><img src="docs/images/en/04-excerpt-detail.png" alt="Excerpt details"><br><sub>Excerpt details: Feynman thinking card and AI coach</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/en/05-stats.png" alt="Reading stats"><br><sub>Reading stats: weekly trend, heatmap, and distributions</sub></td>
    <td><img src="docs/images/en/06-import.png" alt="Highlight import"><br><sub>Highlight import: local file sources</sub></td>
  </tr>
</table>

## Features

- **Workspace**: one tab in the main Obsidian area with `Bookshelf`, `All excerpts`, `Moods & tags`, and `Stats`, plus `Import`, `New book`, `New excerpt`, and settings. An empty vault shows a welcome start card (storage folders, import highlights, add your first book) and switches to the normal bookshelf once books or excerpts exist.
- **Bookshelf and book details**: reading stats, search and filters, book cards with author, category, year, 0.5-step rating, and excerpt count; detail view with full metadata and per-book excerpts.
- **Excerpts and Feynman thinking cards**: inline edit and delete from excerpt lists; the detail view holds the excerpt metadata, the six-step thinking card (topic, initial understanding, explain to a kid, knowledge gap, analogy, final explanation), and the optional AI coach review (highlights, things to dig into, questions to ponder, and a star rating).
- **Moods and tags**: aggregate across books by `mood`, `tags`, and `book_key`, with mood distribution, tag search/sort, tag intersection filters, and inline edit/delete. Mood names and colors are configurable in settings; the built-in card wall reuses the same palettes in light and dark themes.
- **Reading stats**: derived from existing notes without extra entry, including totals, book status, active days, thinking-card completion, weekly trend, activity heatmap, book status/year/category distributions, mood distribution, coach reviews, and top tags.
- **Highlight import**: a five-step wizard for Kindle `My Clippings.txt`, Apple Books (EPUB only, desktop macOS), and a local TauriView JSON library. Import is append-only by default, never overwrites local edits, and keeps a local `import-state.json` ledger so deleted excerpts do not come back. Cross-source duplicate books require per-item confirmation during preview.
- **Built-in card wall**: book notes embed a `zhaizhai-book` block that renders a responsive excerpt wall without Dataview or CSS snippets. Legacy `dataviewjs` card walls remain supported; run `Glean: convert legacy card walls` from the command palette to preview and convert them to `zhaizhai-book` (nothing is written before you confirm).
- **Bilingual interface**: switch between Follow Obsidian, 简体中文, and English in settings; changes apply immediately and never modify saved books or excerpts.

## Installation

### Obsidian community plugins (after release)

Open Obsidian Settings → Community plugins → Browse, search for **Glean**, then Install and Enable.

### Manual installation (Release files)

Download `main.js`, `manifest.json`, and `styles.css` from [Releases](https://github.com/phoenine/obsidian-glean/releases), place them in `<vault>/.obsidian/plugins/zhaizhai/`, restart or reload Obsidian, and enable the plugin under Community plugins. The plugin ID remains `zhaizhai` for compatibility.

### Development installation

```bash
npm install
npm run build
ZHAIZHAI_VAULT=/path/to/your/vault npm run install:dev
```

`install:dev` builds and copies `main.js`, `manifest.json`, and `styles.css` to `$ZHAIZHAI_VAULT/.obsidian/plugins/zhaizhai/`. Preview the target with `npm run install:dev -- --dry-run`. If the plugin is already enabled in `community-plugins.json`, disable it in Obsidian first or set `ZHAIZHAI_ALLOW_ENABLED_INSTALL=1` to overwrite it.

## Data format

All content is plain Markdown with YAML frontmatter inside your vault; the vault is the source of truth and no cloud service is required.

- `Books/<title>.md` — default book folder (new book filenames can optionally be wrapped in `《》`). New book notes include a `## 读书卡片` section with the built-in `zhaizhai-book` card wall by default.
- `Excerpts/摘抄_YYYY-MM-DD-HH-mm-ss.md` — default excerpt folder and filename prefix (`摘抄_`). Same-second files get a `-1` suffix.

Minimal excerpt frontmatter (stored values such as status and default moods stay in Chinese for compatibility regardless of interface language):

```yaml
---
created: 2026/08/16
book_key: 4335E925D48105661359D154929DF80F
quote: 真正的觉醒是一种发自内心的渴望。
book: "[[《认知觉醒》]]"
insight:
chapter: 1
page: 12
tags:
  - 觉醒
mood: 成长
---
```

Thinking cards are written to `## 思考卡片` as six callouts after you fill and save them; coach reviews are appended as a `> [!quote] 教练点评` callout. Existing notes are never renamed or rewritten automatically. Legacy notes under `读书卡片/` with `文章摘要_*.md` filenames remain readable (point the excerpts folder setting to that folder if you still use it), and legacy boolean `status` values are normalized to `读完` / `在读` for display.

## Settings overview

- **General**: interface language, books folder, excerpts folder.
- **Excerpts & Books**: default reading status (`在读` / `读完` / `想读` / `搁置`); mood options with editable names and colors (stored in plugin `data.json`, not in notes).
- **AI Coach**: off by default; choose OpenAI-compatible, Ollama (local), or LM Studio (local), then set API URL, API Key, and model; includes a connection test. Fields are disabled while AI is off, and enabling a provider requires confirming a privacy notice.
- **Advanced & Compatibility**: card wall mode for new books (built-in `zhaizhai-book`, no card wall, or legacy Dataview-compatible block); wrap new book filenames in `《》`.

## Privacy and external access

See [PRIVACY.md](PRIVACY.md) for the full policy.

- **Local by default**: no telemetry, analytics, accounts, or bundled cloud service. Notes live in your vault; plugin settings and the import ledger live in `<vault>/.obsidian/plugins/zhaizhai/` (`data.json`, `import-state.json`).
- **AI coach (optional, off by default)**: after you enable a provider and confirm the notice, requesting AI Review or thinking guidance sends the excerpt text, thinking card content, and book title to the API URL you configured. Thinking guidance (including topic suggestions, “Suggest analogies” and self-checks) may also send the author, category, book description and up to five other quotes from that book. It does not send other cards or read note bodies for context. The API URL, API Key, and model are stored in plain text in the local plugin `data.json` and are not encrypted; do not keep sensitive keys on shared devices. Nothing is sent while AI is off. Test connection only calls `GET /models` and sends no excerpt content.
- **Local file access**:
  - Kindle: reads the `My Clippings.txt` file you select.
  - Apple Books (desktop macOS only): reads local SQLite databases read-only. Only EPUB highlights and notes are imported; PDF highlights, bookmarks, reading positions, deleted annotations, and non-EPUB items are skipped. Auto read copies to a temporary directory, reads, and deletes the copy; the optional manual copy in `/tmp/zhaizhai-apple-books` is created and cleaned up by you.
  - TauriView: reads `library.json` and `*.annotations.json` from a local books folder read-only; bookmarks are not imported, PDF books without annotations are ignored, and annotations present in `*.annotations.json` are imported as stored (TauriView import does not filter by book format).
- **Remote images**: a book frontmatter `cover` URL is loaded by Obsidian as a remote image when the book is displayed.
- **Your control**: turn AI off at any time and delete any note or plugin data file whenever you want.

## Limitations

- Apple Books import: PDF highlights, bookmarks, reading positions, deleted annotations, non-EPUB formats, DRM-protected content, and books not downloaded from iCloud are not imported; macOS desktop only.
- TauriView bookmarks are not imported.
- Readwise and WeRead imports are not supported yet.
- The bundled screenshots show the earlier interface; refreshed English and Chinese screenshots are planned.

## Development and testing

Requires Node.js 22+ and npm.

```bash
npm install
npm run typecheck && npm test && npm run build && npm run release:check
```

- `npm test` runs the Node-based test suite against an Obsidian API mock and needs no Obsidian instance; the `test` script chains the view, explore, stats, mood colors, settings, welcome, AI privacy, frontmatter, excerpt edit, thinking card, coach review, import, card wall, migration, and i18n suites.
- `npm run dev` runs esbuild in watch mode.
- `npm run build` runs typechecking and builds `main.js`.
- `npm run release:check` validates manifest/package metadata, version consistency across `manifest.json`, `package.json`, `package-lock.json`, and `versions.json`, and the bundled `yaml` license in `main.js`. After building, `npm run release:check -- --zip <file.zip>` also checks the ZIP's `main.js`.

## Contributing, security, and license

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Privacy policy](PRIVACY.md)
- [Changelog](CHANGELOG.md)
- License: [MIT](LICENSE)
