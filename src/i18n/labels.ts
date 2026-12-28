import { BOOK_STATUS_OPTIONS } from "../constants";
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
