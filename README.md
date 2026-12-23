# 摘摘 ZhaiZhai

> 读书摘抄 Obsidian 插件：录入最近阅读的书籍与摘抄卡片，保存为 KnowledgeOS 格式。

摘摘用于把「最近在读的书」和「书中的摘抄」快速录入 Obsidian，并直接落成与
KnowledgeOS Vault 完全兼容的笔记格式：

```text
Books/《书名》.md          ← 书籍笔记（frontmatter + dataviewjs 读书卡片渲染块）
读书卡片/文章摘要_时间戳.md  ← 摘抄卡片（frontmatter + 思考卡片 callout 骨架）
```

界面风格对齐 mind-flow（KnowFlow）：侧边栏 + 弹窗表单，全部使用 Obsidian CSS
变量内联样式，明暗主题自适应，不依赖任何第三方 UI 库。

## 设计稿

界面视觉规范（Pencil 设计稿）见 [`docs/design.pen`](docs/design.pen)，可用 Pencil
打开编辑。设计语言为「暖调书卷风」：

- **配色**：米白底 `#F7F3EB` / 白卡片 `#FFFFFF` / 暖棕强调 `#B5844F` / 深棕文字
  `#2A241E` / 弱化文字 `#8C8071`，另配评分金、感悟红与五种心情色（冷静/警醒/
  成长/认知/治愈）。
- **字体**：标题与书名用衬线 `Noto Serif SC`，正文与 UI 用 `Inter`。
- **屏面**：书单主页、书籍详情、全部摘抄、摘抄详情（思考卡片展示/编辑）、新建摘抄 Modal。
- **思考卡片**（费曼式六步）：展示态先走思考路径，最终解释落在最底，主题收成标题旁标签；
  编辑态为六个带引导提示的字段。思考只在摘抄详情里填写，不在新建表单里出现。

## 功能

- **侧边栏浏览**
  - 书单：藏书 / 在读 / 摘抄统计，书名、作者、评分、状态、摘抄数，支持搜索。
  - 书籍详情：封面、作者、分类、来源、简介，一键「新建摘抄 / 编辑书籍 / 打开笔记」。
  - 全部摘抄：跨书浏览所有摘抄，按时间倒序，可按书籍过滤、按内容搜索。
- **跟随当前笔记（双向联动）**
  - 打开藏书阁 / 普通笔记 → 侧边栏显示摘摘主页（书单）。
  - 打开书籍笔记（`Books/《书名》.md`）→ 自动显示该书的所有书摘。
  - 打开摘抄卡片（`读书卡片/文章摘要_*.md`）→ 自动显示该卡片的摘抄信息 +
    思考卡片，可直接就地编辑保存。
  - 反向联动：点击侧边栏的书卡 / 摘抄卡 / 来源书链接，Obsidian 主编辑区会
    同步跳转到对应笔记（`getMostRecentLeaf`，不会占用侧边栏 leaf）。
  - 手动浏览（返回书单 / 全部摘抄）会锚定当前视图，直到切换文件才重新跟随。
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
  - 新建/编辑书籍：书名（自动包裹《》）、作者、简介、评分（0–5）、分类、来源、状态、开始阅读日期、封面 URL、book_key（留空自动生成 32 位唯一键）。
  - 新建摘抄：选书、摘抄原文、个人感悟，另有章节、页码、标签、心情；思考卡片
    留待打开摘抄笔记后，在侧边栏详情里再填。
- **命令**（命令面板可搜「摘摘」）
  - 打开摘摘侧边栏
  - 新建书籍
  - 新建摘抄（若当前正打开某本书，会自动预选）
- **设置**
  - 书籍目录 / 摘抄目录（默认 `Books` / `读书卡片`，与 KnowledgeOS 一致）
  - 摘摘主页文件（返回书单时页面跳转目标，默认 `Database/藏书阁.base`）
  - 心情选项、默认状态
  - 是否写入 dataviewjs 渲染块 / 思考卡片 callout / 书名自动包裹《》
  - AI 教练：运行环境（OpenAI 兼容 / Ollama / LM Studio / 关闭）、Base URL、API Key、模型

## 安装（开发安装）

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
npm run test        # frontmatter 序列化测试 + 内存 Vault 端到端管线测试
npm run build       # 生产构建（tsc + esbuild → main.js）
npm run dev         # esbuild watch 模式
```

测试使用 mock Obsidian API（`scripts/mocks/obsidian-mock.ts`），无需启动
Obsidian 即可验证：扫描既有 KnowledgeOS 数据 → 新建书籍 → 新建摘抄 → 思考卡片
创建/读回/写回 → 编辑书籍 → 开关设置 的完整链路。

## 路线图

- [ ] 摘抄卡片删除（原文与感悟可在列表卡就地编辑，思考卡片在摘抄详情编辑）
- [ ] 按心情/标签聚合浏览
- [ ] 读书统计（阅读时长、每周摘抄数）
- [ ] 与 WeRead / Kindle 高亮导入对接

## License

MIT
