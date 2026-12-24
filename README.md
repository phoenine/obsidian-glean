# 拾墨 Glean

> 读书摘抄 Obsidian 插件：录入最近阅读的书籍与摘抄卡片，保存为 KnowledgeOS 格式。
>
> 技术插件 ID 沿用 `zhaizhai`，保障既有 KnowledgeOS 安装与数据零迁移兼容。

拾墨用于把「最近在读的书」和「书中的摘抄」快速录入 Obsidian，并直接落成与
KnowledgeOS Vault 完全兼容的笔记格式：

```text
Books/《书名》.md          ← 书籍笔记（frontmatter + dataviewjs 读书卡片渲染块）
读书卡片/文章摘要_时间戳.md  ← 摘抄卡片（frontmatter + 思考卡片 callout 骨架）
```

界面风格对齐定稿 v4 原型（书架 v4 大卡片 + 书籍详情 v3 精简 Hero，绿系平整卡片）：**Obsidian 中间主工作区单标签页** +
顶部横向导航栏（书架 / 全部摘抄 + 数量徽标 / 心情与标签 + 新建按钮），不新增内部左侧边栏。
主工作区容器启用 `@container` 响应式（宽屏 ≥940px / 分屏 620–939px / 窄屏
<620px），兼顾 Obsidian 浅色与深色主题，不依赖任何第三方 UI 库。

## 界面截图

以下为定稿 v4 原型的最新界面截图（当前实现已按此样式对齐）：宽屏 3 列书架、书籍详情精简 Hero、全部摘抄 Master-Detail 双栏、摘抄详情思考卡片，以及分屏深色模式。

![书架页（宽屏 3 列大卡片）](docs/images/01-书架页.png)

*书架页：顶部统计与筛选，宽屏 3 列大卡片，卡片含年份徽标与 0.5 步进半星评分。*

![书籍详情页（精简 Hero + 来源属性表）](docs/images/02-书籍详情.png)

*书籍详情：精简 Hero 只保留书名、状态与评分，来源等属性在下方属性表完整展示。*

![全部摘抄（Master-Detail 双栏）](docs/images/03-全部摘抄双栏.png)

*全部摘抄：宽屏左卡片列表 + 右站内详情，双栏精读对照。*

![摘抄详情页（思考卡片与 AI 教练双栏）](docs/images/04-摘抄详情.png)

*摘抄详情：摘抄与费曼六步思考卡片，右侧为 AI 教练点评对照列。*

![分屏深色书架](docs/images/05-书架分屏深色.png)

*分屏深色模式：窄宽度自动降为 2 列，浅深色主题同步适配。*

## 设计稿

早期 Pencil 设计稿见 [`docs/design.pen`](docs/design.pen)（历史「暖调书卷风」：
米白底 / 暖棕强调 / 衬线标题）。当前实现已对齐定稿 v4 原型（书架 v4 卡片 +
书籍详情 v3 精简 Hero），视觉要点：

- **配色**：绿系平整卡片（`#3E7F34` 强调、浅绿底与细分隔），浅色与深色主题同步适配；
  评分金、感悟红与五种心情色（冷静/警醒/成长/认知/治愈）保持一致。
- **字体**：标题与正文使用 Noto Sans SC / 系统无衬线字体。
- **评分**：0.5 步进半星评分，书架卡片与书籍详情 Hero 保持一致。
- **书架卡片**：宽屏 3 列大卡片，卡片带年份徽标、不展示来源；长书名/作者悬停 Tooltip。
- **书籍详情**：来源属性仅在书籍详情属性表展示，Hero 保持精简。
- **屏面**：书架、书籍详情、全部摘抄（宽屏 Master-Detail）、摘抄详情（思考卡片展示/编辑）、新建/编辑 Modal。
- **思考卡片**（费曼式六步）：展示态先走思考路径，最终解释落在最底，主题收成标题旁标签；
  编辑态为六个带引导提示的字段。思考只在摘抄详情里填写，不在新建表单里出现。

## 功能

- **中间主工作区单标签页（原笔记仅作数据层）**
  - 打开「拾墨」时在中间主工作区打开/显示单例标签页，不再挂载左右侧栏，也不新增内部左侧栏。
  - 顶部横向导航：品牌回书架 + `书架` / `全部摘抄` 分段 Tab 与数量徽标 + `新建书籍` / `新建摘抄`。
  - 所有浏览、导航、保存与编辑都在拾墨工作台内完成，**不再打开或跳转到原 Markdown 笔记**。
