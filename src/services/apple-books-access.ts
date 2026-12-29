/**
 * Apple Books 读取能力（自动授权读取 / /tmp 手动副本读取 / 状态检测 / 打开系统设置）：
 * - 自动读取：发现原库目录 → 权限/缺失分类 → 复制 .sqlite 与 -wal/-shm 到系统临时目录
 *   → 只读 quick_check/解析（复用 apple-books-reader）→ 总是清理临时副本；原库永不写入。
 * - /tmp 手动副本：扫描固定目录 /tmp/zhaizhai-apple-books/，复用同一只读校验流程。
 * - Node 内置模块保持延迟 require，移动端/非桌面加载安全。
 * - 所有文件系统/进程检测/设置打开均可注入以便测试。
 */
import {
  APPLE_ANNOTATION_SUBDIR,
  APPLE_DOCUMENTS_RELATIVE,
  APPLE_LIBRARY_SUBDIR,
  APPLE_PRIVACY_SETTINGS_URL,
  classifyAppleAccessError,
  inspectAppleCopyDirectory,
  inspectAppleOriginalLibrary,
  joinApplePath,
  type AppleAccessErrorKind,
  type AppleAccessStatus,
  type AppleCopyDirInspection,
  type AppleOriginalInspection
} from "../utils/apple-access";
import { buildAppleErrorResult } from "../utils/apple-import";
import type { ImportCheck, ImportParseResult } from "../utils/import-types";
import {
  loadNodeModule,
  readAppleBooksCopy,
  type AppleBooksSqliteReader
} from "./apple-books-reader";
import { t } from "../i18n";
import { IMPORT_STORAGE_TEXT } from "../utils/import-storage-text";

export interface AppleAccessFs {
  readdir(dir: string): Promise<string[]>;
  access(target: string): Promise<boolean>;
  copyFile(source: string, destination: string): Promise<void>;
  mkdir(dir: string, options?: { recursive?: boolean }): Promise<void>;
  mkdtemp(prefix: string): Promise<string>;
  rm(target: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
}

/** Node 文件系统实现的延迟加载版本（只在真正读取/写入时加载 fs）。 */
export function createNodeAppleAccessFs(): AppleAccessFs {
  const getFs = () => loadNodeModule<typeof import("fs")>("fs").promises;
  return {
    readdir: async (dir) => getFs().readdir(dir),
    access: async (target) => {
      try {
        await getFs().access(target);
        return true;
      } catch (error) {
        if (classifyAppleAccessError(error) === "missing") return false;
        throw error;
      }
    },
    copyFile: (source, destination) => getFs().copyFile(source, destination),
    mkdir: async (dir, options) => {
      await getFs().mkdir(dir, { recursive: options?.recursive ?? true });
    },
    mkdtemp: (prefix) => getFs().mkdtemp(prefix),
    rm: (target, options) =>
      getFs().rm(target, { recursive: options?.recursive ?? true, force: options?.force ?? true })
  };
}

export function resolveDefaultAppleDocumentsRoot(homeOverride?: string): string {
  const os = loadNodeModule<typeof import("os")>("os");
  const path = loadNodeModule<typeof import("path")>("path");
  return path.join(homeOverride ?? os.homedir(), APPLE_DOCUMENTS_RELATIVE);
}

export function resolveDefaultAppleTempRoot(): string {
  return loadNodeModule<typeof import("os")>("os").tmpdir();
}

/** 默认检测 Books 是否运行（pgrep -x Books；绝不杀进程）。 */
export async function defaultIsAppleBooksRunning(): Promise<boolean> {
  const { execFile } = loadNodeModule<typeof import("child_process")>("child_process");
  const run = (binary: string) =>
    new Promise<{ running: boolean; missing: boolean }>((resolve) => {
      execFile(binary, ["-x", "Books"], { timeout: 2500 }, (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          resolve({ running: false, missing: code === "ENOENT" });
          return;
        }
        resolve({ running: String(stdout).trim().length > 0, missing: false });
      });
    });
  const primary = await run("/usr/bin/pgrep");
  if (!primary.missing) return primary.running;
  const fallback = await run("pgrep");
  return fallback.running;
}

