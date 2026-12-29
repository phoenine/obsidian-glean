/**
 * Obsidian API 的最小 mock（仅覆盖插件服务用到的部分），
 * 供 node 集成测试使用。通过 esbuild alias 把 "obsidian" 指到这里。
 */
import { isMap, isScalar, parseDocument } from "yaml";
import { MockDocument, MockElement } from "./dom-mock.ts";

const globalWithWindow = globalThis as unknown as { window?: unknown };
if (!globalWithWindow.window) {
  globalWithWindow.window = {
    setTimeout: (handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) =>
      globalThis.setTimeout(handler, timeout, ...args),
    clearTimeout: (id: unknown) => globalThis.clearTimeout(id as ReturnType<typeof globalThis.setTimeout>),
    requestAnimationFrame: (handler: (time: number) => void) => {
      handler(0);
      return 0;
    },
    cancelAnimationFrame: () => undefined
  };
}

export class Notice {
  message: string;
  static messages: string[] = [];

  constructor(message: string) {
    this.message = message;
    Notice.messages.push(message);
    console.log(`[Notice] ${message}`);
  }
}

let mockLanguage: string | null = "zh";

/** Obsidian getLanguage() mock：默认返回 "zh"，测试可通过 setMockLanguage 切换。 */
export function getLanguage(): string {
  return mockLanguage ?? "";
}

/** 测试辅助：设置/清空 mock 语言（传 null / "" 模拟 getLanguage 不可用或空值）。 */
export function setMockLanguage(language: string | null | undefined): void {
  mockLanguage = language ?? "";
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

/** 轻量事件源：返回带 off() 的 EventRef 形态，供 Component.registerEvent 清理校验。 */
class MockEvents {
  private handlers = new Map<string, Set<(...args: unknown[]) => void>>();

  on(name: string, callback: (...args: unknown[]) => void): { off(): void } {
    let set = this.handlers.get(name);
    if (!set) {
      set = new Set();
      this.handlers.set(name, set);
    }
    set.add(callback);
    let active = true;
    return {
      off: () => {
        if (!active) return;
        active = false;
        const target = this.handlers.get(name);
        target?.delete(callback);
        if (target && target.size === 0) this.handlers.delete(name);
      }
    };
  }

  trigger(name: string, ...args: unknown[]): void {
    const set = this.handlers.get(name);
    if (!set) return;
    for (const callback of [...set]) callback(...args);
  }

  listenerCount(name?: string): number {
    if (name !== undefined) return this.handlers.get(name)?.size ?? 0;
    let total = 0;
    for (const set of this.handlers.values()) total += set.size;
    return total;
  }
}

export class Component {
  private _loaded = false;
  private _children: Component[] = [];
  private _events: Array<{ off(): void }> = [];

  load(): void {
    if (this._loaded) return;
    this._loaded = true;
    this.onload();
  }

  onload(): void {}

  unload(): void {
    if (!this._loaded) return;
    this._loaded = false;
    this.onunload();
    for (const child of this._children.splice(0)) child.unload();
    for (const ref of this._events.splice(0)) {
      try {
        ref.off();
      } catch {
        // 忽略清理异常
      }
    }
  }

  onunload(): void {}

  addChild<T extends Component>(child: T): T {
    this._children.push(child);
    if (this._loaded) child.load();
    return child;
  }

  removeChild<T extends Component>(child: T): T {
    const index = this._children.indexOf(child);
    if (index >= 0) this._children.splice(index, 1);
    child.unload();
    return child;
  }

  registerEvent(eventRef: { off(): void }): void {
    this._events.push(eventRef);
  }

  isLoaded(): boolean {
    return this._loaded;
  }
}

export class MarkdownRenderChild extends Component {
  containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    super();
    this.containerEl = containerEl;
  }
}

class MemoryVault {
  files = new Map<string, TFile>();
  contents = new Map<string, string>();
  folders = new Set<string>();
  adapter: MemoryAdapter;
  configDir = ".obsidian";
  private events = new MockEvents();

  constructor(initial: Record<string, string>) {
    this.adapter = new MemoryAdapter();
    for (const [path, content] of Object.entries(initial)) {
      this.addFile(path, content);
    }
  }

