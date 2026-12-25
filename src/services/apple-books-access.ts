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
    readdir: async (dir) => getFs().readdir(dir) as unknown as Promise<string[]>,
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
          if (code === "ENOENT") reject(error);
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
  throw new Error("无法打开系统设置。请手动打开「系统设置 → 隐私与安全性 → 完全磁盘访问权限」授权 Obsidian。");
}

/* ============================ 错误结果 ============================ */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const PERMISSION_GUIDE =
  "1）点击「打开系统设置配置权限」：macOS 27.3+ 优先在系统设置中仅授权 Apple Books 受保护文件夹 / App；若系统未对 Obsidian 提供该选项，请在「隐私与安全性 → 完全磁盘访问权限」中开启/添加 Obsidian。2）授权后可能需要重启 Obsidian。3）回来后点击「重新检测/刷新权限」再读取。也可用下方「复制命令」在 Terminal 手动复制到 /tmp/zhaizhai-apple-books 后读取。";

export function buildApplePermissionErrorResult(detail?: string, booksRunning = false): ImportParseResult {
  const checks: ImportCheck[] = [
    {
      status: "error",
      title: "权限未授予：无法读取 Apple Books 数据",
      desc: `${detail ? `系统拒绝访问：${detail}。` : "系统拒绝访问 Apple Books 受保护目录。"}${PERMISSION_GUIDE}`
    },
    {
      status: "warn",
      title: "自动结束进程：关闭（不会自动杀进程）",
      desc: booksRunning
        ? "检测到 Apple Books 正在运行：建议先按 ⌘Q 完全退出后再读取或重试；插件不会自动结束 Apple Books 进程。"
        : "若授权时 Apple Books 正在运行，请先按 ⌘Q 完全退出后再重试（插件不会自动结束进程）。"
    }
  ];
  const result = buildAppleErrorResult({
    fileName: "Apple Books 原库（自动读取）",
    checks,
    validationError:
      "权限未授予：请在系统设置中允许 Obsidian 读取 Apple Books 数据（Apple Books 受保护文件夹 / App 授权，或「完全磁盘访问权限」中的 Obsidian），重启 Obsidian 后点击「重新检测/刷新权限」并重试。"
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
      title: "未找到 Apple Books 数据",
      desc: detail
        || `已检查 ${annotationDir ?? `~/${APPLE_DOCUMENTS_RELATIVE}/${APPLE_ANNOTATION_SUBDIR}`} 与 ${libraryDir ?? `~/${APPLE_DOCUMENTS_RELATIVE}/${APPLE_LIBRARY_SUBDIR}`}，未发现 AEAnnotation*.sqlite 与 BKLibrary*.sqlite。请确认本机 Apple Books 已打开过书籍并有本地划线/笔记，或改用下方手动复制命令 / 手动选择副本。`
    },
    {
      status: "warn",
      title: "替代读取方式",
      desc: "可点击下方「复制命令」在 Terminal 把数据库复制到 /tmp/zhaizhai-apple-books 后点击「读取 /tmp 中的数据库副本」，或展开「手动选择其他路径的副本文件 / 文件夹」选择已有副本。"
    }
  ];
  const result = buildAppleErrorResult({
    fileName: "Apple Books 原库（自动读取）",
    checks,
    validationError:
      "未找到 Apple Books 数据：请确认本机 Apple Books 有本地划线/笔记，或改用下方手动复制命令 / 手动选择副本读取。"
  });
  result.appleAccessError = "missing";
  return result;
}

