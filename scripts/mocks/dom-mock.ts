/**
 * 极简 DOM mock（供设置页静态渲染 / 交互测试使用，不依赖无头浏览器）：
 * - 覆盖 settings.ts 用到的元素创建、属性、class、事件冒泡、焦点与查询子集；
 * - 仅实现测试所需行为，不追求完整 DOM 规范。
 */

export interface MockDomElementInfo {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string | number | boolean | null>;
  title?: string;
  value?: string;
  type?: string;
  placeholder?: string;
}

type MockListener = {
  listener: (event: MockEvent) => void;
  capture: boolean;
  once: boolean;
};

export class MockEvent {
  type: string;
  bubbles: boolean;
  target: unknown = null;
  currentTarget: unknown = null;
  defaultPrevented = false;
  propagationStopped = false;
  immediateStopped = false;
  key = "";
  isComposing = false;
  [key: string]: unknown;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = typeof init.bubbles === "boolean" ? init.bubbles : true;
    for (const [key, value] of Object.entries(init)) {
      if (key === "type" || key === "bubbles") continue;
      (this as Record<string, unknown>)[key] = value;
    }
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true;
    this.immediateStopped = true;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

export class MockEventTarget {
  private listeners = new Map<string, MockListener[]>();

  addEventListener(type: string, listener: (event: MockEvent) => void, options?: boolean | { capture?: boolean; once?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const once = typeof options === "object" && options !== null ? Boolean(options.once) : false;
    const list = this.listeners.get(type) ?? [];
    list.push({ listener, capture, once });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: MockEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.findIndex((item) => item.listener === listener && item.capture === capture);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) this.listeners.delete(type);
  }

  listenerCount(type?: string): number {
    if (type !== undefined) return this.listeners.get(type)?.length ?? 0;
    let total = 0;
    for (const list of this.listeners.values()) total += list.length;
    return total;
  }

  protected invokeListeners(event: MockEvent): void {
    const list = [...(this.listeners.get(event.type) ?? [])];
    for (const entry of list) {
      if (event.immediateStopped) break;
      if (entry.once) this.removeEventListener(event.type, entry.listener, entry.capture);
      entry.listener(event);
    }
  }

  dispatchEvent(event: MockEvent): boolean {
    if (!event.target) event.target = this;
    event.currentTarget = this;
    this.invokeListeners(event);
    return !event.defaultPrevented;
  }
}

export class MockStyle {
  private props = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.props.set(name, String(value));
  }

  getPropertyValue(name: string): string {
    if (this.props.has(name)) return this.props.get(name) ?? "";
    const direct = (this as unknown as Record<string, unknown>)[name];
    return direct === undefined || direct === null ? "" : String(direct);
  }

  removeProperty(name: string): void {
    this.props.delete(name);
  }

  get cssText(): string {
    return [...this.props.entries()].map(([key, value]) => `${key}: ${value};`).join(" ");
  }
}

