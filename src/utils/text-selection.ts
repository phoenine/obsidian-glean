/**
 * 文本选区判断：用于卡片点击保护。
 * 用户在卡片内拖选摘抄 / 批注文本后松开鼠标，浏览器仍会派发 click；
 * 若此时存在非空选区，卡片应把本次 click 视为选区操作，不触发跳转 / 打开详情。
 */

export interface TextSelectionLike {
  isCollapsed?: boolean;
  rangeCount?: number;
  toString(): string;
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

/** 读取文档当前选区（优先 defaultView.getSelection，兼容仅实现 document.getSelection 的环境）。 */
export function getDocumentSelection(doc?: Document | null): TextSelectionLike | null {
  const target = doc ?? (typeof document !== "undefined" ? document : null);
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

/** 卡片内保持不可选 / 视为控件的选择器：点击这些区域仍按原卡片交互处理。 */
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

/**
 * 点击是否直接落在可选中文本上（元素自身含非空白文本节点）。
 * 这样双击 / 三击选词时，第一次 click 不会提前触发卡片跳转或进入编辑。
 */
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

/** 卡片 click 是否应被忽略：存在拖选文本，或点击直接落在可选中文本上。 */
export function shouldIgnoreCardClick(
  event: { target?: EventTarget | null } | null | undefined,
  doc?: Document | null
): boolean {
  if (hasActiveTextSelection(doc)) return true;
  return isSelectableTextTarget(event?.target ?? null);
}
