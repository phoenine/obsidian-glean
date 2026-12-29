/**
 * 文本选区判断与卡片点击调度：
 * - 用户拖选摘抄 / 批注文本后松开鼠标，浏览器仍会派发 click；存在非空选区时忽略该 click。
 * - 单击落在可选中文本上时短延迟打开，给双击 / 三击选词留出取消窗口，避免首击误跳转。
 * - 空白、按钮、标签、徽章等控件区域保持立即触发原交互。
 */
import { cancelTimeout, scheduleTimeout, type TimerHandle } from "./timers";

export const CARD_TEXT_CLICK_DELAY_MS = 220;

export interface TextSelectionLike {
  isCollapsed?: boolean;
  rangeCount?: number;
  toString(): string;
}

export interface CardClickEventLike {
  target?: EventTarget | null;
  detail?: number;
}

export interface CardClickScheduler {
  /** 处理卡片 click：活动选区忽略；文本目标延迟打开；空白/控件立即打开；detail>1 取消待执行。 */
  handleClick(event: CardClickEventLike | null | undefined, action: () => void): void;
  /** 取消待执行的延迟打开并清理选区监听。 */
  cancel(): void;
  /** 是否存在等待执行的延迟打开（测试与诊断用）。 */
  isPending(): boolean;
}

/** 选区是否包含可见的非空白文本（折叠选区 / 空选区返回 false）。 */
export function hasTextSelection(selection: TextSelectionLike | null | undefined): boolean {
  if (!selection) return false;
  if (selection.isCollapsed === true) return false;
  let text = "";
  try {
    text = selection.toString();
  } catch {
    return false;
  }
  return text.trim().length > 0;
}

/**
 * 当前活跃文档：优先宿主全局 activeDocument（弹窗 / 弹出窗口聚焦时正确），
 * 测试或旧宿主缺失时回退到全局 document。
 */
export function getHostDocument(): Document | null {
  if (typeof activeDocument !== "undefined" && activeDocument) return activeDocument;
  if (typeof window === "undefined" || !window) return null;
  const host = window as Window & { activeDocument?: Document };
  if (host.activeDocument) return host.activeDocument;
  return host.document ?? null;
}

/** 读取文档当前选区（优先 defaultView.getSelection，兼容仅实现 document.getSelection 的环境）。 */
export function getDocumentSelection(doc?: Document | null): TextSelectionLike | null {
  const target = doc ?? getHostDocument();
  if (!target) return null;
  const view = target.defaultView as (Window & { getSelection?: () => TextSelectionLike | null }) | null;
  if (view && typeof view.getSelection === "function") {
    try {
      return view.getSelection();
    } catch {
      // 忽略宿主环境拒绝访问选区的异常
    }
  }
  const getSelection = (target as unknown as { getSelection?: () => TextSelectionLike | null }).getSelection;
  if (typeof getSelection === "function") {
    try {
      return getSelection.call(target);
    } catch {
      // 同上
    }
  }
  return null;
}

/** 当前是否存在可复制 / 已拖选的文本选区。 */
export function hasActiveTextSelection(doc?: Document | null): boolean {
  return hasTextSelection(getDocumentSelection(doc));
}

/** 卡片内保持不可选 / 视为控件的选择器：点击这些区域仍按原卡片交互立即处理。 */
const CARD_NON_TEXT_SELECTOR = [
  "button",
  ".zz-book-thumb",
  ".zz-tag",
  ".zz-pill",
  ".zz-mini-badge",
  ".zz-cat-badge",
  ".zz-year-badge",
  ".zz-chip-btn",
  ".zz-tag-chip",
  ".zz-imp-tag-pill",
  ".zz-imp-hint-chip",
  ".zz-imp-count-chip",
  ".zz-be-tag",
  ".x-tag"
].join(", ");

interface ClickableNode {
  nodeType?: number;
  textContent?: string | null;
}

interface ClickableElement {
  closest?: (selector: string) => unknown;
  childNodes?: ArrayLike<ClickableNode>;
}

/** 点击是否直接落在可选中文本节点上（不含按钮 / 标签 / 徽章等控件区域）。 */
export function isSelectableTextTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as unknown as ClickableElement;
  if (typeof element.closest === "function" && element.closest(CARD_NON_TEXT_SELECTOR)) return false;
  const childNodes = element.childNodes;
  if (!childNodes || typeof childNodes.length !== "number") return false;
  for (let index = 0; index < childNodes.length; index += 1) {
    const node = childNodes[index];
    if (node && node.nodeType === 3 && String(node.textContent ?? "").trim().length > 0) return true;
  }
  return false;
}

/** 创建卡片点击调度器：处理拖选保护、文本单击延迟与双击 / 选区取消，并负责定时器与监听清理。 */
export function createCardClickScheduler(options: { delayMs?: number } = {}): CardClickScheduler {
  const delayMs = typeof options.delayMs === "number" && options.delayMs >= 0
    ? options.delayMs
    : CARD_TEXT_CLICK_DELAY_MS;
  let timer: TimerHandle | null = null;
  let pendingAction: (() => void) | null = null;
  let selectionDoc: Document | null = null;
  let selectionHandler: (() => void) | null = null;

  const detachSelectionListener = (): void => {
    if (selectionDoc && selectionHandler && typeof selectionDoc.removeEventListener === "function") {
      selectionDoc.removeEventListener("selectionchange", selectionHandler);
    }
    selectionDoc = null;
    selectionHandler = null;
  };

  const cancel = (): void => {
    if (timer !== null) {
      cancelTimeout(timer);
      timer = null;
    }
    pendingAction = null;
    detachSelectionListener();
  };

  const handleClick: CardClickScheduler["handleClick"] = (event, action) => {
    const click = event ?? {};
    if (hasActiveTextSelection()) {
      cancel();
      return;
    }
    const detail = typeof click.detail === "number" ? click.detail : 0;
    if (detail > 1) {
      cancel();
      return;
    }
    if (!isSelectableTextTarget(click.target ?? null)) {
      cancel();
      action();
      return;
    }
    cancel();
    const doc = getHostDocument();
    pendingAction = action;
    timer = scheduleTimeout(() => {
      const pending = pendingAction;
      timer = null;
      pendingAction = null;
      detachSelectionListener();
      if (!pending) return;
      if (hasActiveTextSelection(doc)) return;
      pending();
    }, delayMs);
    if (doc && typeof doc.addEventListener === "function") {
      selectionDoc = doc;
      selectionHandler = () => {
        if (hasActiveTextSelection(doc)) cancel();
      };
      doc.addEventListener("selectionchange", selectionHandler);
    }
  };

  return {
    handleClick,
    cancel,
    isPending: () => timer !== null
  };
}
