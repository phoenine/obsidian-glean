/**
 * Apple Books 副本只读读取：
 * - 系统 `/usr/bin/sqlite3` CLI 只读打开（固定 SQL、参数走 argv，不拼接用户输入）
 * - 选中文件先复制到系统临时目录再读取，绝不触碰/锁定用户副本或系统原库
 * - quick_check + 必需表/列 schema 兼容检测；缺失/损坏/缺库 → 阻断并给出排查提示
 */
import {
  buildAppleAnnotationQuery,
  buildAppleErrorResult,
  buildAppleLibraryQuery,
  buildAppleValidationChecks,
  isAppleOriginalLibraryPath,
  mapAppleBooksSqlite,
  selectAppleDbFiles,
  validateAppleBooksSchema,
  type AppleAnnotationRow,
  type AppleLibraryRow
} from "../utils/apple-import";
import type { ImportCheck, ImportParseResult } from "../utils/import-types";
import { t } from "../i18n";

export const APPLE_SQLITE_BINARY = "/usr/bin/sqlite3";

/**
 * 延迟加载 Node 内置模块：避免移动端 / 非桌面环境在插件加载阶段就 require 不存在模块，
 * 保证 manifest `isDesktopOnly: false` 时插件其余能力照常工作（Apple 导入按平台禁用）。
 */
export function loadNodeModule<T>(moduleName: string): T {
  if (typeof require !== "function") {
    throw new Error(t("import.appleReader.noNode", { module: moduleName }));
  }
  return require(moduleName) as T;
}

export type AppleTableName = "ZAEANNOTATION" | "ZBKLIBRARYASSET";

/** 可注入的 SQLite 读取接口（测试可替换为内存/临时库实现）。 */
export interface AppleBooksSqliteReader {
  quickCheck(dbPath: string): Promise<string>;
  tableColumns(dbPath: string, table: AppleTableName): Promise<string[]>;
  queryRows(dbPath: string, sql: string): Promise<Record<string, unknown>[]>;
}

function runSqlite(binary: string, dbPath: string, sql: string): Promise<string> {
  const { execFile } = loadNodeModule<typeof import("child_process")>("child_process");
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      ["-readonly", "-json", dbPath, sql],
      { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || "").trim() || error.message;
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            reject(new Error(t("import.appleReader.noSqlite", { binary })));
            return;
          }
          reject(new Error(detail));
          return;
        }
        resolve(String(stdout).trim());
      }
    );
  });
}

/** 基于系统 /usr/bin/sqlite3 的只读读取实现。 */
export class SystemSqliteReader implements AppleBooksSqliteReader {
  constructor(private binary: string = APPLE_SQLITE_BINARY) {}

  async quickCheck(dbPath: string): Promise<string> {
    const output = await runSqlite(this.binary, dbPath, "PRAGMA quick_check;");
    const rows = parseJsonRows(output);
    const first = rows[0];
    if (!first) return t("import.appleReader.quickCheckEmpty");
    const values = Object.values(first);
    return values.length > 0 ? String(values[0] ?? "") : t("import.appleReader.quickCheckEmpty");
  }

  async tableColumns(dbPath: string, table: AppleTableName): Promise<string[]> {
    if (table !== "ZAEANNOTATION" && table !== "ZBKLIBRARYASSET") {
      throw new Error(t("import.appleReader.unsupportedTable", { table: String(table) }));
    }
    const output = await runSqlite(this.binary, dbPath, `PRAGMA table_info("${table}");`);
    const rows = parseJsonRows(output);
    return rows
      .map((row) => (row.name !== undefined && row.name !== null ? String(row.name).toUpperCase() : ""))
      .filter(Boolean);
  }

  async queryRows(dbPath: string, sql: string): Promise<Record<string, unknown>[]> {
    const output = await runSqlite(this.binary, dbPath, sql);
    return parseJsonRows(output);
  }
}

function parseJsonRows(output: string): Record<string, unknown>[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(t("import.appleReader.invalidJson", { error: error instanceof Error ? error.message : String(error) }));
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object");
}

export interface SelectedLocalFile {
  name: string;
  path: string | null;
}

