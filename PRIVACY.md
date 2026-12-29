# Privacy Policy

Last updated: 2026-12-28

Glean ("the plugin") is a local-first Obsidian plugin. It does not operate a server, create accounts, or collect telemetry, analytics, or usage data. This policy explains what the plugin stores, when it accesses local files or the network, and what control you have. The plugin is desktop-only (macOS, Windows, and Linux) and is not available on mobile (iOS and Android); Apple Books import remains macOS desktop only.

## Data storage

- Books, excerpts, thinking cards, and coach reviews are stored as plain Markdown files with YAML frontmatter in your Obsidian vault (default folders: `Books/` and `Excerpts/`).
- Plugin settings are stored in Obsidian's local plugin data file at `<vault>/.obsidian/plugins/zhaizhai/data.json`. This includes interface language, folder paths, moods and colors, card wall options, and AI configuration (API URL, API key, and model name).
- The import ledger (import history, book mappings, and ignored records) is stored in the plugin folder as `import-state.json`.
- The plugin does not collect or transmit telemetry, analytics, crash reports, or account information. No data is sent to the author or any other third party except as described below.

## AI coach (optional, off by default)

- AI is disabled by default (`Off`); no AI network requests are made until you choose a provider (OpenAI-compatible, Ollama, or LM Studio) and confirm the privacy notice.
- When AI is enabled, clicking actions such as "AI Review" or "Suggest analogies" sends the excerpt text (`quote`), the book title, and the content of your thinking card to the API endpoint you configured. Thinking guidance (including topic suggestions, analogies and self-checks) may also send the author, category, book description and up to five other quotes from that book. It does not send other cards or read note bodies for context. The request is sent directly from Obsidian to that endpoint.
- The API URL, API key, and model name are stored in plain text in the local plugin `data.json` and are not encrypted. Anyone with access to your vault or plugin folder can read them. Do not store sensitive keys on shared devices.
- "Test connection" sends a lightweight `GET /models` request to the configured endpoint with the configured key; it does not send excerpt or thinking card content.
- Error and status messages redact the configured API key and display only the scheme, host, and port of the configured endpoint.
- No third party other than the API endpoint you configure receives data from the plugin. If you configure a third-party provider, that provider's own privacy policy applies to the data you send to it.

## Local file access and highlight import

- **Kindle**: reads only the `My Clippings.txt` file you select or provide. Nothing is uploaded.
- **Apple Books** (desktop macOS only): reads local Apple Books SQLite databases (`AEAnnotation*.sqlite*` and `BKLibrary*.sqlite*`) in read-only mode and never writes to the original library.
  - Only EPUB highlights and notes are imported. PDF highlights, bookmarks, current reading positions, deleted annotations, and non-EPUB annotations are skipped. DRM-protected content cannot be parsed; books not downloaded from iCloud are not read and the plugin never triggers iCloud downloads.
  - Auto read copies the local database files to a temporary directory, runs read-only checks, and deletes the temporary copy when finished. Obsidian needs macOS permission to read the protected Apple Books folder.
  - Optional manual mode scans `/tmp/zhaizhai-apple-books`; the copy there is created by a shell command you run yourself and must be cleaned up by you after import.
- **TauriView**: reads `library.json` and `*.annotations.json` from the local TauriView books folder (or files you select) read-only and never modifies that folder. `*.bookmarks.json` files are not imported. PDF books without annotations are ignored; the plugin does not filter TauriView annotations by book format, so any valid highlight or note entries present in `*.annotations.json` are imported as stored.
- Imported excerpts are written as new Markdown files in your configured excerpts folder; existing notes are not overwritten.

## Remote images

- If a book note's frontmatter contains a `cover` URL, Obsidian loads that image from its remote address when the book is displayed. The image is loaded directly by Obsidian, not by any Glean server. Leave `cover` empty to avoid remote image requests.

## Data deletion and your rights

- All data is local: vault Markdown files, `<vault>/.obsidian/plugins/zhaizhai/data.json`, and `import-state.json`. You can delete any of these files at any time using Obsidian or your file manager.
- Switching AI to `Off` in settings stops all AI requests. Removing the plugin folder removes stored settings and the import ledger (book and excerpt notes in your vault remain until you delete them).

## Contact

- Questions or privacy concerns: open an issue at https://github.com/phoenine/obsidian-glean/issues or report privately through GitHub Security Advisories at https://github.com/phoenine/obsidian-glean/security/advisories/new
- Please do not include API keys or sensitive personal data in public issues.

## 中文要点

- 默认纯本地：数据保存在 Vault 的 Markdown 笔记与插件目录（`data.json`、`import-state.json`），不收集遥测、统计或账户信息。
- 本插件为桌面端插件（macOS / Windows / Linux），不支持移动端（iOS / Android）；Apple Books 仍为 macOS 桌面专属。
- AI 教练默认关闭；启用并确认后，AI 点评 / 推荐类比会把摘抄原文、思考卡内容与书名发送到用户配置的 API 地址。思考引导（含推荐主题、类比和自检）还可能发送作者、分类、书籍简介和最多五条同书摘抄原文，不发送其他思考卡，也不额外读取笔记正文。API 地址、API Key 与模型明文保存在本地 `data.json`，未加密；测试连接不发送摘抄内容。
- 本地导入只读：Kindle 读取用户选择的 `My Clippings.txt`；Apple Books 仅 macOS 桌面端，只读本地数据库且仅导入 EPUB 划线/笔记（跳过 PDF 高亮、书签、阅读位置、已删除标注）；自动读取的临时副本会删除，`/tmp/zhaizhai-apple-books` 手动副本由用户自行清理；TauriView 只读本地书库 JSON，书签不导入。
- 书籍 frontmatter 的 `cover` URL 会由 Obsidian 加载远程图片。
- 所有数据均可由用户随时删除；可随时关闭 AI。
