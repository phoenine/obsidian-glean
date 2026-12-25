/**
 * 摘抄编辑（列表卡就地编辑 / 详情信息卡编辑）的纯逻辑辅助：
 * 草稿构造、章节/页码校验、标签解析与保存载荷归一化。
 * 与新建摘抄弹窗共用同一套解析规则，避免另造格式。
 */
import type { Excerpt } from "../types";
import { splitList } from "./form";
import { normalizeTagLabels } from "./tags";
import { collectMoodOptions } from "./view-logic";

export interface ExcerptEditDraft {
  quote: string;
  insight: string;
  chapter: string;
  page: string;
  tags: string;
  mood: string;
}

export type ExcerptEditField = "quote" | "chapter" | "page";

export interface ExcerptEditPayload {
  quote: string;
  insight: string;
  chapter: number | undefined;
  page: number | undefined;
  tags: string[];
  mood: string;
}

export type ExcerptEditValidation =
  | { ok: true; value: ExcerptEditPayload }
  | { ok: false; field: ExcerptEditField; message: string };

export type ExcerptNumberParseResult =
  | { ok: true; value: number | undefined }
  | { ok: false; message: string };

/** 从既有摘抄构造编辑草稿：草稿包含 quote/insight/chapter/page/tags/mood。 */
export function createExcerptEditDraft(
  excerpt: Pick<Excerpt, "quote" | "insight" | "chapter" | "page" | "tags" | "mood">
): ExcerptEditDraft {
  return {
    quote: excerpt.quote ?? "",
    insight: excerpt.insight ?? "",
    chapter: excerpt.chapter !== undefined && excerpt.chapter !== null ? String(excerpt.chapter) : "",
    page: excerpt.page !== undefined && excerpt.page !== null ? String(excerpt.page) : "",
    tags: normalizeTagLabels(excerpt.tags).join(", "),
    mood: (excerpt.mood ?? "").trim()
  };
}

/** 章节 / 页码：空值表示清空，其余必须为非负整数（拒绝小数、负数、科学计数法与非法字符）。 */
export function parseExcerptNumberInput(
  raw: string | number | null | undefined,
  label: "章节" | "页码"
): ExcerptNumberParseResult {
  if (raw === null || raw === undefined) return { ok: true, value: undefined };
  if (typeof raw === "number") {
    if (Number.isSafeInteger(raw) && raw >= 0) return { ok: true, value: raw };
    return { ok: false, message: `${label}需为非负整数` };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (!/^\d+$/.test(trimmed)) return { ok: false, message: `${label}需为非负整数` };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return { ok: false, message: `${label}需为非负整数` };
  return { ok: true, value: parsed };
}

/** 标签输入：逗号（半角 / 中文逗号）分隔，与 ExcerptFormModal 的 splitList 一致；去 #、trim、去重、忽略空项。 */
export function parseExcerptTagsInput(value: string): string[] {
  return normalizeTagLabels(splitList(value));
}

/** 校验编辑草稿并生成可写回的归一化载荷。 */
export function validateExcerptEditDraft(draft: ExcerptEditDraft): ExcerptEditValidation {
  const quote = draft.quote.trim();
  if (!quote) {
    return { ok: false, field: "quote", message: "摘抄内容不能为空" };
  }
  const chapter = parseExcerptNumberInput(draft.chapter, "章节");
  if (!chapter.ok) {
    return { ok: false, field: "chapter", message: chapter.message };
  }
  const page = parseExcerptNumberInput(draft.page, "页码");
  if (!page.ok) {
    return { ok: false, field: "page", message: page.message };
  }
  return {
    ok: true,
    value: {
      quote,
      insight: draft.insight.trim(),
      chapter: chapter.value,
      page: page.value,
      tags: parseExcerptTagsInput(draft.tags),
      mood: draft.mood.trim()
    }
  };
}

/** 心情下拉选项：settings.moods + 现有摘抄中的自定义心情，并补齐当前值（去重）。 */
export function collectExcerptEditMoodOptions(
  configured: readonly string[],
  excerpts: readonly Pick<Excerpt, "mood">[],
  currentMood?: string | null
): string[] {
  const options = collectMoodOptions(configured, excerpts);
  const current = (currentMood ?? "").trim();
  if (current && !options.includes(current)) options.push(current);
  return options;
}
