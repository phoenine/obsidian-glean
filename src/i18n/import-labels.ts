import { t } from "./index";
import { IMPORT_STORAGE_TEXT } from "../utils/import-storage-text";

/**
 * 将导入链路的基线中文存储字面量（占位书名 / 默认文件名 / 空摘要 / 账本 locationLabel 等）
 * 映射为当前语言的界面显示文案；非已知固定文案（用户书名、正文等）原样返回。
 * 只影响界面显示，绝不回写存储值。
 */
export function localizeImportStoredText(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (!text) return "";
  if (text === IMPORT_STORAGE_TEXT.emptyQuotePreview) return t("common.emptyQuote");
  if (text === IMPORT_STORAGE_TEXT.kindleUnknownTitle) return t("import.kindle.unknownTitle");
  if (text === IMPORT_STORAGE_TEXT.appleOrphanTitleNoAsset) return t("import.apple.orphanTitleNoAsset");
  if (text === IMPORT_STORAGE_TEXT.appleLocationLabel) return t("import.apple.locationLabel");
  if (text === IMPORT_STORAGE_TEXT.appleDefaultFileName) return t("import.apple.fileName.default");
  if (text === IMPORT_STORAGE_TEXT.appleAutoOriginalFileName) return t("import.appleAccess.source.autoOriginal");
  if (text === IMPORT_STORAGE_TEXT.appleCopyFileName) return t("import.service.appleCopyLabel");
  if (text === IMPORT_STORAGE_TEXT.tauriDefaultFileName) return t("import.tauriview.defaultName");
  if (text === IMPORT_STORAGE_TEXT.tauriUnknownBookTitle) return t("import.tauriview.unknownBook");
  if (text === IMPORT_STORAGE_TEXT.kindleLocationLedgerOnly) return t("import.kindle.location.ledgerOnly");
  if (text === IMPORT_STORAGE_TEXT.skippedBookmarkQuotePreview) return t("import.kindle.skip.bookmarkQuote");

  const appleOrphan = /^（未匹配书目 · (.+)）$/.exec(text);
  if (appleOrphan) return t("import.apple.orphanTitle", { asset: appleOrphan[1] });
  const appleMissingMeta = /^（元数据缺失(?: · (.+))?）$/.exec(text);
  if (appleMissingMeta) {
    return t("import.apple.missingMetaTitle", {
      extra: appleMissingMeta[1] ? t("import.apple.missingMetaExtra", { asset: appleMissingMeta[1] }) : ""
    });
  }
  const tauriOrphan = /^未匹配书目（(.+)）$/.exec(text);
  if (tauriOrphan) return t("import.tauriview.orphanTitle", { id: tauriOrphan[1] });
  const tauriManual = /^TauriView 手动选择（(\d+) 个标注文件）$/.exec(text);
  if (tauriManual) return t("import.tauriviewReader.manualFileName", { count: Number(tauriManual[1]) });
  const kindlePageRange = /^第 (\d+) 页 · 位置 #([\d-]+)$/.exec(text);
  if (kindlePageRange) {
    return `${t("import.kindle.location.pagePrefix", { page: Number(kindlePageRange[1]) })}${t("import.kindle.location.range", { loc: kindlePageRange[2] })}`;
  }
  const kindleRange = /^位置 #([\d-]+)$/.exec(text);
  if (kindleRange) return t("import.kindle.location.range", { loc: kindleRange[1] });
  const kindlePage = /^第 (\d+) 页$/.exec(text);
  if (kindlePage) return t("import.kindle.location.pageOnly", { page: Number(kindlePage[1]) });
  return text;
}
