import { BOOK_STATUS_OPTIONS } from "../constants";
import type { ThinkingCard } from "../utils/thinking-card";
import { t, type TranslationKey } from "./index";

/** 书籍状态存储值（中文）→ 显示文案 key；存储值本身永不翻译。 */
export const BOOK_STATUS_LABEL_KEYS: Readonly<Record<string, TranslationKey>> = Object.freeze({
  "在读": "status.reading",
  "读完": "status.finished",
  "想读": "status.want",
  "搁置": "status.shelved"
});

/** 返回状态显示标签（未知值原样返回）。 */
export function statusLabel(status: string): string {
  const key = BOOK_STATUS_LABEL_KEYS[status];
  return key ? t(key) : status;
}

/** 状态下拉选项：value 保持存储中文原值，label 随当前语言显示。 */
export function statusOptions(): Array<{ value: string; label: string }> {
  return BOOK_STATUS_OPTIONS.map((value) => ({ value, label: statusLabel(value) }));
}

/** 思考卡片六步展示标签 / 提示文案 key（持久化 callout 标题仍是 THINKING_FIELDS.title，不动）。 */
const THINKING_FIELD_LABEL_KEYS: Readonly<Record<keyof ThinkingCard, TranslationKey>> = Object.freeze({
  topic: "center.thinking.field.topic.label",
  initial: "center.thinking.field.initial.label",
  kid: "center.thinking.field.kid.label",
  gap: "center.thinking.field.gap.label",
  analogy: "center.thinking.field.analogy.label",
  final: "center.thinking.field.final.label"
});

const THINKING_FIELD_HINT_KEYS: Readonly<Record<keyof ThinkingCard, TranslationKey>> = Object.freeze({
  topic: "center.thinking.field.topic.hint",
  initial: "center.thinking.field.initial.hint",
  kid: "center.thinking.field.kid.hint",
  gap: "center.thinking.field.gap.hint",
  analogy: "center.thinking.field.analogy.hint",
  final: "center.thinking.field.final.hint"
});

const THINKING_FIELD_ACTION_KEYS: Readonly<Record<keyof ThinkingCard, TranslationKey>> = Object.freeze({
  topic: "center.thinking.field.topic.action",
  initial: "center.thinking.field.initial.action",
  kid: "center.thinking.field.kid.action",
  gap: "center.thinking.field.gap.action",
  analogy: "center.thinking.field.analogy.action",
  final: "center.thinking.field.final.action"
});

/** 思考字段展示标签（按当前语言；不改变持久化格式）。 */
export function thinkingFieldLabel(key: keyof ThinkingCard): string {
  return t(THINKING_FIELD_LABEL_KEYS[key]);
}

/** 思考字段输入提示（按当前语言；不改变持久化格式）。 */
export function thinkingFieldHint(key: keyof ThinkingCard): string {
  return t(THINKING_FIELD_HINT_KEYS[key]);
}

/** 思考字段隐藏 AI 入口动作提示（按当前语言）。 */
export function thinkingFieldActionLabel(key: keyof ThinkingCard): string {
  return t(THINKING_FIELD_ACTION_KEYS[key]);
}
