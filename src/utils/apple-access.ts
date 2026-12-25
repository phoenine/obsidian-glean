/**
 * Apple Books 读取方式（自动授权读取 / /tmp 手动副本）的纯逻辑：
 * - 手动复制命令生成（固定目标 /tmp/zhaizhai-apple-books，路径/glob 引号安全）
 * - 系统设置隐私页 URL 与错误分类（权限未授予 vs 缺失 vs 损坏/Books 运行中）
 * - 目录副本发现/完整性检查（可注入文件名用于测试）
 */
import { selectAppleDbFiles } from "./apple-import";

export const APPLE_TMP_COPY_DIR = "/tmp/zhaizhai-apple-books";
export const APPLE_PRIVACY_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
export const APPLE_DOCUMENTS_RELATIVE = "Library/Containers/com.apple.iBooksX/Data/Documents";
export const APPLE_ANNOTATION_SUBDIR = "AEAnnotation";
export const APPLE_LIBRARY_SUBDIR = "BKLibrary";

export type AppleAccessErrorKind = "permission" | "missing" | "corrupt" | "books-running" | "other";

export interface AppleLocalFile {
  name: string;
  path: string;
}

export interface AppleCopyDirInspection {
  dir: string;
  files: AppleLocalFile[];
  annotationName?: string;
  libraryName?: string;
  annotationPath?: string;
  libraryPath?: string;
  hasAnnotationWal: boolean;
  hasLibraryWal: boolean;
  hasAnnotationShm: boolean;
  hasLibraryShm: boolean;
  complete: boolean;
  missing: string[];
}

export interface AppleOriginalInspection extends AppleCopyDirInspection {
  annotationDir: string;
  libraryDir: string;
}

const RELEVANT_DB_FILE = /^(?:AEAnnotation|BKLibrary).*\.sqlite(?:-(?:wal|shm))?$/i;

export function isAppleRelevantDbFile(name: string): boolean {
  return RELEVANT_DB_FILE.test(name);
}

/** 路径拼接（macOS/Unix 风格；兼容已带尾斜杠目录）。 */
export function joinApplePath(dir: string, name: string): string {
  const cleanDir = dir.replace(/\\/g, "/").replace(/\/+$/g, "");
  return cleanDir ? `${cleanDir}/${name}` : name;
}

function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * 生成可在 Terminal 直接运行的 Apple Books 副本复制命令：
 * - 兼容 zsh / bash：先用 ls 检测受保护目录是否可读，避免未匹配 glob 触发 zsh no matches found
 * - 不可读时输出终端权限提示与「自动读取」替代方案并 exit 1
 * - 目录可读但缺少数据库文件时输出另一条明确提示并 exit 1
 * - 用 find 匹配 AEAnnotation*.sqlite* / BKLibrary*.sqlite*（含 -wal/-shm），再逐个 cp -v 到
 *   固定默认目录 /tmp/zhaizhai-apple-books/；任一复制失败输出错误并 exit 1
 */
