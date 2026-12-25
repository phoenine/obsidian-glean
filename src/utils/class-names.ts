/**
 * 类名 token 化工具。
 *
 * Obsidian 的 SVG `createSvg` 在 `cls` 为字符串时会直接调用
 * `classList.add(cls)`；字符串里若含空格（多个类名）会抛
 * `InvalidCharacterError`，导致后续节点创建中断。因此 SVG 类名
 * 统一先拆成不含空白的 token，再通过 `class` 属性写入。
 */
export type ClassInput = string | readonly string[] | null | undefined | false;

export interface ClassTarget {
  setAttribute(name: string, value: string): void;
  removeAttribute?(name: string): void;
}

/** 把空格分隔的字符串 / 字符串数组 / 条件假值归一化为去重、无空白的 token 列表。 */
export function classTokens(...values: ClassInput[]): string[] {
  const tokens: string[] = [];
  const append = (raw: string): void => {
    for (const token of raw.split(/\s+/)) {
      if (token && !tokens.includes(token)) tokens.push(token);
    }
  };
  for (const value of values) {
    if (!value) continue;
    if (typeof value === "string") {
      append(value);
    } else {
      for (const item of value) append(item);
    }
  }
  return tokens;
}

/** 通过 `class` 属性写入类名，绕开 `classList.add` 对空白 token 的异常。 */
export function applyClassTokens(el: ClassTarget, ...values: ClassInput[]): ClassTarget {
  const cls = classTokens(...values).join(" ");
  if (cls) {
    el.setAttribute("class", cls);
  } else if (typeof el.removeAttribute === "function") {
    el.removeAttribute("class");
  }
  return el;
}
