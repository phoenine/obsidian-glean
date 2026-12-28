# 拾墨 Glean

> Obsidian 读书摘抄插件：在中间主工作区完成最近阅读书籍与摘抄卡片的录入、整理、统计与本地高亮导入，保存为 KnowledgeOS 兼容格式。
>
> 技术插件 ID 沿用 `zhaizhai`，保障既有 KnowledgeOS 安装与数据零迁移兼容。

拾墨把「最近在读的书」和「书中摘抄」落成与 KnowledgeOS Vault 兼容的笔记：

```text
Books/书名.md                  ← 书籍笔记（frontmatter + 内置 zhaizhai-book 卡片墙，可选旧版 Dataview 兼容块）
Excerpts/摘抄_时间戳.md         ← 摘抄卡片（frontmatter；思考卡片填写并保存后按需写入）
```

界面为绿系平整卡片，支持 Obsidian 浅色/深色主题与宽屏 / 分屏 / 窄屏响应式，不依赖第三方 UI 库。

## 界面截图

<table>
  <tr>
    <td width="50%"><img src="docs/images/01-书架页.png" alt="书架页"><br><sub>书架 · 宽屏三列卡片</sub></td>
    <td width="50%"><img src="docs/images/02-书籍详情.png" alt="书籍详情"><br><sub>书籍详情 · 属性与摘抄列表</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/03-全部摘抄双栏.png" alt="全部摘抄"><br><sub>全部摘抄 · Master-Detail 双栏精读</sub></td>
    <td><img src="docs/images/04-摘抄详情.png" alt="摘抄详情"><br><sub>摘抄详情 · 费曼思考卡片与 AI 教练</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/05-统计页.png" alt="读书统计"><br><sub>读书统计 · 每周趋势 / 热力图 / 分布</sub></td>
    <td><img src="docs/images/06-高亮导入.png" alt="高亮导入"><br><sub>高亮导入 · Kindle / Apple Books 本地文件</sub></td>
  </tr>
</table>

## 功能概览

- **站内工作台**：中间主工作区单标签页，顶部导航 `书架` / `全部摘抄` / `心情与标签` / `统计` + `导入`、`新建书籍`、`新建摘抄` 与设置图标；空库首屏显示欢迎起步卡（存储位置、导入高亮、新建第一本书），已有书籍或摘抄时自动切回正常书架；所有浏览、编辑都在工作台内完成，不跳转原笔记。
- **书架与书籍详情**：阅读统计、搜索筛选；宽屏三列书籍卡片（作者、分类、年份、0.5 步进星级、摘抄数）；书籍详情展示完整属性与书内摘抄（支持搜索与就地编辑）。
- **摘抄与详情**：列表卡支持就地编辑与删除；详情页展示摘抄信息卡与费曼式六步思考卡片（主题、初理解、讲给孩子、知识缺口、类比、最终解释）+ AI 教练点评（亮点 / 可再深挖 / 可以想想 / 星级）。编辑摘抄时可修改原文、感悟、章节、页码、心情、标签。
- **心情与标签**：按既有 `mood` / `tags` / `book_key` 跨书聚合浏览，支持心情分布、标签搜索排序、标签交集筛选与就地编辑/删除；五种默认心情采用静蓝 / 珊瑚红 / 暖琥珀 / 鸢尾紫 / 湖水青（浅色与深色主题均达 WCAG AA），设置页可增删改心情名称与配色（保存在插件 `data.json`，不写入摘抄笔记），自定义心情与旧数据遗留心情同样自动适配浅色 / 深色主题。书籍笔记内嵌的 `zhaizhai-book` 卡片墙直接复用同一套配色，无需 Dataview 或外部 CSS 片段即可按当前面板宽度自适应 4/3/2/1 列瀑布流；原文保持主墨色，感悟/批注以同色系批注块区分；点击卡片（或键盘 `Enter` / `Space`）在 Obsidian 打开该摘抄对应的原文笔记，悬停右上角图标「在拾墨工作台查看」进入工作台摘抄详情，工具栏「在拾墨打开本书」进入工作台本书页；旧 `dataviewjs` 卡片墙继续由运行时注入样式动态跟随浅 / 深色心情配色，旧笔记无需改写模板。
- **读书统计**：零额外录入，纯前端派生；包含总摘抄数、藏书状态、活跃天数、思考卡完成率、每周摘抄趋势、活跃热力图、书目状态/年份/分类分布、心情分布、教练点评与高频标签摘要。
- **本地高亮导入**：支持 **Kindle `My Clippings.txt`**、**Apple Books（仅 EPUB）** 与 **TauriView 本机 JSON 书库**；站内 5 步向导（选择来源 → 读取与校验 → 书目匹配 → 数据预览 → 导入结果）。Apple Books 仅只读复制/解析本地数据库，不写原库。导入遵循零 Schema、默认只增不改、不覆盖本地编辑、已删除不复活（`import-state.json` 账本保存在插件目录）；跨源同书合并需在预览中逐条确认，默认保留现有原文并只追加批注，扩展/替换原文必须显式确认；可选用来源标记安全追加到既有书籍 `source` 列表（不覆盖旧来源，可在书目匹配取消）；WeRead / Readwise / Apple PDF 等暂缓支持。
- **设置页**：目录（界面语言：跟随 Obsidian / 简体中文 / English，切换后立即生效且不改动已保存内容；书籍目录 / 摘抄目录）、摘抄与书籍（默认状态 / 心情选项）、AI 教练（AI 服务商 / API 地址 / API Key / 模型）、高级与兼容（新建书籍附带摘抄卡片墙 / 书名自动加书名号《》，默认折叠）。
- **其他**：新建/编辑书籍、AI 教练（OpenAI 兼容 / Ollama / LM Studio）。

