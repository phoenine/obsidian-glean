import { App, TFile, TFolder, normalizePath } from "obsidian";

/**
 * 逐级确保 Vault 目录存在（BookService / ExcerptService 写入前调用）。
 * 适配 Obsidian Vault API：
 * - 已存在的 TFolder 直接跳过；
 * - 缺失时调用 vault.createFolder，并对并发/刷新滞后导致的「已存在」错误做安全兜底；
 * - 路径被文件占用或创建失败时抛出可读错误，由调用方（Modal）提示用户并保留输入。
 */
export async function ensureVaultFolder(app: App, folderPath: string): Promise<void> {
  const normalized = normalizePath(folderPath).replace(/^\/+|\/+$/g, "");
  if (!normalized) throw new Error("目标目录不能为空");
  const segments = normalized.split("/").filter(Boolean);
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    const existing = app.vault.getAbstractFileByPath(current);
    if (existing instanceof TFile) {
      throw new Error(`路径「${current}」已被文件占用，无法创建目录`);
    }
    if (existing) continue;
    try {
      await app.vault.createFolder(current);
    } catch (error) {
      const after = app.vault.getAbstractFileByPath(current);
      if (after instanceof TFile) {
        throw new Error(`路径「${current}」已被文件占用，无法创建目录`);
      }
      if (after instanceof TFolder || after) continue;
      if (isAlreadyExistsError(error)) continue;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`创建目录「${current}」失败：${message}`);
    }
  }
}

function isAlreadyExistsError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.toUpperCase() === "EEXIST") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /already exists|exists already|folder already exists|已存在/i.test(message);
}