  addFile(path: string, content: string): TFile {
    path = normalizePath(path);
    this.recordParentFolders(path);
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

  getMarkdownFiles(): TFile[] {
    return [...this.files.values()].filter((file) => file.extension === "md");
  }

  on(name: string, callback: (...args: unknown[]) => void): { off(): void } {
    return this.events.on(name, callback);
  }

  triggerEvent(name: string, ...args: unknown[]): void {
    this.events.trigger(name, ...args);
  }

  listenerCount(name?: string): number {
    return this.events.listenerCount(name);
  }

  getAbstractFileByPath(path: string): TFile | TFolder | null {
    const normalized = normalizePath(path);
    const file = this.files.get(normalized);
    if (file) return file;
    if (this.folders.has(normalized)) return new TFolder(normalized);
    return null;
  }

  async create(path: string, content: string): Promise<TFile> {
    return this.addFile(path, content);
  }

  async createFolder(path: string): Promise<TFolder> {
    const normalized = normalizePath(path);
    if (!normalized) throw new Error("Folder path cannot be empty");
    if (this.files.has(normalized) || this.folders.has(normalized)) {
      throw new Error(`Folder already exists: ${normalized}`);
    }
    const conflict = this.files.get(normalized);
    if (conflict) throw new Error(`Path is already a file: ${normalized}`);
    const segments = normalized.split("/");
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      if (this.files.has(current)) throw new Error(`Path is already a file: ${current}`);
      this.folders.add(current);
    }
    return new TFolder(normalized);
  }

  async read(file: TFile): Promise<string> {
    return this.contents.get(file.path) ?? "";
  }

  async process(file: TFile, fn: (data: string) => string): Promise<void> {
    const data = await this.read(file);
    this.contents.set(file.path, fn(data));
  }

  removeFile(path: string): void {
    const normalized = normalizePath(path);
    this.files.delete(normalized);
    this.contents.delete(normalized);
  }

  private recordParentFolders(path: string): void {
    const segments = normalizePath(path).split("/");
    let current = "";
    for (let i = 0; i < segments.length - 1; i += 1) {
      current = current ? `${current}/${segments[i]}` : segments[i];
      if (current) this.folders.add(current);
    }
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
  private events = new MockEvents();

  constructor(vault: MemoryVault) {
    this.vault = vault;
  }

  getFileCache(file: TFile): { frontmatter?: Record<string, unknown> } | null {
    const content = this.vault.contents.get(file.path);
    if (!content) return null;
    return { frontmatter: parseFrontmatter(content) };
  }

  on(name: string, callback: (...args: unknown[]) => void): { off(): void } {
    return this.events.on(name, callback);
  }

  triggerEvent(name: string, ...args: unknown[]): void {
    this.events.trigger(name, ...args);
  }

  listenerCount(name?: string): number {
    return this.events.listenerCount(name);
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

class MockWorkspace {
  layoutReady = true;
  openedLinks: Array<{ linktext: string; sourcePath: string; newLeaf: boolean }> = [];
  rootSplit: unknown = {};
  private events = new MockEvents();
  private layoutReadyCallbacks: Array<() => void> = [];

  on(name: string, callback: (...args: unknown[]) => void): { off(): void } {
    return this.events.on(name, callback);
  }

  listenerCount(name?: string): number {
    return this.events.listenerCount(name);
  }

  onLayoutReady(callback: () => void): void {
    this.layoutReadyCallbacks.push(callback);
  }

  triggerLayoutReady(): void {
    for (const callback of this.layoutReadyCallbacks.splice(0)) callback();
  }

  getLeavesOfType(): unknown[] {
    return [];
  }

  detachLeavesOfType(): void {}

  getActiveViewOfType(): null {
    return null;
  }

  getActiveFile(): null {
    return null;
  }

  getLeaf(): unknown {
    return {};
  }

  revealLeaf(): Promise<void> {
    return Promise.resolve();
  }

  setActiveLeaf(): void {}

  openLinkText(linktext: string, sourcePath: string, newLeaf = false): Promise<void> {
    this.openedLinks.push({ linktext, sourcePath, newLeaf });
    return Promise.resolve();
  }
}

export class App {
  vault: MemoryVault;
  metadataCache: MetadataCache;
  fileManager: FileManager;
  workspace: MockWorkspace;

  constructor(files: Record<string, string>) {
    this.vault = new MemoryVault(files);
    this.metadataCache = new MetadataCache(this.vault);
    this.fileManager = new FileManager(this.vault);
    this.workspace = new MockWorkspace();
  }
}

function asMockElement(element: unknown): MockElement {
  return element as MockElement;
}

/** 设置页 Tab 最小 mock：为每个 Tab 提供独立的 mock document / containerEl。 */
export class PluginSettingTab {
  app: unknown;
  plugin: unknown;
  containerEl: HTMLElement;
  private mockDocument: MockDocument;

  constructor(app?: unknown, plugin?: unknown) {
    this.app = app;
    this.plugin = plugin;
    this.mockDocument = new MockDocument();
    const container = this.mockDocument.createElement("div");
    this.mockDocument.body.appendChild(container);
    this.containerEl = container as unknown as HTMLElement;
  }

  display(): void {}
  hide(): void {}
}

/** 设置页 mock 文档（测试读取 popover / 监听器 / 焦点用）。 */
export function getSettingTabDocument(containerEl: unknown): MockDocument {
  return asMockElement(containerEl).ownerDocument;
}

export function getMockElement(element: unknown): MockElement {
  return asMockElement(element);
}

class MockTextComponent {
  inputEl: MockElement;
  private changeCb: ((value: string) => unknown) | null = null;

  constructor(containerEl: unknown, tag: "input" | "textarea" = "input") {
    this.inputEl = asMockElement(containerEl).createEl(tag, tag === "input" ? { type: "text" } : {});
    this.inputEl.addEventListener("input", () => {
      if (this.changeCb) void this.changeCb(this.inputEl.value);
    });
  }

  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    return this;
  }

  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }

  getValue(): string {
    return this.inputEl.value;
  }

  onChange(cb: (value: string) => unknown): this {
    this.changeCb = cb;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.inputEl.disabled = disabled;
    return this;
  }
}

class MockDropdownComponent {
  selectEl: MockElement;
  private changeCb: ((value: string) => unknown) | null = null;