## 安装（开发安装）

已发布版本可从 [Releases](https://github.com/phoenine/obsidian-glean/releases) 获取。本地开发安装：

```bash
npm install
npm run build
npm run install:dev            # 复制到 KnowledgeOS/.obsidian/plugins/zhaizhai
npm run install:dev -- --dry-run   # 先预览目标路径
```

`install:dev` 会复制 `main.js`、`manifest.json`、`styles.css` 到
`$ZHAIZHAI_VAULT/.obsidian/plugins/zhaizhai`（默认 `/Users/phoenine/Documents/KnowledgeOS`，可用环境变量覆盖）。插件需在 Obsidian「第三方插件」中开启；若已启用，需先关闭，或设置 `ZHAIZHAI_ALLOW_ENABLED_INSTALL=1` 强制覆盖。

## 数据格式（与 KnowledgeOS 兼容）

书籍笔记 `Books/书名.md`（默认文件名不带书名号，可在设置「高级与兼容」开启《》包裹；已有 `《书名》.md` 继续兼容读取）：

```yaml
---
start: 2026/05/22
book_key: 4335E925D48105661359D154929DF80F
cover:
name: 认知觉醒
author:
  - 周岭
description:
score: 4.8
category:
source:
  - Kindle
status: 在读
---
```

新建书籍正文默认写入 `## 读书卡片` + 极简 `zhaizhai-book` 卡片块（仅 3 行，由拾墨自身渲染，不依赖 Dataview）；在「高级与兼容 → 新建书籍附带摘抄卡片墙」可切换为不写入或旧版 Dataview 兼容块。该设置仅影响新建书籍，已有笔记（含旧 `dataviewjs` 卡片墙）不会被自动改写。

旧书笔记如仍使用 `dataviewjs` 摘抄卡片墙，可在命令面板执行「拾墨：转换旧版卡片墙」：先预览将转换的书籍列表并确认，再把旧卡片墙代码块替换为 `zhaizhai-book` 块，frontmatter、标题与其他正文保持不变（未确认前不写入任何文件）。

摘抄卡片 `Excerpts/摘抄_YYYY-MM-DD-HH-mm-ss.md`（同秒自动追加 `-1` 后缀；旧 `读书卡片/文章摘要_*.md` 仍可正常读取，已有笔记不会改名或改写）：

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

正文在填写思考卡片并保存后写入 `## 思考卡片` + 六个 callout（新建摘抄默认不预写空骨架），教练点评写在文末 `> [!quote] 教练点评`。旧数据中 `status: true/false` 布尔值会归一化为「读完 / 在读」。

## 开发

```bash
npm run typecheck   # tsc 类型检查
npm run test        # 视图 / 聚合 / 统计 / 摘抄编辑 / 思考卡 / 教练点评 / 设置页 / frontmatter / 导入等逻辑与管线测试
npm run build       # 生产构建（tsc + esbuild → main.js）
npm run dev         # esbuild watch 模式
```

测试使用 mock Obsidian API（`scripts/mocks/obsidian-mock.ts`），无需启动 Obsidian 即可运行。

## 发布

GitHub Actions 包含：

- `CI`：在 main 与 PR 上执行版本校验、测试、构建并上传产物 ZIP。
- `Release`：推送版本 tag 后构建并创建 GitHub Release（附 `main.js`、`manifest.json`、`styles.css` 与安装 ZIP）。

`package.json`、`package-lock.json`、`manifest.json`、`versions.json` 版本需保持一致。本地检查：

```bash
npm run build
npm run release:check
npm test
```

`release:check` 会校验版本元数据与 `main.js` 中的 yaml 许可声明；打包 ZIP 后可用 `npm run release:check -- --zip zhaizhai-1.0.0.zip` 同时校验 ZIP 内文件。

## 路线图

- [x] 摘抄卡片删除与就地编辑（原文、感悟、章节、页码、心情、标签；思考卡片在详情编辑）
- [x] 按心情 / 标签聚合浏览
- [x] 读书统计（零录入自动统计，不记录手工阅读时长）
- [x] Kindle / Apple Books 本地高亮导入（WeRead 暂缓）

## License

MIT
