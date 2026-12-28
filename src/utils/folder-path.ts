/**
 * 目录设置校验与归一化（纯函数，便于测试）：
 * - 空目录不允许写入 Vault 根目录；
 * - 绝对路径、盘符、`.` / `..`、非法字符等一律拒绝；
 * - 合法目录统一为 `/` 分隔、无首尾斜杠的相对路径。
 */
import { t } from "../i18n";

export type FolderPathValidation =
  | { ok: true; value: string }
  | { ok: false; error: string };

const INVALID_SEGMENT_CHARS = /[\\/:*?"<>|\u0000-\u001f]/;

export function validateFolderPath(raw: unknown): FolderPathValidation {
  if (typeof raw !== "string") return { ok: false, error: t("folder.notText") };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: t("folder.emptyRoot") };
  if (/^[A-Za-z]:/.test(trimmed)) return { ok: false, error: t("folder.driveAbsolute") };
  const slashed = trimmed.replace(/\\/g, "/");
  if (slashed.startsWith("/")) return { ok: false, error: t("folder.absolute") };
  const segments: string[] = [];
  for (const rawSegment of slashed.split("/")) {
    const segment = rawSegment.trim();
    if (!segment) {
      // 连续斜杠 / 尾部斜杠统一折叠，不视为非法但也不产生空目录段。
      continue;
    }
    if (segment === "." || segment === "..") {
      return { ok: false, error: t("folder.dotSegments") };
    }
    if (INVALID_SEGMENT_CHARS.test(segment)) {
      return { ok: false, error: t("folder.illegalChars", { segment }) };
    }
    if (/[. ]$/.test(segment)) {
      return { ok: false, error: t("folder.trailingSpaceDot", { segment }) };
    }
    segments.push(segment);
  }
  if (segments.length === 0) return { ok: false, error: t("folder.empty") };
  return { ok: true, value: segments.join("/") };
}

/** 已保存设置 / 写入路径使用：非法或空值回退默认目录，绝不返回空字符串。 */
export function normalizeFolderSetting(value: unknown, fallback: string): string {
  const result = validateFolderPath(value);
  if (result.ok) return result.value;
  const fallbackResult = validateFolderPath(fallback);
  return fallbackResult.ok ? fallbackResult.value : fallback.trim();
}
