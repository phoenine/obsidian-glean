# 拾墨 Glean

[English](README.md) | 简体中文

拾墨 Glean 是一个本地优先的 Obsidian 读书插件：把书与摘抄保存为 Markdown，用费曼式思考卡整理想法，并统计阅读与思考进展。AI 教练为可选项，默认关闭。本插件为桌面端插件（macOS / Windows / Linux），不支持移动端（iOS / Android）。

## 界面截图

<table>
  <tr>
    <td width="50%"><img src="docs/images/01-书架页.png" alt="书架页"><br><sub>书架：宽屏三列书籍卡片</sub></td>
    <td width="50%"><img src="docs/images/02-书籍详情.png" alt="书籍详情"><br><sub>书籍详情：属性与摘抄列表</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/03-全部摘抄双栏.png" alt="全部摘抄"><br><sub>全部摘抄：Master-Detail 双栏阅读</sub></td>
    <td><img src="docs/images/04-摘抄详情.png" alt="摘抄详情"><br><sub>摘抄详情：费曼思考卡片与 AI 教练</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/05-统计页.png" alt="读书统计"><br><sub>读书统计：每周趋势、热力图与分布</sub></td>
    <td><img src="docs/images/06-高亮导入.png" alt="高亮导入"><br><sub>高亮导入：本地文件来源</sub></td>
  </tr>
</table>

## 功能概览

- **工作台**：Obsidian 主区域单标签页，顶部导航 `书架` / `全部摘抄` / `心情与标签` / `统计`，以及 `导入`、`新建书籍`、`新建摘抄` 与设置。空库首屏显示欢迎起步卡（存储目录、导入高亮、新建第一本书），已有书籍或摘抄后自动切回正常书架。
- **书架与书籍详情**：阅读统计、搜索筛选、含作者/分类/年份/0.5 步进星级/摘抄数的书籍卡片；详情页展示完整属性与书内摘抄。
- **摘抄与费曼思考卡**：摘抄列表支持就地编辑与删除；详情页展示摘抄信息、费曼六步思考卡（主题、初理解、讲给孩子、知识缺口、类比、最终解释）以及可选的 AI 教练点评（亮点、可再深挖、可以想想、星级）。
- **心情与标签**：按 `mood` / `tags` / `book_key` 跨书聚合，支持心情分布、标签搜索排序、标签交集筛选与就地编辑/删除。心情名称与配色可在设置中配置，内置卡片墙在浅色与深色主题下复用同一套配色。
- **读书统计**：基于现有笔记自动派生，包含总摘抄数、藏书状态、活跃天数、思考卡完成率、每周趋势、活跃热力图、状态/年份/分类分布、心情分布、教练点评与高频标签。
- **高亮导入**：五步向导支持 Kindle `My Clippings.txt`、Apple Books（仅 EPUB，macOS 桌面端）与 TauriView 本地 JSON 书库。默认只增不改、不覆盖本地编辑，并在插件目录用 `import-state.json` 账本避免已删除摘抄复活；跨源同书合并需在预览中逐条确认。
- **内置卡片墙**：书籍笔记可嵌入 `zhaizhai-book` 代码块，不依赖 Dataview 或外部 CSS 片段即可渲染自适应摘抄卡片墙。旧 `dataviewjs` 卡片墙继续兼容；可在命令面板执行「拾墨：转换旧版卡片墙」预览并确认转换为 `zhaizhai-book`，确认前不写入任何文件。
- **中英双语界面**：设置中可选择跟随 Obsidian、简体中文或 English，切换立即生效，不改动已保存的书籍与摘抄。

## 安装

### Obsidian 社区插件（发布后）

打开 Obsidian 设置 → 第三方插件 → 浏览，搜索 **Glean**，安装并启用。

### 手动安装（Release 文件）

