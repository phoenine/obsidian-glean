/**
 * TauriView 本地书库只读访问服务（桌面端自动探测 + 手动选目录 / 多选 JSON 兜底）：
 * - Windows 默认路径：%APPDATA%\com.tauriview.reader\books（兼容回退 %APPDATA%\TauriView\books）
 * - 只读读取 library.json、*.annotations.json、*.bookmarks.json（仅统计跳过书签数），绝不写入原目录
 * - Node 内置模块延迟加载，确保移动端加载安全；全部文件系统访问可注入单测
 */
import type { ImportParseResult } from "../utils/import-types";
import { buildTauriViewErrorResult, parseTauriViewDataset } from "../utils/tauriview-import";
import { loadNodeModule } from "./apple-books-reader";

export interface TauriViewAccessFs {
  exists(targetPath: string): Promise<boolean>;
  readdir(dirPath: string): Promise<string[]>;
  readTextFile(filePath: string): Promise<string>;
  statMtimeMs?(filePath: string): Promise<number | null>;
}

export interface TauriViewAccessStatus {
  supported: boolean;
  ready: boolean;
  resolvedDir: string;
  libraryExists: boolean;
  annotationFileCount: number;
  lastModifiedText?: string;
  detail: string;
}

export interface SelectedTauriViewFile {
  name: string;
  text: () => Promise<string>;
}

function joinFsPath(dir: string, name: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  const trimmed = dir.replace(/[\\/]+$/g, "");
  return `${trimmed}${sep}${name}`;
}