function defaultRunOpen(args: string[]): Promise<void> {
  const { execFile } = loadNodeModule<typeof import("child_process")>("child_process");
  const run = (binary: string) =>
    new Promise<void>((resolve, reject) => {
      execFile(binary, args, { timeout: 5000 }, (error, _stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT") reject(Object.assign(new Error(error.message), { code }));
          else reject(new Error(String(stderr || "").trim() || error.message));
          return;
        }
        resolve();
      });
    });
  return run("/usr/bin/open").catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return run("open");
    throw error;
  });
}

async function defaultElectronOpenExternal(url: string): Promise<boolean> {
  try {
    if (typeof require !== "function") return false;
    const electron = require("electron") as {
      shell?: { openExternal?: (target: string) => Promise<void> | void };
    };
    const openExternal = electron?.shell?.openExternal;
    if (typeof openExternal !== "function") return false;
    await openExternal(url);
    return true;
  } catch {
    return false;
  }
}

export interface OpenApplePrivacyOptions {
  openExternal?: (url: string) => Promise<boolean>;
  runOpen?: (args: string[]) => Promise<void>;
}

/**
 * 打开 macOS 系统设置隐私页：优先 Electron shell.openExternal，
 * 失败回退 `/usr/bin/open` URL，再回退打开系统设置 App。
 */
export async function openApplePrivacySettings(options: OpenApplePrivacyOptions = {}): Promise<void> {
  const openExternal = options.openExternal ?? defaultElectronOpenExternal;
  const runOpen = options.runOpen ?? defaultRunOpen;
  try {
    if (await openExternal(APPLE_PRIVACY_SETTINGS_URL)) return;
  } catch {
    // 继续回退 open 命令
  }
  const fallbacks: string[][] = [
    [APPLE_PRIVACY_SETTINGS_URL],
    ["x-apple.systempreferences:com.apple.preference.security"],
    ["-b", "com.apple.systempreferences"],
    ["-a", "System Settings"]
  ];
  for (const args of fallbacks) {
    try {
      await runOpen(args);
      return;
    } catch {
      // 尝试下一个回退
    }
  }
  throw new Error(t("import.appleAccess.preferencesFailed"));
}

/* ============================ 错误结果 ============================ */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function buildApplePermissionErrorResult(detail?: string, booksRunning = false): ImportParseResult {
  const permissionGuide = t("import.appleAccess.permissionGuide");
  const checks: ImportCheck[] = [
    {
      status: "error",
      title: t("import.appleAccess.permissionTitle"),
      desc: `${detail
        ? t("import.appleAccess.permDetailWithDetail", { detail })
        : t("import.appleAccess.permDetailNoDetail")}${permissionGuide}`
    },
    {
      status: "warn",
      title: t("import.appleAccess.autoQuitTitle"),
      desc: booksRunning
        ? t("import.appleAccess.autoQuitDescRunning")
        : t("import.appleAccess.autoQuitDescIdle")
    }
  ];
  const result = buildAppleErrorResult({
    fileName: IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
    checks,
    validationError: t("import.appleAccess.permissionValidation")
  });
  result.appleAccessError = "permission";
  return result;
}

export function buildAppleMissingErrorResult(
  detail?: string,
  annotationDir?: string,
  libraryDir?: string
): ImportParseResult {
  const checks: ImportCheck[] = [
    {
      status: "error",
      title: t("import.appleAccess.missingTitle"),
      desc: detail
        || t("import.appleAccess.missingDesc", {
          annotationDir: annotationDir ?? `~/${APPLE_DOCUMENTS_RELATIVE}/${APPLE_ANNOTATION_SUBDIR}`,
          libraryDir: libraryDir ?? `~/${APPLE_DOCUMENTS_RELATIVE}/${APPLE_LIBRARY_SUBDIR}`
        })
    },
    {
      status: "warn",
      title: t("import.appleAccess.alternativeTitle"),
      desc: t("import.appleAccess.alternativeDesc")
    }
  ];
  const result = buildAppleErrorResult({
    fileName: IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
    checks,
    validationError: t("import.appleAccess.missingValidation")
  });
  result.appleAccessError = "missing";
  return result;
}

