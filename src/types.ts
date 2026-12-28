import type { TFile } from "obsidian";

/** 历史 view type 名称（旧版本挂在侧栏）；保持值不变以便升级时识别并迁移旧 leaf。 */
export const ZHAIZHAI_VIEW_TYPE = "zhaizhai-sidebar";

export type ZhaiZhaiViewMode = "books" | "book-detail" | "excerpts" | "explore" | "stats" | "import" | "excerpt-detail";

/** 新建书籍正文写入的摘抄卡片墙三态。 */
export type BookCardsMode = "embed" | "none" | "dataviewjs";

/** 界面语言：auto=跟随 Obsidian 语言，zh=简体中文，en=English（仅影响界面显示，不改变存储数据）。 */
export type AppLanguage = "auto" | "zh" | "en";

/** 书籍笔记（Books/《书名》.md），字段与 KnowledgeOS 现有格式对齐。 */
export interface Book {
  file: TFile;
  path: string;
  bookKey: string;
  /** 旧笔记缺少或为空的 book_key（读路径用于避免空 key 碰撞；补建后自动消失）。 */
  bookKeyMissing?: boolean;
  name: string;
  author: string[];
  description?: string;
  score?: number;
  category?: string;
  source: string[];
  status?: string;
  /** frontmatter 原始 status（用于统计页轻标注旧版布尔状态归一化；不写回、不改 schema）。 */
  rawStatus?: unknown;
  start?: string;
  cover?: string;
  excerptCount: number;
}

/** 新建/编辑书籍的表单输入。 */
export interface BookInput {
  name: string;
  author: string[];
  description: string;
  score: string;
  category: string;
  source: string[];
  status: string;
  start: string;
  cover: string;
  bookKey: string;
}

/** 摘抄卡片（默认 Excerpts/摘抄_*.md，兼容旧目录与文章摘要_*.md），字段与现有格式对齐。 */
export interface Excerpt {
  file: TFile;
  path: string;
  created?: string;
  bookKey?: string;
  quote?: string;
  book?: string;
  insight?: string;
  chapter?: number;
  page?: number;
  tags?: string[];
  mood?: string;
  /** 编辑会话用的原始可编辑字段快照（解析前值，用于保留旧值与并发冲突检测）。 */
  rawEditSnapshot?: ExcerptEditSnapshot;
}

/** 新建摘抄的表单输入。 */
export interface ExcerptInput {
  book: Book;
  quote: string;
  chapter: string;
  page: string;
  insight: string;
  tags: string[];
  mood: string;
}

/**
 * 编辑摘抄时可写回的字段。只修改更新对象中出现的字段，其余字段保持不变；
 * chapter/page 为空字符串、null 或 undefined 时清空，tags 为空数组时清空，mood 为空字符串时清空。
 */
export interface ExcerptFieldUpdates {
  quote?: string;
  insight?: string;
  chapter?: number | string | null;
  page?: number | string | null;
  tags?: readonly unknown[] | string | null;
  mood?: string | null;
}

/** 摘抄可编辑字段的原始 frontmatter 值快照（用于草稿基线、旧值保留与冲突检测）。 */
export interface ExcerptEditSnapshot {
  quote: string;
  insight: string;
  chapter: string;
  page: string;
  tags: string[];
  mood: string;
}

export interface ZhaiZhaiSettings {
  /** 界面语言（默认 auto 跟随 Obsidian；仅本地化显示，不翻译存储值）。 */
  language: AppLanguage;
  /** 书籍笔记所在目录（默认 Books）。 */
  booksFolder: string;
  /** 摘抄卡片所在目录（默认 Excerpts）。 */
  excerptsFolder: string;
  /** 心情选项名称（保持定稿顺序存储；设置页可增删改名）。 */
  moods: string[];
  /** 心情名称 → 颜色（#rrggbb，保存在插件 data.json，不写入摘抄笔记 / frontmatter）。 */
  moodColors: Record<string, string>;
  /** 新建书籍的默认状态。 */
  defaultStatus: string;
  /** 新建书籍正文写入哪种摘抄卡片墙（embed 内置块 / none 不写入 / dataviewjs 旧版兼容）。 */
  bookCardsMode: BookCardsMode;
  /** 历史布尔设置：兼容旧 data.json 与旧调用方；归一化时由 bookCardsMode 派生（true 表示非 none）。 */
  includeDataviewSection: boolean;
  /** 书名是否自动包裹《》。 */
  wrapNameInBookBrackets: boolean;
  /** 历史设置：拾墨主页文件路径（兼容保留，设置页不再展示；仅供读取旧 data.json 归一化）。 */
  homeFile: string;
  /** AI 教练模型配置。 */
  aiModel: AiModelConfig;
}

export type AiRuntime = "openai-compatible" | "ollama" | "lm-studio" | "disabled";

export interface AiModelConfig {
  runtime: AiRuntime;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
}