function buildAppleTmpMissingResult(tmpCopyDir: string, missingNames?: string[], detail?: string): ImportParseResult {
  const missingText = missingNames && missingNames.length > 0 ? `缺少 ${missingNames.join(" 与 ")}` : "";
  const desc = detail
    || (missingText
      ? `已检查 ${tmpCopyDir}/，找到的副本不完整：${missingText}。请先按 ⌘Q 退出 Apple Books，运行上方复制命令（含 -wal/-shm）后重试。`
      : `未找到 ${tmpCopyDir}/ 目录或其中没有 AEAnnotation*.sqlite / BKLibrary*.sqlite。请先按 ⌘Q 退出 Apple Books，复制并运行上方命令后重试。`);
  const result = buildAppleErrorResult({
    fileName: `${tmpCopyDir}/`,
    checks: [
      { status: "error", title: "未找到 /tmp 中的数据库副本", desc },
      {
        status: "warn",
        title: "手动复制命令提示",
        desc: "先按 ⌘Q 完全退出 Apple Books，点击上方「复制命令」并在 Terminal 运行；若 Terminal 无权限，请在系统设置授权 Terminal，或改用自动读取 / 手动选择文件。"
      }
    ],
    validationError: `未找到 ${tmpCopyDir}/ 中的有效数据库副本${missingNames && missingNames.length > 0 ? `（${missingText}）` : ""}，请先退出 Apple Books 并运行手动复制命令后重试。`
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
  return check.title.includes("副本校验")
    || check.title.includes("读取标注库失败")
    || check.title.includes("读取书目库失败");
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
        validationError: `检测到 Apple Books 仍在运行：请先按 ⌘Q 完全退出 Apple Books 后重试（已复制 -wal/-shm 到临时副本，但 quick_check 失败）。${result.validationError}`,
        checks: [
          {
            status: "error",
            title: "检测到 Apple Books 正在运行",
            desc: "临时副本已包含 -wal/-shm，但 quick_check 失败。请先按 ⌘Q 完全退出 Apple Books，再点击重试；不会自动结束进程。"
          },
          ...result.checks
        ],
        appleAccessError: "books-running"
      };
    }
    if (quickFailed) {
      return {
        ...result,
        validationError: `${result.validationError}（若 Apple Books 仍在运行，请先按 ⌘Q 完全退出 Apple Books 后重试。）`,
        checks: [
          {
            status: "warn",
            title: "quick_check 失败：请退出 Apple Books 后重试",
            desc: "请先按 ⌘Q 完全退出 Apple Books，重新复制数据库（含 -wal/-shm）后再读取。"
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
    desc: `已将 ${context.annotationName} 与 ${context.libraryName}${copiedWal.length > 0 ? ` 及 ${copiedWal.join("、")}` : ""} 复制到系统临时目录只读校验并解析；原库未写入，临时副本用后清理。`
  };
  const checks: ImportCheck[] = [successCheck];
  if (context.booksRunning) {
    checks.push({
      status: "warn",
      title: "检测到 Apple Books 正在运行",
      desc: "已将 -wal/-shm 一并复制到临时副本并只读校验；仍建议先按 ⌘Q 完全退出 Apple Books 后重新读取，确保包含最近写入的划线（不会自动结束进程）。"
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
      const detail = `未找到 Apple Books 数据目录：已检查 ${annotationDir} 与 ${libraryDir}。请确认本机安装并打开过 Apple Books，或改用下方手动复制命令 / 手动选择副本。`;
      return buildAppleMissingErrorResult(detail, annotationDir, libraryDir);
    }
    const detail = [annotationRead, libraryRead]
      .filter((entry) => entry.errorKind)
      .map((entry) => `${entry.errorKind}: ${entry.message ?? ""}`)
      .join("；");
    const errorResult = buildAppleErrorResult({
      fileName: "Apple Books 原库（自动读取）",
      checks: [
        { status: "error", title: "读取 Apple Books 数据目录失败", desc: detail },
        { status: "warn", title: "排查建议", desc: "请先退出 Apple Books 后重试；若仍失败，可改用下方手动复制命令或手动选择副本。" }
      ],
      validationError: `读取 Apple Books 数据目录失败：${detail}`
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
      `未发现完整的 Apple Books 数据库：已检查 ${annotationDir} 与 ${libraryDir}，缺少 ${inspection.missing.join(" 与 ") || "AEAnnotation*.sqlite / BKLibrary*.sqlite"}。请确认 Apple Books 有本地书籍与划线后再试，或改用下方手动复制命令 / 手动选择副本。`,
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
      successTitle: "已自动读取 Apple Books 数据（只读临时副本）"
    });
  } catch (error) {
    const message = errorMessage(error);
    const kind = classifyAppleAccessError(message);
    if (kind === "permission") return buildApplePermissionErrorResult(message, booksRunning);
    if (kind === "missing") {
      return buildAppleMissingErrorResult(
        `读取 Apple Books 数据失败：${message}。请确认 Apple Books 数据存在且已退出 Apple Books 后重试。`,
        annotationDir,
        libraryDir
      );
    }
    const checks: ImportCheck[] = [
      { status: "error", title: "自动读取 Apple Books 数据失败", desc: message },
      {
        status: "warn",
        title: booksRunning ? "检测到 Apple Books 正在运行" : "排查建议",
        desc: booksRunning
          ? "请先按 ⌘Q 完全退出 Apple Books 后重试（不会自动结束进程）；也可使用下方手动复制命令或手动选择副本。"
          : "可先退出 Apple Books 后重试，或使用下方手动复制命令 / 手动选择副本。"
      }
    ];
    const result = buildAppleErrorResult({
      fileName: "Apple Books 原库（自动读取）",
      checks,
      validationError: `自动读取 Apple Books 数据失败：${message}${booksRunning ? "（检测到 Apple Books 正在运行，建议 ⌘Q 退出后重试）" : ""}`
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
        { status: "error", title: "读取 /tmp 副本目录失败", desc: dirRead.message || dirRead.errorKind },
        { status: "warn", title: "排查建议", desc: "请确认 /tmp/zhaizhai-apple-books 可读，或改用自动读取 / 手动选择副本。" }
      ],
      validationError: `读取 /tmp 副本目录失败：${dirRead.message || dirRead.errorKind}`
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
      successTitle: "已读取 /tmp 中的手动副本（只读）"
    });
  } catch (error) {
    const message = errorMessage(error);
    const kind = classifyAppleAccessError(message);
    if (kind === "permission") return buildApplePermissionErrorResult(message, booksRunning);
    if (kind === "missing") return buildAppleTmpMissingResult(input.tmpCopyDir, undefined, `读取 /tmp 副本失败：${message}`);
    const checks: ImportCheck[] = [
      { status: "error", title: "读取 /tmp 副本失败", desc: message },
      {
        status: "warn",
        title: booksRunning ? "检测到 Apple Books 正在运行" : "排查建议",
        desc: booksRunning
          ? "请先按 ⌘Q 完全退出 Apple Books，重新运行复制命令后再读取（不会自动结束进程）。"
          : "请退出 Apple Books 后重新运行复制命令，或展开手动选择副本。"
      }
    ];
    const result = buildAppleErrorResult({
      fileName: `${input.tmpCopyDir}/`,
      checks,
      validationError: `读取 /tmp 副本失败：${message}${booksRunning ? "（检测到 Apple Books 正在运行，建议 ⌘Q 退出后重试）" : ""}`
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
    sourceDetail = "权限未授予：系统拒绝读取 Apple Books 数据目录，请打开系统设置配置权限后重启 Obsidian 并刷新检测。";
  } else if (annotationRead.errorKind || libraryRead.errorKind) {
    const onlyMissing = [annotationRead.errorKind, libraryRead.errorKind].every((kind) => !kind || kind === "missing");
    if (onlyMissing) {
      sourceStatus = "missing";
      sourceDetail = `未找到 Apple Books 数据（已检查 ${annotationDir} 与 ${libraryDir}）；请确认本机 Apple Books 有本地划线/笔记，或改用 /tmp 手动副本。`;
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
      sourceDetail = `已发现 ${inspection.annotationName} 与 ${inspection.libraryName}${walParts.length > 0 ? `（含 ${walParts.join("、")}）` : "（未检测到 -wal/-shm，建议先退出 Apple Books 后重新读取）"}。`;
    } else {
      sourceStatus = "missing";
      sourceDetail = `未发现完整数据库：缺少 ${inspection.missing.join(" 与 ") || "AEAnnotation*.sqlite / BKLibrary*.sqlite"}；请确认 Apple Books 数据存在，或改用 /tmp 手动副本。`;
    }
  }

  let tmpCopyReady = false;
  let tmpCopyDetail = "";
  let tmpInspection: AppleCopyDirInspection | null = null;
  const tmpRead = await readDirResult(input.fs, input.tmpCopyDir);
  if (tmpRead.errorKind === "permission") {
    tmpCopyDetail = "无法读取 /tmp 副本目录（权限被拒）。";
  } else if (tmpRead.errorKind === "missing") {
    tmpCopyDetail = `尚未在 ${input.tmpCopyDir}/ 发现副本；请先退出 Apple Books 并运行手动复制命令。`;
  } else if (tmpRead.errorKind) {
    tmpCopyDetail = `检测 /tmp 副本目录失败：${tmpRead.message || tmpRead.errorKind}`;
  } else {
    const tmpInspectionResult = inspectAppleCopyDirectory(input.tmpCopyDir, tmpRead.names);
    if (tmpInspectionResult.complete) {
      tmpInspection = tmpInspectionResult;
      tmpCopyReady = true;
      tmpCopyDetail = `已发现 ${tmpInspectionResult.annotationName} 与 ${tmpInspectionResult.libraryName}${tmpInspectionResult.hasAnnotationWal || tmpInspectionResult.hasLibraryWal ? "（含 -wal/-shm）" : ""}，可直接点击「读取 /tmp 中的数据库副本」。`;
    } else {
      tmpCopyDetail = `未在 ${input.tmpCopyDir}/ 发现完整副本：缺少 ${tmpInspectionResult.missing.join(" 与 ")}。`;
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