function buildAppleTmpMissingResult(tmpCopyDir: string, missingNames?: string[], detail?: string): ImportParseResult {
  const missingText = missingNames && missingNames.length > 0
    ? t("import.appleAccess.missingNames", { names: missingNames.join(t("import.common.and")) })
    : "";
  const desc = detail
    || (missingText
      ? t("import.appleAccess.tmpMissingDetailNames", { dir: tmpCopyDir, missing: missingText })
      : t("import.appleAccess.tmpMissingDetailPlain", { dir: tmpCopyDir }));
  const result = buildAppleErrorResult({
    fileName: `${tmpCopyDir}/`,
    checks: [
      { status: "error", title: t("import.appleAccess.tmpMissingTitle"), desc },
      {
        status: "warn",
        title: t("import.appleAccess.tmpTipTitle"),
        desc: t("import.appleAccess.tmpTipDesc")
      }
    ],
    validationError: missingNames && missingNames.length > 0
      ? t("import.appleAccess.tmpMissingValidationNames", { dir: tmpCopyDir, missing: missingText })
      : t("import.appleAccess.tmpMissingValidationPlain", { dir: tmpCopyDir })
  });
  result.appleAccessError = "missing";
  return result;
}

/* ============================ 目录发现 / 复制 / 自动读取 ============================ */

async function readDirResult(
  fs: AppleAccessFs,
  dir: string
): Promise<{ names: string[]; errorKind?: AppleAccessErrorKind; message?: string }> {
  try {
    return { names: await fs.readdir(dir) };
  } catch (error) {
    return { names: [], errorKind: classifyAppleAccessError(error), message: errorMessage(error) };
  }
}

async function safeBooksRunning(fn: () => Promise<boolean>): Promise<boolean> {
  try {
    return Boolean(await fn());
  } catch {
    return false;
  }
}