  constructor(containerEl: unknown) {
    this.selectEl = asMockElement(containerEl).createEl("select");
    this.selectEl.addEventListener("change", () => {
      if (this.changeCb) void this.changeCb(this.selectEl.value);
    });
  }

  addOption(value: string, display: string): this {
    const option = this.selectEl.createEl("option", { text: display });
    option.value = value;
    return this;
  }

  setValue(value: string): this {
    this.selectEl.value = value;
    return this;
  }

  getValue(): string {
    return this.selectEl.value;
  }

  onChange(cb: (value: string) => unknown): this {
    this.changeCb = cb;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.selectEl.disabled = disabled;
    return this;
  }
}

class MockToggleComponent {
  toggleEl: MockElement;
  private value = false;
  private disabled = false;
  private changeCb: ((value: boolean) => unknown) | null = null;

  constructor(containerEl: unknown) {
    this.toggleEl = asMockElement(containerEl).createDiv({ cls: "checkbox-container" });
    this.toggleEl.addEventListener("click", () => {
      if (this.disabled) return;
      this.setValue(!this.value);
      if (this.changeCb) void this.changeCb(this.value);
    });
  }

  setValue(on: boolean): this {
    this.value = Boolean(on);
    this.toggleEl.classList.toggle("is-enabled", this.value);
    return this;
  }

  getValue(): boolean {
    return this.value;
  }

  onChange(cb: (value: boolean) => unknown): this {
    this.changeCb = cb;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = Boolean(disabled);
    this.toggleEl.classList.toggle("is-disabled", this.disabled);
    return this;
  }

  setTooltip(tooltip: string): this {
    this.toggleEl.title = tooltip;
    return this;
  }

  onClick(): void {
    this.toggleEl.click();
  }
}

class MockButtonComponent {
  buttonEl: MockElement;
  private clickCb: (() => unknown) | null = null;

  constructor(containerEl: unknown) {
    this.buttonEl = asMockElement(containerEl).createEl("button", { type: "button" });
    this.buttonEl.addEventListener("click", () => {
      if (this.clickCb && !this.buttonEl.disabled) void this.clickCb();
    });
  }

  setButtonText(text: string): this {
    this.buttonEl.textContent = text;
    return this;
  }

  setIcon(icon: string): this {
    setIcon(this.buttonEl as unknown as HTMLElement, icon);
    return this;
  }

  setCta(): this {
    this.buttonEl.addClass("mod-cta");
    return this;
  }

  setWarning(): this {
    this.buttonEl.addClass("mod-warning");
    return this;
  }

  setTooltip(tooltip: string): this {
    this.buttonEl.title = tooltip;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.buttonEl.disabled = Boolean(disabled);
    return this;
  }