从 [Releases](https://github.com/phoenine/obsidian-glean/releases) 下载 `main.js`、`manifest.json`、`styles.css`，放入 `<vault>/.obsidian/plugins/zhaizhai/`，重启或重载 Obsidian，并在第三方插件中启用。插件 ID 仍为 `zhaizhai` 以保持兼容。

### 开发安装

```bash
npm install
npm run build
ZHAIZHAI_VAULT=/path/to/your/vault npm run install:dev
```

`install:dev` 会构建并把 `main.js`、`manifest.json`、`styles.css` 复制到 `$ZHAIZHAI_VAULT/.obsidian/plugins/zhaizhai/`；可用 `npm run install:dev -- --dry-run` 预览目标路径。若插件已在 `community-plugins.json` 中启用，需先在 Obsidian 关闭，或设置 `ZHAIZHAI_ALLOW_ENABLED_INSTALL=1` 强制覆盖。

## 数据格式

所有内容都是 Vault 内带 YAML frontmatter 的纯 Markdown；数据由用户掌控，不绑定云端。

- `Books/<书名>.md`：默认书籍目录（新建时可选是否用《》包裹文件名）。新建书籍正文默认写入 `## 读书卡片` 与内置 `zhaizhai-book` 卡片块。
- `Excerpts/摘抄_YYYY-MM-DD-HH-mm-ss.md`：默认摘抄目录与文件名前缀（`摘抄_`），同秒冲突追加 `-1` 后缀。

摘抄 frontmatter 示例（状态、默认心情等存储值保持中文以兼容旧数据，不随界面语言变化）：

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

填写并保存思考卡后，六步内容写入正文 `## 思考卡片` 的六个 callout；教练点评写在文末 `> [!quote] 教练点评`。已有笔记不会被自动改名或改写。旧 `读书卡片/` 目录与 `文章摘要_*.md` 仍可兼容读取（把摘抄目录设置指向 `读书卡片` 即可）；旧数据中的布尔 `status` 在显示时归一化为「读完 / 在读」。

## 设置摘要

- **目录**：界面语言、书籍目录、摘抄目录。
- **摘抄与书籍**：默认阅读状态（在读 / 读完 / 想读 / 搁置）；心情选项，可增删改名称与配色（保存在插件 `data.json`，不写入摘抄笔记）。
- **AI 教练**：默认关闭；可选 OpenAI 兼容、Ollama（本地）或 LM Studio（本地），配置 API 地址、API Key 与模型，并提供测试连接。关闭状态下相关字段禁用，启用前需确认隐私提示。
- **高级与兼容**：新建书籍附带卡片墙（内置 `zhaizhai-book` / 不加 / 旧版 Dataview 兼容块）；新书名自动加书名号《》。

## 隐私与外部访问披露

完整说明见 [PRIVACY.md](PRIVACY.md)。

- **默认纯本地**：无遥测、统计、账户或内置云服务。笔记保存在 Vault；插件设置与导入账本保存在 `<vault>/.obsidian/plugins/zhaizhai/`（`data.json`、`import-state.json`）。
- **AI 教练（可选项，默认关闭）**：启用服务商并确认提示后，点击 AI 点评或使用思考引导会把摘抄原文、思考卡内容与书名发送到用户配置的 API 地址。思考引导（含推荐主题、推荐类比和自检）还可能发送作者、分类、书籍简介和最多五条同书摘抄原文，不发送其他思考卡，也不额外读取笔记正文。API 地址、API Key 与模型明文保存在本地插件 `data.json`，未加密，请勿在共享设备保存敏感 Key；AI 关闭时不会发送任何内容。测试连接仅请求 `GET /models`，不发送摘抄内容。
- **本地文件访问**：
  - Kindle：读取用户选择的 `My Clippings.txt`。
  - Apple Books（仅 macOS 桌面端）：只读本地 SQLite 数据库；仅导入 EPUB 划线/笔记，跳过 PDF 高亮、书签、当前阅读位置、已删除标注与非 EPUB 内容。自动读取会先复制到临时目录，读取后删除副本；可选的 `/tmp/zhaizhai-apple-books` 手动副本由用户自行创建与清理。
  - TauriView：只读本地书库目录中的 `library.json` 与 `*.annotations.json`；书签不导入，无标注的 PDF 书籍会被忽略，`*.annotations.json` 中已有的标注会按文件内容导入（TauriView 导入不按书籍格式过滤）。
- **远程图片**：书籍 frontmatter 的 `cover` URL 会在展示书籍时由 Obsidian 作为远程图片加载。
- **用户控制**：可随时关闭 AI，并删除任意笔记或插件数据文件。

## 不支持范围与当前限制

- Apple Books 导入不支持 PDF 高亮、书签、当前阅读位置、已删除标注、非 EPUB 格式、DRM 保护内容及未下载到本地的 iCloud 书籍；仅限 macOS 桌面端。
- TauriView 书签不导入。
- Readwise、WeRead 导入暂不支持。
- 当前仓库截图展示的是较早界面，中英文新截图待实机更新。

## 开发与测试

需要 Node.js 22+ 与 npm。

```bash
npm install
npm run typecheck && npm test && npm run build && npm run release:check
```

- `npm test` 使用 Obsidian API mock 在 Node 中运行测试，无需启动 Obsidian；`test` 脚本串联视图、聚合、统计、心情配色、设置页、欢迎卡、AI 隐私、frontmatter、摘抄编辑、思考卡、教练点评、导入、卡片墙、旧卡片墙转换与 i18n 等测试。
- `npm run dev` 为 esbuild watch 模式。
- `npm run build` 执行类型检查并构建 `main.js`。
- `npm run release:check` 校验 manifest 与 package 元数据、`manifest.json` / `package.json` / `package-lock.json` / `versions.json` 版本一致性，以及 `main.js` 中内嵌的 `yaml` 许可证；构建后可用 `npm run release:check -- --zip <file.zip>` 同时检查 ZIP 内的 `main.js`。

## 贡献、安全与许可

- [贡献指南](CONTRIBUTING.md)
- [安全策略](SECURITY.md)
- [隐私政策](PRIVACY.md)
- [更新日志](CHANGELOG.md)
- 许可证：[MIT](LICENSE)