export function buildAppleManualCopyCommand(destination: string = APPLE_TMP_COPY_DIR): string {
  const target = quoteShellArg(destination);
  return [
    "set -e;",
    `DST=${target};`,
    `ANN="$HOME/${APPLE_DOCUMENTS_RELATIVE}/${APPLE_ANNOTATION_SUBDIR}";`,
    `LIB="$HOME/${APPLE_DOCUMENTS_RELATIVE}/${APPLE_LIBRARY_SUBDIR}";`,
    'if ! ls "$ANN" >/dev/null 2>&1 || ! ls "$LIB" >/dev/null 2>&1; then',
    "echo '无法读取 Apple Books 数据库：当前终端（Terminal/iTerm 等）没有访问权限。可改用拾墨上方「自动读取」（授权 Obsidian 访问 Apple Books 数据），或在 系统设置 → 隐私与安全性 → 完全磁盘访问权限 / 受保护文件夹 中授权你正在使用的终端后重试。' >&2;",
    "exit 1;",
    "fi;",
    `ANN_FOUND="$(find "$ANN" -maxdepth 1 -type f -name 'AEAnnotation*.sqlite*' -print)";`,
    `LIB_FOUND="$(find "$LIB" -maxdepth 1 -type f -name 'BKLibrary*.sqlite*' -print)";`,
    'if [ -z "$ANN_FOUND" ] || [ -z "$LIB_FOUND" ]; then',
    "echo '未找到完整的 Apple Books 数据库文件（AEAnnotation*.sqlite* 与 BKLibrary*.sqlite*）：请确认本机 Apple Books 已有本地数据并已按 ⌘Q 退出应用后重试。' >&2;",
    "exit 1;",
    "fi;",
    `mkdir -p "$DST";`,
    `find "$ANN" -maxdepth 1 -type f -name 'AEAnnotation*.sqlite*' -print | while IFS= read -r f; do cp -v "$f" "$DST/" || { echo "复制失败：$f" >&2; exit 1; }; done;`,
    `find "$LIB" -maxdepth 1 -type f -name 'BKLibrary*.sqlite*' -print | while IFS= read -r f; do cp -v "$f" "$DST/" || { echo "复制失败：$f" >&2; exit 1; }; done;`,
    `echo "复制完成：Apple Books 数据库副本（含 -wal/-shm）已复制到 $DST/；请回到拾墨点击「读取 /tmp 中的数据库副本」。"`
  ].join(" ");
}

/**
 * 识别 Apple Books 访问错误类型：
 * 权限被拒（EPERM/EACCES、Terminal/进程无权限、sqlite unable to open）优先归为 permission，
 * 避免误报为数据缺失或数据库损坏；ENOENT/不存在才是 missing。
 */
export function classifyAppleAccessError(error: unknown): AppleAccessErrorKind {
  const code = error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  const text = `${code} ${message}`.toLowerCase();
  if (
    /\b(eperm|eacces)\b/.test(text)
    || /permission denied/.test(text)
    || /operation not permitted/.test(text)
    || /not authorized|authorization denied|access denied/.test(text)
    || /unable to open database file/.test(text)
    || /sqlite.*(?:unable to open|cannot open)/.test(text)
  ) {
    return "permission";
  }
  if (
    /\benoent\b/.test(text)
    || /no such file or directory/.test(text)
    || /file not found/.test(text)
    || /does not exist/.test(text)
    || /not found/.test(text)
  ) {
    return "missing";
  }
  if (
    /\b(sqlite_corrupt|sqlite_notadb)\b/.test(text)
    || /database disk image is malformed/.test(text)
    || /file is not a database/.test(text)
    || /malformed/.test(text)
    || /not a database/.test(text)
  ) {
    return "corrupt";
  }
  if (
    /\b(sqlite_busy|ebusy)\b/.test(text)
    || /database is locked/.test(text)
    || /resource temporarily unavailable/.test(text)
    || /temporarily unavailable/.test(text)
  ) {
    return "books-running";
  }
  return "other";
}

/** 对 quick_check 结果分类；Books 运行中且非权限/缺失问题时优先提示退出 Books 后重试。 */
export function classifyAppleQuickCheckFailure(quickCheck: string, booksRunning: boolean): AppleAccessErrorKind {
  const text = String(quickCheck ?? "").trim();
  if (/^ok$/i.test(text)) return "other";
  if (
    /\b(eperm|eacces)\b/i.test(text)
    || /permission denied/i.test(text)
    || /operation not permitted/i.test(text)
    || /unable to open database file/i.test(text)
  ) {
    return "permission";
  }
  if (/\benoent\b/i.test(text) || /no such file/i.test(text)) return "missing";
  if (booksRunning) return "books-running";
  const kind = classifyAppleAccessError(text);
  if (kind === "permission" || kind === "missing") return kind;
  return "corrupt";
}