interface StagedAppleTempCopy {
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

/** 把源数据库与同名 -wal/-shm 复制到系统临时目录（仅复制，不写源；返回 cleanup）。 */
export async function stageAppleDbCopyWithFs(input: {
  fs: AppleAccessFs;
  tempRoot: string;
  annotationSourcePath: string;
  librarySourcePath: string;
  annotationName: string;
  libraryName: string;
}): Promise<StagedAppleTempCopy> {
  const { fs, tempRoot } = input;
  const tempExists = await fs.access(tempRoot);
  if (!tempExists) await fs.mkdir(tempRoot, { recursive: true });
  const dir = await fs.mkdtemp(joinApplePath(tempRoot, "zhaizhai-apple-auto-"));
  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {
      // 清理临时副本失败不影响导入结果
    }
  };
  try {
    const copyIfExists = async (sourcePath: string, name: string): Promise<boolean> => {
      if (!(await fs.access(sourcePath))) return false;
      await fs.copyFile(sourcePath, joinApplePath(dir, name));
      return true;
    };
    // 主库直接复制：不存在/无权限会抛出原始错误，由上层分类为 missing / permission
    await fs.copyFile(input.annotationSourcePath, joinApplePath(dir, input.annotationName));
    await fs.copyFile(input.librarySourcePath, joinApplePath(dir, input.libraryName));
    const hasAnnotationWal = await copyIfExists(`${input.annotationSourcePath}-wal`, `${input.annotationName}-wal`);
    const hasAnnotationShm = await copyIfExists(`${input.annotationSourcePath}-shm`, `${input.annotationName}-shm`);
    const hasLibraryWal = await copyIfExists(`${input.librarySourcePath}-wal`, `${input.libraryName}-wal`);
    const hasLibraryShm = await copyIfExists(`${input.librarySourcePath}-shm`, `${input.libraryName}-shm`);
    return {
      dir,
      annotationPath: joinApplePath(dir, input.annotationName),
      libraryPath: joinApplePath(dir, input.libraryName),
      annotationName: input.annotationName,
      libraryName: input.libraryName,
      hasAnnotationWal,
      hasLibraryWal,
      hasAnnotationShm,
      hasLibraryShm,
      cleanup
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function isQuickCheckFailureCheck(check: ImportCheck): boolean {
  if (check.status !== "error") return false;
  return check.title.startsWith(t("import.apple.check.annotationCopyPrefix"))
    || check.title.startsWith(t("import.apple.check.libraryCopyPrefix"))
    || check.title.startsWith(t("import.apple.check.readAnnotationFailPrefix"))
    || check.title.startsWith(t("import.apple.check.readLibraryFailPrefix"));
}

function finalizeReadResult(
  result: ImportParseResult,
  context: {
    booksRunning: boolean;
    annotationName: string;
    libraryName: string;
    hasAnnotationWal: boolean;
    hasLibraryWal: boolean;
    successTitle: string;
  }
): ImportParseResult {
  const quickFailed = result.checks.some(isQuickCheckFailureCheck);
  if (quickFailed) {
    const failureText = result.checks
      .filter(isQuickCheckFailureCheck)
      .map((check) => `${check.title} ${check.desc}`)
      .join("\n");
    if (classifyAppleAccessError(failureText) === "permission") {
      return buildApplePermissionErrorResult(failureText, context.booksRunning);
    }
  }
  if (result.validationError) {
    const accessKind = classifyAppleAccessError(result.validationError);
    if (accessKind === "permission") {
      return buildApplePermissionErrorResult(result.validationError, context.booksRunning);
    }
    if (context.booksRunning && quickFailed) {
      return {
        ...result,
        validationError: t("import.appleAccess.booksRunningQuickFail", { error: result.validationError }),
        checks: [
          {
            status: "error",
            title: t("import.appleAccess.booksRunningTitle"),
            desc: t("import.appleAccess.booksRunningQuickFailDesc")
          },
          ...result.checks
        ],
        appleAccessError: "books-running"
      };
    }
    if (quickFailed) {
      return {
        ...result,
        validationError: t("import.appleAccess.quickFailSuffix", { error: result.validationError }),
        checks: [
          {
            status: "warn",
            title: t("import.appleAccess.quickFailWarnTitle"),
            desc: t("import.appleAccess.quickFailWarnDesc")
          },
          ...result.checks
        ],
        appleAccessError: result.appleAccessError ?? "corrupt"
      };
    }
    return result;
  }

  const copiedWal: string[] = [];
  if (context.hasAnnotationWal) copiedWal.push(`${context.annotationName}-wal`);
  if (context.hasLibraryWal) copiedWal.push(`${context.libraryName}-wal`);
  const successCheck: ImportCheck = {
    status: "ok",
    title: context.successTitle,
    desc: t("import.appleAccess.successDesc", {
      annotationName: context.annotationName,
      libraryName: context.libraryName,
      walSuffix: copiedWal.length > 0
        ? t("import.appleAccess.copiedWalSuffix", { files: copiedWal.join(t("common.listSeparator")) })
        : ""
    })
  };
  const checks: ImportCheck[] = [successCheck];
  if (context.booksRunning) {
    checks.push({
      status: "warn",
      title: t("import.appleAccess.booksRunningTitle"),
      desc: t("import.appleAccess.booksRunningCopiedDesc")
    });
  }
  checks.push(...result.checks);
  return { ...result, checks };
}

export interface AutoReadAppleInput {
  fs: AppleAccessFs;
  reader: AppleBooksSqliteReader;
  now: Date;
  documentsRoot: string;
  tempRoot: string;
  isBooksRunning: () => Promise<boolean>;
}

/** 自动授权读取：发现原库 → 复制临时副本（含 -wal/-shm）→ 只读校验 → 清理。 */
export async function readAppleBooksAutomatically(input: AutoReadAppleInput): Promise<ImportParseResult> {
  const booksRunning = await safeBooksRunning(input.isBooksRunning);
  const annotationDir = joinApplePath(input.documentsRoot, APPLE_ANNOTATION_SUBDIR);
  const libraryDir = joinApplePath(input.documentsRoot, APPLE_LIBRARY_SUBDIR);
  const annotationRead = await readDirResult(input.fs, annotationDir);
  const libraryRead = await readDirResult(input.fs, libraryDir);

  if (annotationRead.errorKind === "permission" || libraryRead.errorKind === "permission") {
    const detail = [annotationRead, libraryRead]
      .filter((entry) => entry.errorKind === "permission")
      .map((entry) => entry.message)
      .filter(Boolean)
      .join("；");
    return buildApplePermissionErrorResult(detail, booksRunning);
  }
  if (annotationRead.errorKind || libraryRead.errorKind) {
    const isMissing = annotationRead.errorKind === "missing" || libraryRead.errorKind === "missing";
    if (isMissing) {
      const detail = t("import.appleAccess.dirMissingDetail", { annotationDir, libraryDir });
      return buildAppleMissingErrorResult(detail, annotationDir, libraryDir);
    }
    const detail = [annotationRead, libraryRead]
      .filter((entry) => entry.errorKind)
      .map((entry) => `${entry.errorKind}: ${entry.message ?? ""}`)
      .join("；");
    const errorResult = buildAppleErrorResult({
      fileName: IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
      checks: [
        { status: "error", title: t("import.appleAccess.dirReadFailTitle"), desc: detail },
        {
          status: "warn",
          title: t("import.appleAccess.troubleshootTitle"),
          desc: t("import.appleAccess.troubleshootDesc")
        }
      ],
      validationError: t("import.appleAccess.dirReadFailValidation", { detail })
    });
    errorResult.appleAccessError = "other";
    return errorResult;
  }

  const inspection: AppleOriginalInspection = inspectAppleOriginalLibrary(
    annotationDir,
    libraryDir,
    annotationRead.names,
    libraryRead.names
  );
  if (!inspection.complete || !inspection.annotationPath || !inspection.libraryPath || !inspection.annotationName || !inspection.libraryName) {
    return buildAppleMissingErrorResult(
      t("import.appleAccess.incompleteDbDetail", {
        annotationDir,
        libraryDir,
        missing: inspection.missing.join(t("import.common.and")) || "AEAnnotation*.sqlite / BKLibrary*.sqlite"
      }),
      annotationDir,
      libraryDir
    );
  }

  let staged: StagedAppleTempCopy | null = null;
  try {
    staged = await stageAppleDbCopyWithFs({
      fs: input.fs,
      tempRoot: input.tempRoot,
      annotationSourcePath: inspection.annotationPath,
      librarySourcePath: inspection.libraryPath,
      annotationName: inspection.annotationName,
      libraryName: inspection.libraryName
    });
    const result = await readAppleBooksCopy({
      annotationPath: staged.annotationPath,
      libraryPath: staged.libraryPath,
      annotationName: staged.annotationName,
      libraryName: staged.libraryName,
      hasAnnotationWal: staged.hasAnnotationWal,
      hasLibraryWal: staged.hasLibraryWal,
      reader: input.reader,
      now: input.now
    });
    return finalizeReadResult(result, {
      booksRunning,
      annotationName: staged.annotationName,
      libraryName: staged.libraryName,
      hasAnnotationWal: staged.hasAnnotationWal,
      hasLibraryWal: staged.hasLibraryWal,
      successTitle: t("import.appleAccess.autoSuccessTitle")
    });
  } catch (error) {
    const message = errorMessage(error);
    const kind = classifyAppleAccessError(message);
    if (kind === "permission") return buildApplePermissionErrorResult(message, booksRunning);
    if (kind === "missing") {
      return buildAppleMissingErrorResult(
        t("import.appleAccess.autoReadMissingFail", { error: message }),
        annotationDir,
        libraryDir
      );
    }
    const checks: ImportCheck[] = [
      { status: "error", title: t("import.appleAccess.autoReadFailTitle"), desc: message },
      {
        status: "warn",
        title: booksRunning ? t("import.appleAccess.booksRunningTitle") : t("import.appleAccess.troubleshootTitle"),
        desc: booksRunning
          ? t("import.appleAccess.autoReadFailRunningDesc")
          : t("import.appleAccess.autoReadFailIdleDesc")
      }
    ];
    const result = buildAppleErrorResult({
      fileName: IMPORT_STORAGE_TEXT.appleAutoOriginalFileName,
      checks,
      validationError: t("import.appleAccess.autoReadValidation", {
        error: message,
        suffix: booksRunning ? t("import.appleAccess.runningSuffix") : ""
      })
    });
    result.appleAccessError = booksRunning ? "books-running" : kind;
    return result;
  } finally {
    if (staged) await staged.cleanup();
  }
}

export interface ReadAppleTmpCopyInput {
  fs: AppleAccessFs;
  reader: AppleBooksSqliteReader;
  now: Date;
  tmpCopyDir: string;
  tempRoot: string;
  isBooksRunning: () => Promise<boolean>;
}

/** 读取默认 /tmp/zhaizhai-apple-books/ 中的手动副本（扫描 → 校验 → 临时副本只读解析 → 清理）。 */
export async function readAppleTmpCopy(input: ReadAppleTmpCopyInput): Promise<ImportParseResult> {
  const booksRunning = await safeBooksRunning(input.isBooksRunning);
  const dirRead = await readDirResult(input.fs, input.tmpCopyDir);
  if (dirRead.errorKind) {
    if (dirRead.errorKind === "permission") {
      return buildApplePermissionErrorResult(dirRead.message, booksRunning);
    }
    if (dirRead.errorKind === "missing") {
      return buildAppleTmpMissingResult(input.tmpCopyDir);
    }
    const result = buildAppleErrorResult({
      fileName: `${input.tmpCopyDir}/`,
      checks: [
        {
          status: "error",
          title: t("import.appleAccess.tmpDirReadFailTitle"),
          desc: dirRead.message || dirRead.errorKind
        },
        {
          status: "warn",
          title: t("import.appleAccess.troubleshootTitle"),
          desc: t("import.appleAccess.tmpDirTroubleshootDesc")
        }
      ],
      validationError: t("import.appleAccess.tmpDirReadFailValidation", { error: dirRead.message || dirRead.errorKind })
    });
    result.appleAccessError = "other";
    return result;
  }
  const inspection: AppleCopyDirInspection = inspectAppleCopyDirectory(input.tmpCopyDir, dirRead.names);
  if (!inspection.complete || !inspection.annotationPath || !inspection.libraryPath || !inspection.annotationName || !inspection.libraryName) {
    return buildAppleTmpMissingResult(input.tmpCopyDir, inspection.missing);
  }
  let staged: StagedAppleTempCopy | null = null;
  try {
    staged = await stageAppleDbCopyWithFs({
      fs: input.fs,
      tempRoot: input.tempRoot,
      annotationSourcePath: inspection.annotationPath,
      librarySourcePath: inspection.libraryPath,
      annotationName: inspection.annotationName,
      libraryName: inspection.libraryName
    });
    const result = await readAppleBooksCopy({
      annotationPath: staged.annotationPath,
      libraryPath: staged.libraryPath,
      annotationName: staged.annotationName,
      libraryName: staged.libraryName,
      hasAnnotationWal: staged.hasAnnotationWal,
      hasLibraryWal: staged.hasLibraryWal,
      reader: input.reader,
      now: input.now
    });
    return finalizeReadResult(result, {
      booksRunning,
      annotationName: staged.annotationName,
      libraryName: staged.libraryName,
      hasAnnotationWal: staged.hasAnnotationWal,
      hasLibraryWal: staged.hasLibraryWal,
      successTitle: t("import.appleAccess.tmpSuccessTitle")
    });
  } catch (error) {
    const message = errorMessage(error);
    const kind = classifyAppleAccessError(message);
    if (kind === "permission") return buildApplePermissionErrorResult(message, booksRunning);
    if (kind === "missing") return buildAppleTmpMissingResult(input.tmpCopyDir, undefined, t("import.appleAccess.tmpReadFailPrefix", { error: message }));
    const checks: ImportCheck[] = [
      { status: "error", title: t("import.appleAccess.tmpReadFailTitle"), desc: message },
      {
        status: "warn",
        title: booksRunning ? t("import.appleAccess.booksRunningTitle") : t("import.appleAccess.troubleshootTitle"),
        desc: booksRunning
          ? t("import.appleAccess.tmpReadFailRunningDesc")
          : t("import.appleAccess.tmpReadFailIdleDesc")
      }
    ];
    const result = buildAppleErrorResult({
      fileName: `${input.tmpCopyDir}/`,
      checks,
      validationError: t("import.appleAccess.tmpReadValidation", {
        error: message,
        suffix: booksRunning ? t("import.appleAccess.runningSuffix") : ""
      })
    });
    result.appleAccessError = booksRunning ? "books-running" : kind;
    return result;
  } finally {
    if (staged) await staged.cleanup();
  }
}

export interface AppleAccessStatusInput {
  fs: AppleAccessFs;
  documentsRoot: string;
  tmpCopyDir: string;
  isBooksRunning: () => Promise<boolean>;
}

/** 检测权限/原库可读性、Books 运行状态与 /tmp 副本是否就绪（供「重新检测/刷新权限」与快捷提示）。 */
export async function inspectAppleAccessStatus(input: AppleAccessStatusInput): Promise<AppleAccessStatus> {
  const booksRunning = await safeBooksRunning(input.isBooksRunning);
  const annotationDir = joinApplePath(input.documentsRoot, APPLE_ANNOTATION_SUBDIR);
  const libraryDir = joinApplePath(input.documentsRoot, APPLE_LIBRARY_SUBDIR);
  const annotationRead = await readDirResult(input.fs, annotationDir);
  const libraryRead = await readDirResult(input.fs, libraryDir);

  let sourceStatus: AppleAccessStatus["sourceStatus"] = "ok";
  let sourceDetail = "";
  let sourceInspection: AppleOriginalInspection | null = null;
  if (annotationRead.errorKind === "permission" || libraryRead.errorKind === "permission") {
    sourceStatus = "permission";
    sourceDetail = t("import.appleAccess.statusPermission");
  } else if (annotationRead.errorKind || libraryRead.errorKind) {
    const onlyMissing = [annotationRead.errorKind, libraryRead.errorKind].every((kind) => !kind || kind === "missing");
    if (onlyMissing) {
      sourceStatus = "missing";
      sourceDetail = t("import.appleAccess.statusMissing", { annotationDir, libraryDir });
    } else {
      sourceStatus = "error";
      sourceDetail = [annotationRead, libraryRead]
        .filter((entry) => entry.errorKind)
        .map((entry) => entry.message || entry.errorKind)
        .join("；");
    }
  } else {
    const inspection = inspectAppleOriginalLibrary(annotationDir, libraryDir, annotationRead.names, libraryRead.names);
    if (inspection.complete) {
      sourceInspection = inspection;
      sourceStatus = "ok";
      const walParts: string[] = [];
      if (inspection.hasAnnotationWal) walParts.push(`${inspection.annotationName}-wal`);
      if (inspection.hasLibraryWal) walParts.push(`${inspection.libraryName}-wal`);
      sourceDetail = walParts.length > 0
        ? t("import.appleAccess.statusFoundWal", {
          annotationName: inspection.annotationName ?? "",
          libraryName: inspection.libraryName ?? "",
          walFiles: walParts.join(t("common.listSeparator"))
        })
        : t("import.appleAccess.statusFoundNoWal", {
          annotationName: inspection.annotationName ?? "",
          libraryName: inspection.libraryName ?? ""
        });
    } else {
      sourceStatus = "missing";
      sourceDetail = t("import.appleAccess.statusIncompleteDb", {
        missing: inspection.missing.join(t("import.common.and")) || "AEAnnotation*.sqlite / BKLibrary*.sqlite"
      });
    }
  }

  let tmpCopyReady = false;
  let tmpCopyDetail = "";
  let tmpInspection: AppleCopyDirInspection | null = null;
  const tmpRead = await readDirResult(input.fs, input.tmpCopyDir);
  if (tmpRead.errorKind === "permission") {
    tmpCopyDetail = t("import.appleAccess.tmpPermissionDetail");
  } else if (tmpRead.errorKind === "missing") {
    tmpCopyDetail = t("import.appleAccess.tmpMissingDetail", { dir: input.tmpCopyDir });
  } else if (tmpRead.errorKind) {
    tmpCopyDetail = t("import.appleAccess.tmpCheckFail", { error: tmpRead.message || tmpRead.errorKind });
  } else {
    const tmpInspectionResult = inspectAppleCopyDirectory(input.tmpCopyDir, tmpRead.names);
    if (tmpInspectionResult.complete) {
      tmpInspection = tmpInspectionResult;
      tmpCopyReady = true;
      tmpCopyDetail = t("import.appleAccess.tmpReady", {
        annotationName: tmpInspectionResult.annotationName ?? "",
        libraryName: tmpInspectionResult.libraryName ?? "",
        suffix: tmpInspectionResult.hasAnnotationWal || tmpInspectionResult.hasLibraryWal
          ? t("import.appleAccess.tmpReadyWalSuffix")
          : ""
      });
    } else {
      tmpCopyDetail = t("import.appleAccess.tmpIncomplete", {
        dir: input.tmpCopyDir,
        missing: tmpInspectionResult.missing.join(t("import.common.and"))
      });
    }
  }

  return {
    supported: true,
    booksRunning,
    sourceStatus,
    sourceDetail,
    tmpCopyDir: input.tmpCopyDir,
    tmpCopyReady,
    tmpCopyDetail,
    annotationName: sourceInspection?.annotationName ?? tmpInspection?.annotationName,
    libraryName: sourceInspection?.libraryName ?? tmpInspection?.libraryName,
    hasAnnotationWal: sourceInspection?.hasAnnotationWal,
    hasLibraryWal: sourceInspection?.hasLibraryWal
  };
}