function matchesCompound(element: MockElement, selector: string): boolean {
  const tagMatch = /^[a-zA-Z][\w-]*/.exec(selector);
  if (tagMatch && element.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
  let rest = tagMatch ? selector.slice(tagMatch[0].length) : selector;
  while (rest.length > 0) {
    if (rest.startsWith(".")) {
      const match = /^\.([\w-]+)/.exec(rest);
      if (!match) return false;
      if (!element.classList.contains(match[1])) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith("#")) {
      const match = /^#([\w-]+)/.exec(rest);
      if (!match) return false;
      if (element.id !== match[1]) return false;
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith("[")) {
      const match = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
      if (!match) return false;
      const attrName = match[1];
      const expected = match[2] ?? match[3] ?? match[4];
      if (expected === undefined) {
        if (element.getAttribute(attrName) === null) return false;
      } else if (element.getAttribute(attrName) !== expected) {
        return false;
      }
      rest = rest.slice(match[0].length);
    } else {
      return false;
    }
  }
  return true;
}

export class MockElement extends MockEventTarget {
  readonly tagName: string;
  readonly ownerDocument: MockDocument;
  readonly style = new MockStyle();
  parentElement: MockElement | null = null;
  children: MockElement[] = [];
  attributes = new Map<string, string>();
  id = "";
  value = "";
  type = "";
  disabled = false;
  checked = false;
  placeholder = "";
  title = "";
  spellcheck = true;
  maxLength = -1;
  selectionStart = 0;
  selectionEnd = 0;
  href = "";
  offsetWidth = 0;
  offsetHeight = 0;
  dataset: Record<string, string> = {};
  private ownText = "";
  private classes = new Set<string>();

  readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        for (const piece of String(token).split(/\s+/).filter(Boolean)) this.classes.add(piece);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classes.delete(token);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const next = force === undefined ? !this.classes.has(token) : Boolean(force);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      return next;
    },
    contains: (token: string): boolean => this.classes.has(token),
    toString: (): string => this.className
  };

  constructor(tagName: string, ownerDocument: MockDocument) {
    super();
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = ownerDocument;
  }

  get className(): string {
    return [...this.classes].join(" ");
  }

  set className(value: string) {
    this.classes = new Set(String(value ?? "").split(/\s+/).filter(Boolean));
  }

  get isConnected(): boolean {
    let current: MockElement | null = this;
    while (current) {
      if (current === this.ownerDocument.body || current === this.ownerDocument.documentElement) return true;
      current = current.parentElement;
    }
    return false;
  }

  get firstElementChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): MockElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }

  /** 供文本节点点击判定测试使用：把 ownText 作为 3 号文本节点暴露出来。 */
  get childNodes(): Array<{ nodeType: number; textContent: string | null } | MockElement> {
    const nodes: Array<{ nodeType: number; textContent: string | null } | MockElement> = [];
    if (this.ownText.length > 0) nodes.push({ nodeType: 3, textContent: this.ownText });
    for (const child of this.children) nodes.push(child);
    return nodes;
  }

  set textContent(value: string) {
    this.ownText = value === undefined || value === null ? "" : String(value);
    for (const child of this.children) child.parentElement = null;
    this.children = [];
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(value: string) {
    this.textContent = String(value ?? "").replace(/<[^>]*>/g, "");
  }

  addClass(...classes: string[]): void {
    this.classList.add(...classes);
  }

  removeClass(...classes: string[]): void {
    this.classList.remove(...classes);
  }

  toggleClass(classes: string | string[], value: boolean): void {
    const tokens = Array.isArray(classes) ? classes : [classes];
    for (const token of tokens) this.classList.toggle(token, Boolean(value));
  }

  hasClass(cls: string): boolean {
    return this.classList.contains(cls);
  }

  setAttr(name: string, value: string | number | boolean | null): void {
    this.setAttribute(name, value);
  }

  setAttrs(attrs: Record<string, string | number | boolean | null>): void {
    for (const [name, value] of Object.entries(attrs)) this.setAttribute(name, value);
  }

  getAttr(name: string): string | null {
    return this.getAttribute(name);
  }

  setText(value: string): void {
    this.textContent = value;
  }

  getText(): string {
    return this.textContent;
  }

  setAttribute(name: string, value: string | number | boolean | null | undefined): void {
    if (value === null || value === undefined) {
      this.attributes.delete(name);
      return;
    }
    const text = String(value);
    this.attributes.set(name, text);
    if (name === "class") this.className = text;
    else if (name === "id") this.id = text;
    else if (name === "type") this.type = text;
    else if (name === "value") this.value = text;
    else if (name === "placeholder") this.placeholder = text;
    else if (name === "title") this.title = text;
    else if (name === "disabled") this.disabled = value !== false && text !== "false";
  }

  getAttribute(name: string): string | null {
    if (this.attributes.has(name)) return this.attributes.get(name) ?? null;
    if (name === "id" && this.id) return this.id;
    if (name === "type" && this.type) return this.type;
    if (name === "value" && this.value) return this.value;
    if (name === "placeholder" && this.placeholder) return this.placeholder;
    if (name === "title" && this.title) return this.title;
    if (name === "disabled") return this.disabled ? "" : null;
    return null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentElement = null;
    return child;
  }

  remove(): void {
    if (this.parentElement) this.parentElement.removeChild(this);
  }

  empty(): void {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.ownText = "";
  }

  /** Obsidian HTMLElement.appendText：以文本节点形式追加，保持与子元素一致的顺序。 */
  appendText(text: string): void {
    const node = new MockElement("#text", this.ownerDocument);
    node.ownText = String(text ?? "");
    this.appendChild(node);
  }

  /** 以文本节点形式插入到当前位置前后，供步骤提示等内联文案使用。 */
  insertAdjacentText(position: "beforebegin" | "afterbegin" | "beforeend" | "afterend", text: string): void {
    const node = new MockElement("#text", this.ownerDocument);
    node.ownText = String(text ?? "");
    if (position === "afterbegin") {
      if (this.children.length === 0) this.appendChild(node);
      else {
        node.parentElement = this;
        this.children.unshift(node);
      }
      return;
    }
    if (position === "beforeend") {
      this.appendChild(node);
      return;
    }
    const parent = this.parentElement;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    const insertAt = position === "beforebegin" ? index : index + 1;
    node.parentElement = parent;
    parent.children.splice(insertAt, 0, node);
  }

  contains(node: unknown): boolean {
    let current = node as MockElement | null;
    while (current) {
      if (current === (this as unknown)) return true;
      current = current.parentElement;
    }
    return false;
  }

  createEl(tag: string, info?: MockDomElementInfo | string, callback?: (el: MockElement) => void): MockElement {
    const element = this.ownerDocument.createElement(tag);
    this.appendChild(element);
    if (typeof info === "string") {
      element.addClass(info);
    } else if (info) {
      if (info.cls !== undefined) {
        if (Array.isArray(info.cls)) element.addClass(...info.cls);
        else element.addClass(String(info.cls));
      }
      if (info.text !== undefined) element.textContent = info.text;
      if (info.attr) {
        for (const [name, value] of Object.entries(info.attr)) element.setAttribute(name, value);
      }
      if (info.title !== undefined) element.title = info.title;
      if (info.type !== undefined) element.type = info.type;
      if (info.value !== undefined) element.value = info.value;
      if (info.placeholder !== undefined) element.placeholder = info.placeholder;
    }
    if (callback) callback(element);
    return element;
  }

  createDiv(info?: MockDomElementInfo | string, callback?: (el: MockElement) => void): MockElement {
    return this.createEl("div", info, callback);
  }

  createSpan(info?: MockDomElementInfo | string, callback?: (el: MockElement) => void): MockElement {
    return this.createEl("span", info, callback);
  }

  /** Obsidian 在运行时为 HTMLElement 注入 createSvg；测试 mock 用普通元素等价实现。 */
  createSvg(tag: string, info?: MockDomElementInfo | string, callback?: (el: MockElement) => void): MockElement {
    return this.createEl(tag, info, callback);
  }

  /** select.add(option)：接受 mock Option 或 MockElement。 */
  add(option: unknown): void {
    if (option instanceof MockElement) {
      this.appendChild(option);
      return;
    }
    const info = (option ?? {}) as { text?: string; textContent?: string; value?: string };
    const el = this.ownerDocument.createElement("option");
    el.textContent = info.text ?? info.textContent ?? "";
    if (info.value !== undefined) el.value = String(info.value);
    this.appendChild(el);
  }

  querySelectorAll(selector: string): MockElement[] {
    const groups = selector.split(",").map((part) => part.trim()).filter(Boolean);
    const results: MockElement[] = [];
    const visit = (element: MockElement): void => {
      for (const child of element.children) {
        if (groups.some((group) => matchesGroup(child, group))) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  findAll(selector: string): MockElement[] {
    return this.querySelectorAll(selector);
  }

  find(selector: string): MockElement | null {
    return this.querySelector(selector);
  }

  findAllSelf(selector: string): MockElement[] {
    const groups = selector.split(",").map((part) => part.trim()).filter(Boolean);
    return groups.some((group) => matchesGroup(this, group)) ? [this] : [];
  }

  matches(selector: string): boolean {
    return selector.split(",").map((part) => part.trim()).filter(Boolean).some((group) => matchesGroup(this, group));
  }

  closest(selector: string): MockElement | null {
    let current: MockElement | null = this;
    while (current) {
      if (current.matches(selector)) return current;
      current = current.parentElement;
    }
    return null;
  }

  dispatchEvent(event: MockEvent): boolean {
    if (!event.target) event.target = this;
    let node: MockElement | null = this;
    while (node && !event.propagationStopped) {
      event.currentTarget = node;
      node.invokeListeners(event);
      if (!event.bubbles) break;
      node = node.parentElement;
    }
    if (event.bubbles && !event.propagationStopped) {
      const doc = this.ownerDocument;
      event.currentTarget = doc;
      doc.invokeListeners(event);
      if (!event.propagationStopped && doc.defaultView) {
        event.currentTarget = doc.defaultView;
        doc.defaultView.invokeListeners(event);
      }
    }
    return !event.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent(new MockEvent("click", { bubbles: true }));
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
    this.dispatchEvent(new MockEvent("focus", { bubbles: false }));
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
    this.dispatchEvent(new MockEvent("blur", { bubbles: false }));
  }

  select(): void {
    this.selectionStart = 0;
    this.selectionEnd = this.value.length;
  }

  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number } {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  }

  scrollIntoView(): void {}

  animate(): { cancel(): void } {
    return { cancel: () => undefined };
  }

  removeChildAt(index: number): void {
    const child = this.children[index];
    if (child) this.removeChild(child);
  }
}

function matchesGroup(element: MockElement, selector: string): boolean {
  const parts = selector.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchesCompound(element, parts[parts.length - 1])) return false;
  let partIndex = parts.length - 2;
  let ancestor = element.parentElement;
  while (partIndex >= 0 && ancestor) {
    if (matchesCompound(ancestor, parts[partIndex])) partIndex -= 1;
    ancestor = ancestor.parentElement;
  }
  return partIndex < 0;
}

export class MockWindow extends MockEventTarget {
  innerWidth = 1024;
  innerHeight = 768;
  document: MockDocument;
  selection: { isCollapsed: boolean; text: string } = { isCollapsed: true, text: "" };

  constructor(document: MockDocument) {
    super();
    this.document = document;
  }

  getSelection(): { isCollapsed: boolean; rangeCount: number; toString(): string } {
    const state = this.selection;
    return {
      isCollapsed: state.isCollapsed,
      rangeCount: state.isCollapsed ? 0 : 1,
      toString: () => state.text
    };
  }

  setTimeout(handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]): unknown {
    return globalThis.setTimeout(handler, timeout, ...args);
  }

  clearTimeout(id: unknown): void {
    globalThis.clearTimeout(id as ReturnType<typeof setTimeout>);
  }

  requestAnimationFrame(handler: (time: number) => void): number {
    handler(0);
    return 0;
  }
}

export class MockDocument extends MockEventTarget {
  readonly head: MockElement;
  readonly body: MockElement;
  readonly documentElement: MockElement;
  readonly defaultView: MockWindow;
  activeElement: MockElement;

  constructor() {
    super();
    this.defaultView = new MockWindow(this);
    this.documentElement = new MockElement("html", this);
    this.head = new MockElement("head", this);
    this.body = new MockElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  createTextNode(text: string): MockElement {
    const node = new MockElement("#text", this);
    node.textContent = text;
    return node;
  }

  getSelection(): { isCollapsed: boolean; rangeCount: number; toString(): string } {
    return this.defaultView.getSelection();
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector: string): MockElement | null {
    return this.documentElement.querySelector(selector);
  }

  getElementById(id: string): MockElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }
}