  onClick(cb: () => unknown): this {
    this.clickCb = cb;
    return this;
  }
}

export class Setting {
  settingEl: MockElement;
  infoEl: MockElement;
  nameEl: MockElement;
  descEl: MockElement;
  controlEl: MockElement;

  constructor(containerEl: unknown) {
    const container = asMockElement(containerEl);
    this.settingEl = container.createDiv({ cls: "setting-item" });
    this.infoEl = this.settingEl.createDiv({ cls: "setting-item-info" });
    this.nameEl = this.infoEl.createDiv({ cls: "setting-item-name" });
    this.descEl = this.infoEl.createDiv({ cls: "setting-item-description" });
    this.controlEl = this.settingEl.createDiv({ cls: "setting-item-control" });
  }

  setName(name: string): this {
    this.nameEl.textContent = name;
    return this;
  }

  setDesc(desc: string): this {
    this.descEl.textContent = desc;
    return this;
  }

  setClass(cls: string): this {
    this.settingEl.addClass(cls);
    return this;
  }

  setTooltip(tooltip: string): this {
    this.settingEl.title = tooltip;
    return this;
  }

  setHeading(): this {
    this.settingEl.addClass("setting-item-heading");
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.settingEl.classList.toggle("is-disabled", Boolean(disabled));
    for (const child of this.controlEl.children) child.disabled = Boolean(disabled);
    return this;
  }

  addText(cb: (component: MockTextComponent) => unknown): this {
    const component = new MockTextComponent(this.controlEl);
    cb(component);
    return this;
  }

  addTextArea(cb: (component: MockTextComponent) => unknown): this {
    const component = new MockTextComponent(this.controlEl, "textarea");
    cb(component);
    return this;
  }

  addDropdown(cb: (component: MockDropdownComponent) => unknown): this {
    const component = new MockDropdownComponent(this.controlEl);
    cb(component);
    return this;
  }

  addToggle(cb: (component: MockToggleComponent) => unknown): this {
    const component = new MockToggleComponent(this.controlEl);
    cb(component);
    return this;
  }

  addButton(cb: (component: MockButtonComponent) => unknown): this {
    const component = new MockButtonComponent(this.controlEl);
    cb(component);
    return this;
  }
}

/** 弹窗最小 mock：使用测试注入的全局 document（若有），便于通过 DOM 查询/点击按钮。 */
export class Modal {
  app: unknown;
  containerEl: HTMLElement;
  modalEl: HTMLElement;
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  private mockDocument: MockDocument;
  private opened = false;

  constructor(app?: unknown) {
    this.app = app;
    const globalDocument = (globalThis as { document?: unknown }).document;
    this.mockDocument = globalDocument instanceof MockDocument ? globalDocument : new MockDocument();
    const modalEl = this.mockDocument.createElement("div");
    modalEl.addClass("modal");
    const containerEl = modalEl.createDiv({ cls: "modal-container" });
    const titleEl = containerEl.createDiv({ cls: "modal-title" });
    const contentEl = containerEl.createDiv({ cls: "modal-content" });
    this.modalEl = modalEl as unknown as HTMLElement;
    this.containerEl = containerEl as unknown as HTMLElement;
    this.contentEl = contentEl as unknown as HTMLElement;
    this.titleEl = titleEl as unknown as HTMLElement;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.mockDocument.body.appendChild(this.modalEl as unknown as MockElement);
    const result = this.onOpen();
    if (result && typeof (result as Promise<void>).catch === "function") {
      (result as Promise<void>).catch(() => undefined);
    }
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.onClose();
    (this.modalEl as unknown as MockElement).remove();
  }

  isOpen(): boolean {
    return this.opened;
  }

  onOpen(): Promise<void> | void {}

  onClose(): void {}
}

/** Plugin 最小 mock：记录 addCommand / addRibbonIcon 等注册项供测试断言。 */
export class Plugin extends Component {
  app: unknown;
  manifest: { id: string; dir?: string; [key: string]: unknown };
  commands: Array<{ id: string; name?: string; callback?: () => unknown; [key: string]: unknown }> = [];
  ribbons: Array<{ icon: string; title: string; callback: () => unknown; element?: MockElement }> = [];
  settingTabs: unknown[] = [];
  views: Array<{ type: string; factory: unknown }> = [];
  codeBlockProcessors: Array<{ language: string; handler: unknown; sortOrder?: number }> = [];
  private storedData: unknown = null;