- **书架（`books`）**
  - 顶部阅读统计卡（藏书 / 在读 / 摘抄）+ 搜索框（书名/作者/分类/年份）+ 阅读状态筛选胶囊（全部/在读/读完/想读/搁置）。
  - 宽屏 3 列大卡片书架（封面 72×98、书名两行、长书名/作者悬停 Tooltip 与原生 `title`）；分屏 2 列 / 窄屏 1 列。
  - 卡片独立展示作者、分类徽标 `.zz-cat-badge`、阅读年份徽标 `.zz-year-badge`（不显示来源），底栏为 0.5 步进五星评分 + 摘抄数；无状态显示「未设状态」，未评分显示「未评分」。
- **书籍详情（`book-detail`）**
  - 面包屑与操作区（存储路径徽标、编辑书籍、新建摘抄）；宽屏左固定书讯卡 + 右摘抄多列网格（含书内搜索与卡片就地编辑），中/窄屏自动堆叠。
  - Hero 区只保留书名 + 阅读状态胶囊 + 五星可视化评分（含 `/ 5`）；下方属性表完整展示作者、分类、来源、开始阅读与简介。
- **全部摘抄（`excerpts`）**
  - 顶部搜索 + 按书筛选 + 按心情筛选 + 计数；宽屏采用「左卡片列表 + 右站内详情」Master-Detail 双栏（带「双栏精读对照」按钮）；分屏降级为 2 列网格（点击进摘抄详情）；窄屏 1 列。
- **心情与标签（`explore`，P1 聚合浏览）**
  - 顶部第 3 个一级 Tab，纯前端按既有 `mood` / `tags` / `book_key` 字段跨书派生，不新增或修改 frontmatter。
  - 聚合总览：跨书概览（摘抄数 / 涉及书数 / 已有心情数 / 标签数）+ 心情分布卡片（默认 5 种并兼容自定义心情，含 4 字语义提示、条数、跨书数、占比细条、最新摘抄；空值归入「未设心情」）+ 标签频次矩阵（无 `#`、实时搜索、按频次 / 名称排序、高频 / 中频 / 长尾权重、前 12 个折叠展开、搜索不受折叠限制，空值归入「无标签」）。
  - 聚合钻取：复用宽屏 Master-Detail / 分屏 / 窄屏三档；心情横向快切条 + 关键词 / 按书 / 标签交叉筛选 / 排序；标签单标签为主 + 最多 3 个标签 AND 叠加（弹层只列共现标签及交集条数）；支持返回聚合总览、标签 pill 直达、聚合来源面包屑与限定在聚合结果集的上一张 / 下一张。
  - 聚合内列表卡沿用就地编辑与精简删除确认弹窗，删除后同步刷新计数并在分组清空时展示空态；聚合内新建摘抄预填当前浏览的心情或标签。
- **摘抄详情（`excerpt-detail`）**
  - 面包屑 + 存储路径徽标 + 上一张/下一张切换；宽屏左主阅读列（摘抄信息卡站内编辑原文/感悟 + 费曼六步思考卡片与 AI 推荐类比）+ 右 AI 教练点评对照列；中/窄屏纵向堆叠。
- **思考卡片联动**
  - 摘抄详情里思考卡片分「展示态 / 编辑态」：展示态按阅读顺序呈现——主题小标签 +
    「初理解 → 讲给孩子 → 知识缺口 → 类比」的思考路径 + 最终解释置底；点右上角
    铅笔切换为六字段编辑态，保存后回到展示态。
  - 摘抄列表卡上的 ✏️ 展开就地编辑「摘抄内容 / 个人感悟」，不编辑思考卡片。
- **AI 教练（苏格拉底式，引导不代写）**
  - 摘抄详情的「教练点评」：AI 给出亮点 / 可再深挖 / 提问，以及 0.5–5 的星标；
    写入摘抄笔记最下方的 `quote` callout。再次打开同一张卡会读回已有点评，点魔杖可重新生成。
  - 「推荐类比」仍只出现在编辑态建议区，点击候选才填入字段。
  - 支持 OpenAI 兼容 / Ollama / LM Studio，可在设置中配置或关闭。
- **录入表单**
  - 新建/编辑书籍：书名（自动包裹《》）、作者、简介、评分（0–5）、分类、来源、状态、开始阅读日期、封面 URL、book_key（留空自动生成 32 位唯一键）。保存后在拾墨工作台内打开该书详情。
  - 新建摘抄：选书、摘抄原文、个人感悟，另有章节、页码、标签、心情；思考卡片
    留待拾墨工作台的摘抄详情里再填。保存后在拾墨工作台内打开该摘抄详情。
- **命令**（命令面板可搜「拾墨」）
  - 打开拾墨工作台
  - 新建书籍
  - 新建摘抄（在工作台内优先预选当前查看的书；在普通笔记中触发时仍可预选当前书籍笔记，保存后打开拾墨工作台而不覆盖当前标签页）