function buildInspection(
  dir: string,
  annotationDir: string,
  libraryDir: string,
  annotationNames: readonly string[],
  libraryNames: readonly string[],
  names: readonly string[]
): AppleOriginalInspection {
  const annotationSet = new Set(annotationNames);
  const librarySet = new Set(libraryNames);
  const uniqueNames = [...new Set(names.filter(isAppleRelevantDbFile))];
  const selected = selectAppleDbFiles(uniqueNames);
  const annotationName = selected.annotation;
  const libraryName = selected.library;
  const files: AppleLocalFile[] = [];
  for (const name of uniqueNames) {
    const baseDir = annotationSet.has(name) ? annotationDir : libraryDir;
    files.push({ name, path: joinApplePath(baseDir || dir, name) });
  }
  const hasAnnotationWal = Boolean(annotationName && annotationSet.has(`${annotationName}-wal`));
  const hasLibraryWal = Boolean(libraryName && librarySet.has(`${libraryName}-wal`));
  const hasAnnotationShm = Boolean(annotationName && annotationSet.has(`${annotationName}-shm`));
  const hasLibraryShm = Boolean(libraryName && librarySet.has(`${libraryName}-shm`));
  const missing: string[] = [];
  if (!annotationName) missing.push("AEAnnotation*.sqlite");
  if (!libraryName) missing.push("BKLibrary*.sqlite");
  return {
    dir,
    annotationDir,
    libraryDir,
    files,
    annotationName,
    libraryName,
    annotationPath: annotationName ? joinApplePath(annotationDir, annotationName) : undefined,
    libraryPath: libraryName ? joinApplePath(libraryDir, libraryName) : undefined,
    hasAnnotationWal,
    hasLibraryWal,
    hasAnnotationShm,
    hasLibraryShm,
    complete: Boolean(annotationName && libraryName),
    missing
  };
}

/** 检查一个副本目录（如 /tmp/zhaizhai-apple-books）中的必需数据库与 -wal/-shm 伴随文件。 */
export function inspectAppleCopyDirectory(dir: string, names: readonly string[]): AppleCopyDirInspection {
  const inspection = buildInspection(dir, dir, dir, names, names, names);
  return {
    dir: inspection.dir,
    files: inspection.files,
    annotationName: inspection.annotationName,
    libraryName: inspection.libraryName,
    annotationPath: inspection.annotationPath,
    libraryPath: inspection.libraryPath,
    hasAnnotationWal: inspection.hasAnnotationWal,
    hasLibraryWal: inspection.hasLibraryWal,
    hasAnnotationShm: inspection.hasAnnotationShm,
    hasLibraryShm: inspection.hasLibraryShm,
    complete: inspection.complete,
    missing: inspection.missing
  };
}

/** 检查 Apple Books 原库目录（AEAnnotation/ 与 BKLibrary/ 分开）中的必需数据库与伴随文件。 */
export function inspectAppleOriginalLibrary(
  annotationDir: string,
  libraryDir: string,
  annotationNames: readonly string[],
  libraryNames: readonly string[]
): AppleOriginalInspection {
  const allNames = [...annotationNames, ...libraryNames];
  return buildInspection(
    annotationDir.replace(/\/+$/g, "").replace(/\/AEAnnotation$/i, ""),
    annotationDir,
    libraryDir,
    annotationNames,
    libraryNames,
    allNames
  );
}

/** 目录/原库状态摘要（供 UI 展示与测试）。 */
export interface AppleAccessStatus {
  supported: boolean;
  booksRunning: boolean;
  sourceStatus: "ok" | "permission" | "missing" | "error";
  sourceDetail: string;
  tmpCopyDir: string;
  tmpCopyReady: boolean;
  tmpCopyDetail: string;
  annotationName?: string;
  libraryName?: string;
  hasAnnotationWal?: boolean;
  hasLibraryWal?: boolean;
}
