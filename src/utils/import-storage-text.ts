/**
 * 导入链路写入磁盘 / 匹配语义使用的基线中文存储字面量（与 main 1e3e2f9 完全一致）：
 * - 这些值可能写入 import-state.json（bookMappings/skippedBooks/items/runs 等）或参与既有中文匹配规则；
 * - 禁止随界面语言改变；界面展示需要本地化时，由 i18n/import-labels.ts 做「存储值 → 显示文案」映射。
 */

export const IMPORT_STORAGE_TEXT = Object.freeze({
  /** Kindle 缺书名条目的来源书名占位（kindle-import）。 */
  kindleUnknownTitle: "（未识别书名 / 元数据缺失）",
  /** Kindle 仅位置信息时写入账本 extra.locationLabel 的兜底文案。 */
  kindleLocationLedgerOnly: "位置信息仅存账本",
  /** Apple 孤儿标注无 asset 短名时的来源书名占位。 */
  appleOrphanTitleNoAsset: "（未匹配书目）",
  /** Apple 条目写入账本 extra.locationLabel 的固定文案。 */
  appleLocationLabel: "EPUB · 页码/章节留空（CFI 仅存账本）",
  /** Apple 未传文件名时 parseResult.fileName / 默认显示名（会进入 runs.fileLabel）。 */
  appleDefaultFileName: "Apple Books 副本（AEAnnotation + BKLibrary）",
  /** Apple 自动读取结果（错误态）的 fileName 基线文案。 */
  appleAutoOriginalFileName: "Apple Books 原库（自动读取）",
  /** Apple 手动选择结果缺少文件名时的 fileName 兜底。 */
  appleCopyFileName: "Apple Books 副本",
  /** TauriView 未传文件名时 parseResult.fileName（会进入 runs.fileLabel）。 */
  tauriDefaultFileName: "TauriView 本地书库",
  /** TauriView 未知书名占位。 */
  tauriUnknownBookTitle: "未知书目",
  /** 截断摘要为空时的存储占位（items/ignored.quotePreview 会写入）。 */
  emptyQuotePreview: "（无摘抄正文）",
  /** Kindle 空正文书签条目的预览占位（skippedRecords 预览展示）。 */
  skippedBookmarkQuotePreview: "（书签条目）"
});

/** 基线 Kindle 账本 extra.locationLabel 生成规则。 */
export function formatKindleStorageLocationLabel(
  page: number | undefined,
  range: { start: number; end: number } | null
): string {
  if (range) {
    const pagePrefix = page !== undefined ? `第 ${page} 页 · ` : "";
    const loc = `${range.start}${range.end !== range.start ? `-${range.end}` : ""}`;
    return `${pagePrefix}位置 #${loc}`;
  }
  if (page !== undefined) return `第 ${page} 页`;
  return IMPORT_STORAGE_TEXT.kindleLocationLedgerOnly;
}

/** 基线 Apple 孤儿标注来源书名占位。 */
export function formatAppleStorageOrphanTitle(shortAsset: string): string {
  return shortAsset ? `（未匹配书目 · ${shortAsset}）` : IMPORT_STORAGE_TEXT.appleOrphanTitleNoAsset;
}

/** 基线 Apple 元数据缺失来源书名占位。 */
export function formatAppleStorageMissingMetaTitle(assetShort: string): string {
  return assetShort ? `（元数据缺失 · ${assetShort}）` : "（元数据缺失）";
}

/** 基线 TauriView 孤儿标注来源书名占位。 */
export function formatTauriViewStorageOrphanTitle(id: string): string {
  return `未匹配书目（${id}）`;
}

/** 基线 TauriView 手动选择文件的 fileName（会进入 runs.fileLabel）。 */
export function formatTauriViewStorageManualFileName(count: number): string {
  return `TauriView 手动选择（${count} 个标注文件）`;
}
