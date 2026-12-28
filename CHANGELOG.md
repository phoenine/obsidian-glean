# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses semantic versioning.

## 1.2.0 - 2026-12-28

### Added

- Welcome start card for empty vaults (storage folders, import highlights, add your first book) and single unified defaults (`Books/` for books, `Excerpts/` for excerpts).
- Built-in `zhaizhai-book` excerpt card wall with responsive waterfall layout, mood palettes, and click/keyboard navigation.
- Legacy `dataviewjs` card wall compatibility and the `Glean: convert legacy card walls` command, which previews affected books and requires confirmation before replacing legacy blocks with `zhaizhai-book`.
- TauriView local library import (desktop, read-only): reads `library.json` and `*.annotations.json` from the auto-detected books folder or a user-selected folder/files; bookmarks are not imported.
- Cross-source same-book merge confirmation: overlapping excerpts from different sources require an explicit per-item decision (merge, skip, or create a separate card) with a preview; the existing quote is kept by default, extending or replacing it requires explicit confirmation, and no local edits are overwritten silently.
- Import ledger stored in the plugin folder (`import-state.json`) with records of imported items, book mappings, and ignored/skipped entries; deleted imported excerpts are skipped on re-import and never come back, with ledger and restore controls in the import workspace.
- Bilingual interface: Follow Obsidian / 简体中文 / English, applying immediately without changing saved notes or frontmatter values.
- AI coach privacy and safety: off by default, confirmation dialog before enabling a provider, API URL validation, safe endpoint display and secret redaction in errors, redaction of keys in status messages, and a "Test connection" check that sends no excerpt content.

### Changed

- Redesigned the settings page into four plain-language sections.
- Mood names and colors are editable; the default palette provides WCAG AA contrast in light and dark themes, and custom moods are stored in plugin `data.json` rather than notes.
- AI configuration fields are disabled while AI is off.
- New books can include the built-in card wall, no card wall, or the legacy Dataview-compatible block; new book filenames can optionally be wrapped in `《》`.

## 1.1.0

### Added

- Mood and tag explore view, reading statistics derived from existing notes, excerpt inline editing and deletion, and local highlight import for Kindle and Apple Books (EPUB only).
- Configurable mood colors and dynamic mood theming for legacy Dataview card walls.

### Changed

- Settings page cleanup and updated interface screenshots.

## 1.0.0

### Added

- Initial release: book library and excerpt cards stored as local Markdown, Feynman six-step thinking cards, AI coach reviews, reading statistics, and Obsidian workspace integration.