function baseFsName(targetPath: string): string {
  const trimmed = targetPath.replace(/[\\/]+$/g, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? trimmed;
}

export function createNodeTauriViewAccessFs(): TauriViewAccessFs {
  const getFs = () => loadNodeModule<typeof import("fs")>("fs").promises;
  return {
    async exists(targetPath: string): Promise<boolean> {
      try {
        await getFs().access(targetPath);
        return true;
      } catch {
        return false;
      }
    },
    async readdir(dirPath: string): Promise<string[]> {
      return getFs().readdir(dirPath) as unknown as Promise<string[]>;
    },
    async readTextFile(filePath: string): Promise<string> {
      return getFs().readFile(filePath, "utf8");
    },
    async statMtimeMs(filePath: string): Promise<number | null> {
      try {
        const stat = await getFs().stat(filePath);
        return Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null;
      } catch {
        return null;
      }
    }
  };
}

/** 推导本机 TauriView books 目录候选列表（优先 com.tauriview.reader）。 */
export function resolveDefaultTauriViewDirs(): string[] {
  try {
    const osMod = loadNodeModule<typeof import("os")>("os");
    const pathMod = loadNodeModule<typeof import("path")>("path");
    const proc = typeof process !== "undefined" ? process : undefined;
    const platform = proc?.platform ?? "win32";
    const env = proc?.env ?? {};
    const home = osMod.homedir();
    if (platform === "win32") {
      const appData = env.APPDATA || pathMod.join(home, "AppData", "Roaming");
      return [
        pathMod.join(appData, "com.tauriview.reader", "books"),
        pathMod.join(appData, "TauriView", "books")
      ];
    }
    if (platform === "darwin") {
      return [
        pathMod.join(home, "Library", "Application Support", "com.tauriview.reader", "books"),
        pathMod.join(home, "Library", "Application Support", "TauriView", "books")
      ];
    }
    const xdg = env.XDG_DATA_HOME || pathMod.join(home, ".local", "share");
    return [
      pathMod.join(xdg, "com.tauriview.reader", "books"),
      pathMod.join(xdg, "TauriView", "books")
    ];
  } catch {
    return [];
  }
}

function formatMtimeLocal(ms: number | null | undefined): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return undefined;
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function extractAnnotationBookId(fileName: string): string | null {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const match = /^(.+)\.annotations\.json$/i.exec(base);
  return match?.[1]?.trim() || null;
}

export function isLibraryJsonFile(fileName: string): boolean {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return base.toLowerCase() === "library.json";
}

export function isBookmarksJsonFile(fileName: string): boolean {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return /\.bookmarks\.json$/i.test(base);
}

/** 探测 TauriView 书库目录状态（只读，不修改原目录）。 */
export async function inspectTauriViewStatus(options: {
  fs: TauriViewAccessFs;
  candidateDirs: readonly string[];
  supported?: boolean;
}): Promise<TauriViewAccessStatus> {
  if (options.supported === false) {
    return {
      supported: false,
      ready: false,
      resolvedDir: options.candidateDirs[0] ?? "",
      libraryExists: false,
      annotationFileCount: 0,
      detail: "当前平台不支持自动探测本机路径，请使用「手动选择目录 / JSON 文件」导入。"
    };
  }
  const dirs = options.candidateDirs.filter(Boolean);
  for (const dir of dirs) {
    try {
      if (!(await options.fs.exists(dir))) continue;
      const entries = await options.fs.readdir(dir);
      const libraryFile = entries.find((name) => isLibraryJsonFile(name));
      const annFiles = entries.filter((name) => extractAnnotationBookId(name) !== null);
      if (libraryFile) {
        const libPath = joinFsPath(dir, libraryFile);
        const mtime = options.fs.statMtimeMs ? await options.fs.statMtimeMs(libPath) : null;
        return {
          supported: true,
          ready: true,
          resolvedDir: dir,
          libraryExists: true,
          annotationFileCount: annFiles.length,
          lastModifiedText: formatMtimeLocal(mtime),
          detail: `已检测到 library.json 与 ${annFiles.length} 个标注文件`
        };
      }
    } catch {
      // 继续尝试下一个候选目录
    }
  }
  const primary = dirs[0] ?? "";
  return {
    supported: true,
    ready: false,
    resolvedDir: primary,
    libraryExists: false,
    annotationFileCount: 0,
    detail: primary
      ? `未在默认路径（${primary}）找到 library.json，可手动选择 TauriView 的 books 目录或 JSON 文件。`
      : "未检测到本机 TauriView 书库目录，请手动选择目录或 JSON 文件。"
  };
}

/** 只读扫描整个 TauriView books 目录并解析为 ImportParseResult。 */
export async function readTauriViewDirectory(options: {
  fs: TauriViewAccessFs;
  dirPath: string;
  now?: Date;
}): Promise<ImportParseResult> {
  const dir = options.dirPath.trim();
  const label = baseFsName(dir) || "TauriView books";
  if (!dir) {
    return buildTauriViewErrorResult({
      fileName: "TauriView",
      checks: [{ status: "error", title: "目录路径为空", desc: "请指定有效的 TauriView books 目录。" }],
      validationError: "未指定 TauriView 书库目录"
    });
  }
  try {
    if (!(await options.fs.exists(dir))) {
      return buildTauriViewErrorResult({
        fileName: label,
        fileMeta: dir,
        checks: [
          {
            status: "error",
            title: "TauriView 书库目录不存在",
            desc: `路径 ${dir} 不存在，请确认已安装并运行过 TauriView，或改用「手动选择目录 / JSON 文件」。`
          }
        ],
        validationError: `目录不存在：${dir}`
      });
    }
    const entries = await options.fs.readdir(dir);
    const libraryName = entries.find((name) => isLibraryJsonFile(name));
    const libraryJsonText = libraryName ? await options.fs.readTextFile(joinFsPath(dir, libraryName)) : null;

    const annotationFiles: Record<string, string> = {};
    let bookmarkCount = 0;

    for (const name of entries) {
      const bookId = extractAnnotationBookId(name);
      if (bookId) {
        annotationFiles[bookId] = await options.fs.readTextFile(joinFsPath(dir, name));
        continue;
      }
      if (isBookmarksJsonFile(name)) {
        try {
          const text = await options.fs.readTextFile(joinFsPath(dir, name));
          const parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
          if (Array.isArray(parsed)) bookmarkCount += parsed.length;
        } catch {
          // 忽略损坏书签文件
        }
      }
    }

    return parseTauriViewDataset(
      {
        fileName: `TauriView (${label})`,
        fileMeta: dir,
        libraryJsonText,
        annotationFiles,
        bookmarkCount
      },
      { now: options.now }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return buildTauriViewErrorResult({
      fileName: label,
      fileMeta: dir,
      checks: [
        {
          status: "error",
          title: "读取 TauriView 目录失败",
          desc: message
        }
      ],
      validationError: `无法读取目录 ${dir}：${message}`
    });
  }
}

/** 读取用户在文件/目录选择器中手动挑选的 TauriView JSON 文件集合（跨平台无需 Node FS）。 */
export async function readTauriViewSelectedFiles(
  files: readonly SelectedTauriViewFile[],
  options: { now?: Date } = {}
): Promise<ImportParseResult> {
  if (files.length === 0) {
    return buildTauriViewErrorResult({
      fileName: "TauriView",
      checks: [{ status: "error", title: "未选择任何文件", desc: "请选择 TauriView 的 books 目录，或同时选中 library.json 与 *.annotations.json。" }],
      validationError: "未选择文件"
    });
  }
  let libraryJsonText: string | null = null;
  const annotationFiles: Record<string, string> = {};
  let bookmarkCount = 0;

  for (const file of files) {
    if (isLibraryJsonFile(file.name)) {
      libraryJsonText = await file.text();
      continue;
    }
    const bookId = extractAnnotationBookId(file.name);
    if (bookId) {
      annotationFiles[bookId] = await file.text();
      continue;
    }
    if (isBookmarksJsonFile(file.name)) {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
        if (Array.isArray(parsed)) bookmarkCount += parsed.length;
      } catch {
        // 忽略损坏书签文件
      }
    }
  }

  const annCount = Object.keys(annotationFiles).length;
  return parseTauriViewDataset(
    {
      fileName: `TauriView 手动选择（${annCount} 个标注文件）`,
      fileMeta: `已选 ${files.length} 个文件 · 含 ${annCount} 个标注文件`,
      libraryJsonText,
      annotationFiles,
      bookmarkCount
    },
    { now: options.now }
  );
}
