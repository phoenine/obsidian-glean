/**
 * 文本选区判断（卡片点击保护）：
 * - 正文复制通过拖选实现：用户拖选摘抄 / 批注文本后松开鼠标，浏览器仍会派发 click；
 *   仅当存在非空活动选区时忽略该 click，避免误触卡片跳转。
 * - 卡片内不提供双击选词保护：无活动选区时，单击任意正文 / 空白 / 控件都立即按原交互打开，双击同样会打开详情。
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

/**
 * 当前活跃文档：优先宿主全局 activeDocument（弹窗 / 弹出窗口聚焦时正确），
 * 测试或旧宿主缺失时回退到宿主窗口 document。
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
