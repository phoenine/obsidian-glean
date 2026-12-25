/**
 * SVG 类名 token 化回归测试：覆盖 Obsidian createSvg 的 cls 空白异常。
 * 由 node 原生 TypeScript 类型剥离直接运行。
 */
import { applyClassTokens, classTokens } from "../src/utils/class-names.ts";

let failures = 0;

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

class FakeSvgElement {
  attrs = new Map<string, string>();
  classListAddCalls: string[] = [];
  classList = {
    add: (...tokens: string[]): void => {
      this.classListAddCalls.push(...tokens);
      for (const token of tokens) {
        if (!token || /\s/.test(token)) {
          throw new Error(`InvalidCharacterError: ${JSON.stringify(token)}`);
        }
      }
    }
  };

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
}

console.log("类名 token 化");
check("单类名保持原样", classTokens("zz-week-col").join("|") === "zz-week-col");
check(
  "空格分隔多类名拆成 token",
  classTokens("zz-week-bar is-zero is-current").join("|") === "zz-week-bar|is-zero|is-current"
);
check(
  "首尾空白 / 连续空白 / 制表符归一化",
  classTokens("  zz-week-col   is-selected\t").join("|") === "zz-week-col|is-selected"
);
check(
  "周列未选中 / 已选中模板",
  classTokens(`zz-week-col${false ? " is-selected" : ""}`).join("|") === "zz-week-col"
    && classTokens(`zz-week-col${true ? " is-selected" : ""}`).join("|") === "zz-week-col|is-selected"
);
check(
  "空周 / 本周柱条模板",
  classTokens(`zz-week-bar${true ? " is-zero" : ""}${true ? " is-current" : ""}`).join("|") === "zz-week-bar|is-zero|is-current"
);
check(
  "数组输入中的空白 token 同样拆分",
  classTokens(["zz-week-bar", "is-zero is-current"]).join("|") === "zz-week-bar|is-zero|is-current"
);
check("重复 token 去重并保持顺序", classTokens("a b a", ["b", "c"]).join("|") === "a|b|c");
const emptyTokens = classTokens("", "   ", null, undefined, false);
check("空输入返回空数组", emptyTokens.length === 0, `got ${JSON.stringify(emptyTokens)}`);

console.log("通过 class 属性写入（不调用 classList.add）");
const selectedGroup = new FakeSvgElement();
applyClassTokens(selectedGroup, "zz-week-col", true && "is-selected");
check(
  "选中周列写入两个类名",
  selectedGroup.attrs.get("class") === "zz-week-col is-selected",
  `got ${JSON.stringify(selectedGroup.attrs.get("class"))}`
);
check("选中周列未调用 classList.add", selectedGroup.classListAddCalls.length === 0);

const plainGroup = new FakeSvgElement();
applyClassTokens(plainGroup, "zz-week-col", false && "is-selected");
check("未选中周列只写入基础类名", plainGroup.attrs.get("class") === "zz-week-col");

const zeroCurrentBar = new FakeSvgElement();
applyClassTokens(zeroCurrentBar, "zz-week-bar is-zero is-current");
check(
  "含空格的多类名字符串直接写入完整 class 属性",
  zeroCurrentBar.attrs.get("class") === "zz-week-bar is-zero is-current"
);
check("柱条未调用 classList.add", zeroCurrentBar.classListAddCalls.length === 0);

const emptyTarget = new FakeSvgElement();
emptyTarget.setAttribute("class", "stale");
applyClassTokens(emptyTarget, "", null, undefined, false);
check("空输入不设置空白 class 属性", !emptyTarget.attrs.has("class"));

console.log("");
if (failures > 0) {
  console.error(`${failures} class-names test(s) failed`);
  process.exit(1);
}
console.log("all class-names tests passed");