- **设置**
  - 书籍目录 / 摘抄目录（默认 `Books` / `读书卡片`，与 KnowledgeOS 一致）
  - 拾墨主页文件（兼容保留旧配置项；一期站内导航不再跳转笔记）
  - 心情选项、默认状态
  - 是否写入 dataviewjs 渲染块 / 思考卡片 callout / 书名自动包裹《》
  - AI 教练：运行环境（OpenAI 兼容 / Ollama / LM Studio / 关闭）、Base URL、API Key、模型

## 安装（开发安装）

已发布版本可从 [Releases](https://github.com/phoenine/obsidian-glean/releases) 获取。

```bash
npm install
npm run build
npm run install:dev            # 复制到 KnowledgeOS/.obsidian/plugins/zhaizhai
npm run install:dev -- --dry-run   # 先预览目标路径
```

`install:dev` 会复制 `main.js`、`manifest.json`、`styles.css` 到
`$ZHAIZHAI_VAULT/.obsidian/plugins/zhaizhai`（默认 Vault 为
`/Users/phoenine/Documents/KnowledgeOS`，可用环境变量 `ZHAIZHAI_VAULT` 覆盖）。

脚本不会自动启用插件：需要在 Obsidian 的「第三方插件」中手动开启，或在
`.obsidian/community-plugins.json` 中加入 `"zhaizhai"` 后重启 Obsidian。
若插件已启用，需要先关闭，或设置 `ZHAIZHAI_ALLOW_ENABLED_INSTALL=1` 强制覆盖。

## 数据格式（与 KnowledgeOS 兼容）

书籍笔记 `Books/《书名》.md`：

```yaml
---
start: 2026/05/22        # YYYY/MM/DD
book_key: 4335E925D48105661359D154929DF80F
cover:                   # 封面 URL，可空
name: 认知觉醒
author:
  - 周岭
description:
score: 4.8               # 0–5，可空
category:
source:
  - Kindle
status: 在读             # 在读 / 读完 / 想读 / 搁置
---
```

正文为 `## 读书卡片` + dataviewjs 渲染块（依赖 Dataview 插件），与
`Template/Book.md` 一致。

摘抄卡片 `读书卡片/文章摘要_YYYY-MM-DD-HH-mm-ss.md`：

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

正文为 `## 思考卡片` + 六个 callout，与 `Template/Flashcard.md` 一致。
教练点评写在文末：`> [!quote] 教练点评` + 星标 + 亮点 / 可再深挖 / 可以想想。
兼容性说明：旧数据中 `status: true/false` 布尔值会在界面中归一化为
「读完 / 在读」，编辑保存后转为字符串。

## 开发

```bash
npm run typecheck   # tsc 类型检查
npm run test        # 视图纯逻辑测试 + frontmatter / 思考卡片 / 教练点评 / 内存 Vault 管线测试
npm run build       # 生产构建（tsc + esbuild → main.js）
npm run dev         # esbuild watch 模式
```

测试使用 mock Obsidian API（`scripts/mocks/obsidian-mock.ts`），无需启动
Obsidian 即可验证：扫描既有 KnowledgeOS 数据 → 新建书籍 → 新建摘抄 → 思考卡片
创建/读回/写回 → 编辑书籍 → 开关设置 的完整链路。

## 发布

GitHub Actions 包含两条发布相关工作流：

- `CI`：在 main 和 Pull Request 上执行版本校验、完整测试和生产构建，并上传 `zhaizhai-ci.zip`。
- `Release`：在推送语义版本 tag 后重新验证和构建，创建或更新 GitHub Release，并上传可安装 ZIP 及 Obsidian 标准插件文件。也可以手动运行该工作流，为已存在的 Release 补传产物。

发布前应确保 `package.json`、`package-lock.json`、`manifest.json` 和 `versions.json` 使用同一版本。可以在本地运行：

```bash
npm run release:check
npm test
```

以 `1.0.0` 为例：

```bash
git tag -a 1.0.0 -m "拾墨 Glean 1.0.0"
git push origin main
git push origin 1.0.0
```

Release 将包含：

```text
zhaizhai-1.0.0.zip
main.js
manifest.json
styles.css
```

Tag 必须与 `manifest.json` 的版本完全一致，例如 `1.0.0`。Release 见
<https://github.com/phoenine/obsidian-glean/releases>。

## 路线图

- [ ] 摘抄卡片删除（原文与感悟可在列表卡就地编辑，思考卡片在摘抄详情编辑）
- [x] 按心情/标签聚合浏览
- [ ] 读书统计（阅读时长、每周摘抄数）
- [ ] 与 WeRead / Kindle 高亮导入对接

## License

MIT