export interface AppleStagedCopy {
  dir: string;
  annotationPath: string;
  libraryPath: string;
  annotationName: string;
  libraryName: string;
  hasAnnotationWal: boolean;
  hasLibraryWal: boolean;
  hasAnnotationShm: boolean;
  hasLibraryShm: boolean;
  cleanup: () => Promise<void>;
}

function baseName(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] ?? filePath;
}

function isRelevantDbFile(name: string): boolean {
  return /^(?:AEAnnotation|BKLibrary).*\.sqlite(?:-(?:wal|shm))?$/i.test(name);
}

/**
 * 将用户选择的副本文件复制到系统临时目录（只读取副本，避免锁/WAL/shm 风险）。
 * 返回准备好的三件套（.sqlite + 可选 -wal/-shm）。
 */
export async function stageAppleBooksCopy(files: readonly SelectedLocalFile[]): Promise<AppleStagedCopy> {
  const fs = loadNodeModule<typeof import("fs")>("fs").promises;
  const os = loadNodeModule<typeof import("os")>("os");
  const path = loadNodeModule<typeof import("path")>("path");
  const filtered = files.filter((file) => isRelevantDbFile(file.name));
  if (filtered.length === 0) {
    throw new Error(t("import.appleReader.stageNoFiles"));
  }
  for (const file of filtered) {
    if (!file.path) {
      throw new Error(t("import.appleReader.stageNoPath", { name: file.name }));
    }
    if (isAppleOriginalLibraryPath(file.path)) {
      throw new Error(t("import.appleReader.stageOriginalLibrary"));
    }
  }
  // 同名文件去重（文件夹选择可能重复列出）
  const byName = new Map<string, SelectedLocalFile>();
  for (const file of filtered) {
    if (!byName.has(file.name)) byName.set(file.name, file);
  }
  const selected = selectAppleDbFiles([...byName.keys()]);
  if (!selected.annotation || !selected.library) {
    const missing: string[] = [];
    if (!selected.annotation) missing.push("AEAnnotation*.sqlite");
    if (!selected.library) missing.push("BKLibrary*.sqlite");
    throw new Error(t("import.appleReader.stageIncomplete", { missing: missing.join(t("import.common.and")) }));
  }

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhaizhai-apple-"));
  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响导入结果
    }
  };
  try {
    const annotationName = baseName(selected.annotation);
    const libraryName = baseName(selected.library);
    const wantedNames = new Set<string>([
      annotationName,
      libraryName,
      `${annotationName}-wal`,
      `${annotationName}-shm`,
      `${libraryName}-wal`,
      `${libraryName}-shm`
    ]);
    for (const name of wantedNames) {
      const source = byName.get(name);
      if (!source || !source.path) continue;
      await fs.copyFile(source.path, path.join(dir, name));
    }
    const annotationPath = path.join(dir, annotationName);
    const libraryPath = path.join(dir, libraryName);
    const exists = async (target: string): Promise<boolean> => {
      try {
        await fs.access(target);
        return true;
      } catch {
        return false;
      }
    };
    return {
      dir,
      annotationPath,
      libraryPath,
      annotationName,
      libraryName,
      hasAnnotationWal: await exists(`${annotationPath}-wal`),
      hasLibraryWal: await exists(`${libraryPath}-wal`),
      hasAnnotationShm: await exists(`${annotationPath}-shm`),
      hasLibraryShm: await exists(`${libraryPath}-shm`),
      cleanup
    };
  } catch (error) {
    await cleanup();
    throw new Error(t("import.appleReader.stageCopyFailed", { error: error instanceof Error ? error.message : String(error) }));
  }
}

export interface ReadAppleCopyOptions {
  annotationPath: string;
  libraryPath: string;
  annotationName: string;
  libraryName: string;
  hasAnnotationWal: boolean;
  hasLibraryWal: boolean;
  reader?: AppleBooksSqliteReader;
  now?: Date;
}

