/**
 * 目录设置校验与归一化（纯函数，便于测试）：
 * - 空目录不允许写入 Vault 根目录；
 * - 绝对路径、盘符、`.` / `..`、非法字符等一律拒绝；
 * - 合法目录统一为 `/` 分隔、无首尾斜杠的相对路径。
 */
export type FolderPathValidation =
  | { ok: true; value: string }
  | { ok: false; error: string };

const INVALID_SEGMENT_CHARS = /[\\/:*?"<>|\u0000-\u001f]/;

export function validateFolderPath(raw: unknown): FolderPathValidation {
  if (typeof raw !== "string") return { ok: false, error: "目录必须为文本" };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "目录不能为空（避免写入 Vault 根目录）" };
  if (/^[A-Za-z]:/.test(trimmed)) return { ok: false, error: "不能使用盘符或绝对路径" };
  const slashed = trimmed.replace(/\\/g, "/");
  if (slashed.startsWith("/")) return { ok: false, error: "不能使用绝对路径" };
  const segments: string[] = [];
  for (const rawSegment of slashed.split("/")) {
    const segment = rawSegment.trim();
    if (!segment) {
      // 连续斜杠 / 尾部斜杠统一折叠，不视为非法但也不产生空目录段。
      continue;
    }
    if (segment === "." || segment === "..") {
      return { ok: false, error: "路径不能包含 . 或 .." };
    }
    if (INVALID_SEGMENT_CHARS.test(segment)) {
      return { ok: false, error: `目录名包含非法字符：${segment}` };
    }
    if (/[. ]$/.test(segment)) {
      return { ok: false, error: `目录名不能以空格或句点结尾：${segment}` };
    }
    segments.push(segment);
  }
  if (segments.length === 0) return { ok: false, error: "目录不能为空" };
  return { ok: true, value: segments.join("/") };
}

/** 已保存设置 / 写入路径使用：非法或空值回退默认目录，绝不返回空字符串。 */
export function normalizeFolderSetting(value: unknown, fallback: string): string {
  const result = validateFolderPath(value);
  if (result.ok) return result.value;
  const fallbackResult = validateFolderPath(fallback);
  return fallbackResult.ok ? fallbackResult.value : fallback.trim();
}
