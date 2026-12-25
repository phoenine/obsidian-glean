/**
 * Obsidian API 的最小 mock（仅覆盖插件服务用到的部分），
 * 供 node 集成测试使用。通过 esbuild alias 把 "obsidian" 指到这里。
 */

export class Notice {
  message: string;
  constructor(message: string) {
    this.message = message;
    console.log(`[Notice] ${message}`);
  }
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
}

/** Obsidian Platform 的最小 mock。 */
export const Platform = {
  isDesktop: true,
  isMobile: false,
  isDesktopApp: true,
  isMobileApp: false,
  isIosApp: false,
  isAndroidApp: false,
  isPhone: false,
  isTablet: false,
  isMacOS: process.platform === "darwin",
  isWin: process.platform === "win32",
  isLinux: process.platform === "linux",
  isSafari: false
};

export class TFile {
  path: string;
  basename: string;
  extension: string;
  name: string;

  constructor(path: string, basename: string, extension: string, name: string) {
    this.path = path;
    this.basename = basename;
    this.extension = extension;
    this.name = name;
  }
}

export class TFolder {
  path: string;
  name: string;

  constructor(path: string) {
    this.path = path;
    this.name = path.split("/").pop() ?? path;
  }
}

class MemoryVault {
  files = new Map<string, TFile>();
  contents = new Map<string, string>();
  adapter: MemoryAdapter;
  configDir = ".obsidian";

  constructor(initial: Record<string, string>) {
    this.adapter = new MemoryAdapter();
    for (const [path, content] of Object.entries(initial)) {
      this.addFile(path, content);
    }
  }

  addFile(path: string, content: string): TFile {
    const name = path.split("/").pop() ?? path;
    const basename = name.replace(/\.md$/, "");
    const extension = name.endsWith(".md") ? "md" : "";
    const file = new TFile(path, basename, extension, name);
    this.files.set(path, file);
    this.contents.set(path, content);
    return file;
  }

  getFiles(): TFile[] {
    return [...this.files.values()];
  }

  getAbstractFileByPath(path: string): TFile | TFolder | null {
    const file = this.files.get(path);
    if (file) return file;
    return null;
  }

  async create(path: string, content: string): Promise<TFile> {
    return this.addFile(path, content);
  }

  async read(file: TFile): Promise<string> {
    return this.contents.get(file.path) ?? "";
  }

  async process(file: TFile, fn: (data: string) => string): Promise<void> {
    const data = await this.read(file);
    this.contents.set(file.path, fn(data));
  }

  removeFile(path: string): void {
    this.files.delete(path);
    this.contents.delete(path);
  }
}

/** 仅覆盖插件账本持久化用到的 DataAdapter 子集（内存实现）。 */
export class MemoryAdapter {
  files = new Map<string, string>();
  dirs = new Set<string>();
  /** 测试可注入写失败（模拟磁盘错误）。 */
  failWrites = false;

  async exists(path: string): Promise<boolean> {
    const normalized = normalizePath(path);
    return this.files.has(normalized) || this.dirs.has(normalized);
  }

  async read(path: string): Promise<string> {
    const normalized = normalizePath(path);
    if (!this.files.has(normalized)) throw new Error(`File not found: ${path}`);
    return this.files.get(normalized) ?? "";
  }

  async write(path: string, data: string): Promise<void> {
    if (this.failWrites) throw new Error("EACCES: permission denied");
    this.files.set(normalizePath(path), data);
  }

  async mkdir(path: string): Promise<void> {
    this.dirs.add(normalizePath(path));
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const from = normalizePath(oldPath);
    const to = normalizePath(newPath);
    if (!this.files.has(from)) throw new Error(`File not found: ${oldPath}`);
    const data = this.files.get(from) ?? "";
    this.files.delete(from);
    this.files.set(to, data);
  }

  async remove(path: string): Promise<void> {
    const normalized = normalizePath(path);
    this.files.delete(normalized);
    this.dirs.delete(normalized);
  }
}

class MetadataCache {
  private vault: MemoryVault;

  constructor(vault: MemoryVault) {
    this.vault = vault;
  }

  getFileCache(file: TFile): { frontmatter?: Record<string, unknown> } | null {
    const content = this.vault.contents.get(file.path);
    if (!content) return null;
    return { frontmatter: parseFrontmatter(content) };
  }
}

/** Obsidian FileManager.trashFile 的最小 mock：记录并移除文件，模拟遵循删除设置。 */
export class FileManager {
  trashedPaths: string[] = [];

  constructor(private vault: MemoryVault) {}

  async trashFile(file: TFile): Promise<void> {
    this.trashedPaths.push(file.path);
    this.vault.removeFile(file.path);
  }
}

export class App {
  vault: MemoryVault;
  metadataCache: MetadataCache;
  fileManager: FileManager;

  constructor(files: Record<string, string>) {
    this.vault = new MemoryVault(files);
    this.metadataCache = new MetadataCache(this.vault);
    this.fileManager = new FileManager(this.vault);
  }
}

/** 解析插件自身序列化格式的 frontmatter（够用即可，不需要完整 YAML）。 */
function parseFrontmatter(content: string): Record<string, unknown> {
  const lines = content.split("\n");
  if (lines.length === 0 || lines[0].trim() !== "---") return {};
  const result: Record<string, unknown> = {};
  let currentKey: string | null = null;
  const currentList: string[] = [];
  let inList = false;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "---") break;
    if (/^\s+- /.test(line)) {
      if (!inList && currentKey !== null) {
        result[currentKey] = currentList;
        currentList.length = 0;
      }
      inList = true;
      currentList.push(parseScalar(line.trim().slice(2)));
      continue;
    }
    const match = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    if (inList && currentKey !== null) {
      result[currentKey] = [...currentList];
      currentList.length = 0;
      inList = false;
    }
    currentKey = match[1];
    const raw = match[2].trim();
    if (raw === "") {
      result[currentKey] = undefined;
    } else {
      result[currentKey] = parseScalar(raw);
    }
  }
  if (inList && currentKey !== null) {
    result[currentKey] = [...currentList];
  }
  return result;
}

function parseScalar(raw: string): string | number | boolean {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    return JSON.parse(raw);
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  const num = Number(raw);
  if (raw.trim() !== "" && Number.isFinite(num) && /^-?\d+(\.\d+)?$/.test(raw)) {
    return num;
  }
  return raw;
}