  constructor(app?: unknown, manifest?: { id?: string; dir?: string; [key: string]: unknown }) {
    super();
    this.app = app;
    this.manifest = {
      id: manifest?.id ?? "test-plugin",
      dir: manifest?.dir ?? "",
      ...(manifest ?? {})
    };
  }

  async loadData(): Promise<unknown> {
    return this.storedData;
  }

  async saveData(data: unknown): Promise<void> {
    this.storedData = data;
  }

  addCommand(command: { id: string; name?: string; callback?: () => unknown; [key: string]: unknown }): typeof command {
    this.commands.push(command);
    return command;
  }

  removeCommand(commandId: string): void {
    this.commands = this.commands.filter((entry) => entry.id !== commandId);
  }

  addRibbonIcon(icon: string, title: string, callback: () => unknown): HTMLElement {
    const doc = new MockDocument();
    const element = doc.createElement("div");
    element.addClass("side-dock-ribbon-action");
    element.setAttribute("data-icon", icon);
    element.setAttribute("aria-label", title);
    const entry = { icon, title, callback, element };
    this.ribbons.push(entry);
    return element as unknown as HTMLElement;
  }

  addSettingTab(tab: unknown): void {
    this.settingTabs.push(tab);
  }

  registerView(type: string, factory: unknown): void {
    this.views.push({ type, factory });
  }

  registerMarkdownCodeBlockProcessor(language: string, handler: unknown, sortOrder?: number): unknown {
    const entry = { language, handler, sortOrder };
    this.codeBlockProcessors.push(entry);
    return entry;
  }
}

/** ItemView 最小 mock（仅供 main.ts 模块加载时类继承使用）。 */
export class ItemView extends Component {
  app: unknown;
  leaf: unknown;

  constructor(leaf?: unknown) {
    super();
    this.leaf = leaf;
    this.app = (leaf as { app?: unknown } | undefined)?.app;
  }

  getViewType(): string {
    return "";
  }

  getDisplayText(): string {
    return "";
  }
}

/** WorkspaceLeaf 最小 mock。 */
export class WorkspaceLeaf {
  app: unknown;
  view: unknown = null;

  constructor(app?: unknown) {
    this.app = app;
  }

  detach(): void {}
}

export interface MockRequestUrlParam {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  throw?: boolean;
}

export interface MockRequestUrlResponse {
  status: number;
  text: string;
  json?: unknown;
}

type RequestUrlHandler = (param: MockRequestUrlParam) => Promise<MockRequestUrlResponse>;

let requestUrlHandler: RequestUrlHandler | null = null;

/** 测试可注入 requestUrl 处理器（默认不发起真实请求，直接抛错）。 */
export function setRequestUrlHandler(handler: RequestUrlHandler | null): void {
  requestUrlHandler = handler;
}

/** 网络请求最小 mock：默认不发起真实请求；测试可通过 setRequestUrlHandler 模拟响应/失败。 */
export async function requestUrl(param?: MockRequestUrlParam): Promise<MockRequestUrlResponse> {
  if (requestUrlHandler) return requestUrlHandler(param as MockRequestUrlParam);
  throw new Error("requestUrl is not available in tests");
}

/** 图标注入最小 mock：清空父元素并放入带 data-icon 标记的 span（便于断言）。 */
export function setIcon(parent: unknown, iconId: string): void {
  const element = asMockElement(parent);
  element.empty();
  element.createSpan({ cls: "svg-icon", attr: { "data-icon": iconId, "aria-hidden": "true" } });
}

/** 解析插件自身序列化格式的 frontmatter（够用即可，不需要完整 YAML）。 */
function parseFrontmatter(content: string): Record<string, unknown> {
  const lines = content.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines.length === 0 || lines[0] !== "---") return {};
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) return {};
  const innerText = lines.slice(1, closingIndex).join("\n");
  const doc = parseDocument(innerText, { uniqueKeys: true, prettyErrors: false, strict: true });
  if (doc.errors.length > 0 || doc.warnings.length > 0) return {};
  const contents = doc.contents;
  if (!contents || !isMap(contents) || (contents as { flow?: boolean }).flow === true) return {};
  const result: Record<string, unknown> = {};
  for (const pair of contents.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== "string") continue;
    const node = pair.value as { toJS?: (document: unknown) => unknown } | null;
    result[pair.key.value] = node && typeof node.toJS === "function" ? node.toJS(doc) : null;
  }
  return result;
}