/** 只读校验并读取副本（可注入 reader 以测试）。 */
export async function readAppleBooksCopy(options: ReadAppleCopyOptions): Promise<ImportParseResult> {
  const reader = options.reader ?? new SystemSqliteReader();
  const now = options.now ?? new Date();
  const fileName = `${options.annotationName} + ${options.libraryName}`;

  let annotationQuick = "";
  let libraryQuick = "";
  let annotationError: string | null = null;
  let libraryError: string | null = null;
  try {
    annotationQuick = await reader.quickCheck(options.annotationPath);
  } catch (error) {
    annotationError = error instanceof Error ? error.message : String(error);
    annotationQuick = t("import.appleReader.quickCheckReadFailed", { error: annotationError });
  }
  try {
    libraryQuick = await reader.quickCheck(options.libraryPath);
  } catch (error) {
    libraryError = error instanceof Error ? error.message : String(error);
    libraryQuick = t("import.appleReader.quickCheckReadFailed", { error: libraryError });
  }

  let annotationColumns: string[] = [];
  let libraryColumns: string[] = [];
  if (!annotationError) {
    try {
      annotationColumns = await reader.tableColumns(options.annotationPath, "ZAEANNOTATION");
    } catch (error) {
      annotationError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!libraryError) {
    try {
      libraryColumns = await reader.tableColumns(options.libraryPath, "ZBKLIBRARYASSET");
    } catch (error) {
      libraryError = error instanceof Error ? error.message : String(error);
    }
  }

  const schema = validateAppleBooksSchema({
    annotationColumns,
    libraryColumns,
    hasAnnotationTable: annotationColumns.length > 0,
    hasLibraryTable: libraryColumns.length > 0
  });

  const checks = buildAppleValidationChecks({
    annotationFileName: options.annotationName,
    libraryFileName: options.libraryName,
    annotationQuickCheck: annotationQuick,
    libraryQuickCheck: libraryQuick,
    schema,
    hasAnnotationWal: options.hasAnnotationWal,
    libraryWal: options.hasLibraryWal
  });
  if (annotationError) {
    checks.unshift({
      status: "error",
      title: t("import.apple.check.readAnnotationFailTitle", { name: options.annotationName }),
      desc: annotationError
    });
  }
  if (libraryError) {
    checks.unshift({
      status: "error",
      title: t("import.apple.check.readLibraryFailTitle", { name: options.libraryName }),
      desc: libraryError
    });
  }

  const quickOk = /^ok$/i.test(annotationQuick.trim()) && /^ok$/i.test(libraryQuick.trim());
  if (annotationError || libraryError) {
    return buildAppleErrorResult({
      fileName,
      checks,
      validationError: t("import.appleReader.copyReadFailed", {
        detail: annotationError
          ? t("import.appleReader.whichAnnotation", { error: annotationError })
          : t("import.appleReader.whichLibrary", { error: libraryError ?? "" })
      })
    });
  }
  if (!quickOk) {
    return buildAppleErrorResult({
      fileName,
      checks,
      validationError: t("import.appleReader.integrityFailed")
    });
  }
  if (!schema.ok) {
    return buildAppleErrorResult({
      fileName,
      checks,
      validationError: t("import.appleReader.schemaFailed", { errors: schema.errors.join(t("import.common.semicolon")) })
    });
  }

  let annotationRows: AppleAnnotationRow[];
  let libraryRows: AppleLibraryRow[];
  try {
    annotationRows = (await reader.queryRows(
      options.annotationPath,
      buildAppleAnnotationQuery(schema.annotationColumns)
    )) as unknown as AppleAnnotationRow[];
    libraryRows = (await reader.queryRows(
      options.libraryPath,
      buildAppleLibraryQuery(schema.libraryColumns)
    )) as unknown as AppleLibraryRow[];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ status: "error", title: t("import.appleReader.queryFailedTitle"), desc: message });
    return buildAppleErrorResult({
      fileName,
      checks,
      validationError: t("import.appleReader.queryFailedValidation", { error: message })
    });
  }

  const mapped = mapAppleBooksSqlite({
    annotationRows,
    libraryRows,
    now,
    annotationFileName: options.annotationName,
    libraryFileName: options.libraryName,
    extraChecks: checks
  });
  // 规范化可选列存在性提示已在 schema 校验中给出；此处仅补齐文件级元信息
  mapped.fileMeta = t("import.appleReader.fileMeta", {
    passed: checks.filter((check) => check.status !== "error").length,
    raw: mapped.summary.rawCount,
    valid: mapped.summary.validCount
  });
  return mapped;
}
