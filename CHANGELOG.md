# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses semantic versioning.

## 1.3.0 - 2026-12-29

### Added

- 思考卡片六步 AI 思考引导：结合原书上下文生成引导内容，支持隐藏标题图标入口、主题与类比候选点击填入、引导便签，以及最终解释自检。
- 支持拖选复制摘抄原文与批注文本。
- 设置页底部新增 GitHub 加星入口。

### Changed

- 高亮导入页删除两段冗长说明文案。
- 思考卡片空态去重，仅保留「开始填写」入口，并移除空白卡「起点问题」兜底入口。

### Fixed

- 修复推荐类比候选长文本溢出问题。
- 修复点击思考卡片时页面偏移问题，并避免单击打开与拖选复制相互误触。
- 思考引导复用 AI JSON 解析并统一类比隐私说明。

## 1.2.1 - 2026-12-29

### Fixed

- Automated review blockers: `onunload` no longer detaches Glean leaves, so Obsidian keeps the workspace layout across reloads.
- Declared `minAppVersion` `1.7.2` and mapped version `1.2.1` to it in `versions.json`, matching the Obsidian APIs used (`removeCommand`, `Leaf.isDeferred`, `Leaf.loadIfDeferred`).
- Settings hints (AI disabled notice and Dataview card wall notice) now toggle the `hidden` attribute with scoped CSS instead of setting inline styles.

### Changed

- Release workflow publishes only `main.js`, `manifest.json`, and `styles.css`, without an extra ZIP asset.
- Note card (`x-card`) mood theming now writes CSS custom properties directly to matching cards (`data-zz-mood` and legacy `x-mood-*`) and consumes them from `styles.css`, instead of injecting a runtime `<style>` element; light/dark colors and legacy class compatibility are preserved.
- Automated review warning cleanup: popout-safe `window` timers, Obsidian `createSpan` / `createDiv` DOM helpers, `Error` promise rejections, `Vault.configDir` usage, simplified regex escapes, and removal of the `builtin-modules` dev dependency.

### Removed

- Unused imports and variables in the Apple Books reader, book service, import service, import view, and delete excerpt modal.

### Retained warnings

The following automated review findings remain intentionally unchanged in 1.2.1:

- CSS `!important` (7), `:has()` (2), and multi-column (`column-count`) rules: these affect visual/layout behavior across themes and user snippets; changing them without real Obsidian visual verification risks regressions.
- `unsafe-any` and type-aware Obsidian API lint findings (cached frontmatter `any`, `require("electron")` desktop integration, and legacy dynamic loading paths): tightening them needs wider typed wrappers or runtime probes; dynamic loading is kept for desktop/platform safety.
- Declarative settings API (`getSettingDefinitions`): migrating the four-section settings UI is a large refactor deferred to a later release.
- `getLanguage` guard (`@since 1.8.7` vs `minAppVersion` 1.7.2): the call is guarded with `typeof getLanguage === "function"` and lives under `src/i18n/**`, which the official rule documents as an accepted compatibility guard.
- Recommendations not implemented in 1.2.1: release artifact attestations/provenance and Clipboard / vault-enumeration disclosure wording. These need separate workflow and privacy review decisions rather than blocking error fixes.
- Residual recommended lint findings in unrelated code (`@typescript-eslint/no-unnecessary-type-assertion`, `obsidianmd/prefer-active-doc`, `obsidianmd/prefer-instanceof`, `no-control-regex`, `no-unsafe-finally`, `no-empty-object-type`): recorded as warning-level follow-ups and not changed during this release-blocking fix.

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
