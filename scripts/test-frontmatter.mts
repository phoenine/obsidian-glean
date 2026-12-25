/**
 * Frontmatter 序列化/替换测试（node scripts/test-frontmatter.ts 直接运行，
 * Node 24 原生支持 TS 类型剥离）。
 */
import { parse as parseYaml } from "yaml";
import {
  parseFrontmatterEntries,
  parseYamlScalarFromEntry,
  parseYamlScalarValue,
  parseYamlStringListFromEntry,
  replaceFrontmatter,
  serializeFrontmatter,
  stripFrontmatter
} from "../src/utils/frontmatter.ts";

let failures = 0;

function check(name: string, actual: unknown, expected?: unknown): void {
  const isBoolean = typeof actual === "boolean";
  const pass = isBoolean ? actual : actual === expected;
  if (pass) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}`);
    if (isBoolean) {
      console.error(`  condition was false${typeof expected === "string" ? `: ${expected}` : ""}`);
    } else {
      console.error(`  expected:\n${String(expected)}`);
      console.error(`  actual:\n${String(actual)}`);
    }
  }
}

console.log("frontmatter: 书籍字段序列化");
check(
  "book record",
  serializeFrontmatter({
    start: "2026/05/21",
    book_key: "ABC123",
    cover: "",
    name: "菜根谭",
    author: ["洪自诚"],
    description: "",
    score: 4.8,
    category: "自我管理",
    source: ["IPAD"],
    status: "在读"
  }),
  [
    "---",
    "start: 2026/05/21",
    "book_key: ABC123",
    "cover:",
    "name: 菜根谭",
    "author:",
    "  - 洪自诚",
    "description:",
    "score: 4.8",
    "category: 自我管理",
    "source:",
    "  - IPAD",
    "status: 在读",
    "---"
  ].join("\n")
);

console.log("frontmatter: 摘抄字段序列化");
check(
  "excerpt record",
  serializeFrontmatter({
    created: "2026/04/11",
    book_key: "super-parenting",
    quote: "优势取向可以带来希望、热情和正向能量，而缺陷取向则会消灭希望、浇熄热情，并让正向能量消失。",
    book: "[[《分心的孩子这样教》]]",
    insight: "",
    chapter: 4,
    page: 23,
    tags: ["ADHD"],
    mood: "冷静"
  }),
  [
    "---",
    "created: 2026/04/11",
    "book_key: super-parenting",
    "quote: 优势取向可以带来希望、热情和正向能量，而缺陷取向则会消灭希望、浇熄热情，并让正向能量消失。",
    'book: "[[《分心的孩子这样教》]]"',
    "insight:",
    "chapter: 4",
    "page: 23",
    "tags:",
    "  - ADHD",
    "mood: 冷静",
    "---"
  ].join("\n")
);

console.log("frontmatter: 需要引号的标量");
check(
  "YAML 关键字字符串",
  serializeFrontmatter({ status: "true", flag: true }),
  ["---", 'status: "true"', "flag: true", "---"].join("\n")
);
check(
  "带冒号空格的字符串",
  serializeFrontmatter({ quote: "注意: 这里是重点" }),
  ["---", 'quote: "注意: 这里是重点"', "---"].join("\n")
);
check(
  "多行字符串",
  serializeFrontmatter({ quote: "第一行\n第二行" }),
  ["---", 'quote: "第一行\\n第二行"', "---"].join("\n")
);
check(
  "以特殊符号开头",
  serializeFrontmatter({ tags: ["#读书"] }),
  ["---", "tags:", '  - "#读书"', "---"].join("\n")
);
check(
  "空数组",
  serializeFrontmatter({ tags: [] }),
  ["---", "tags:", "---"].join("\n")
);

console.log("frontmatter: 替换与剥离");
const original = "---\nold: 1\n---\n\n## 读书卡片\n\n```dataviewjs\nconsole.log(1)\n```\n";
check("stripFrontmatter 保留正文", stripFrontmatter(original), "## 读书卡片\n\n```dataviewjs\nconsole.log(1)\n```\n");
check(
  "replaceFrontmatter 仅换头部",
  replaceFrontmatter(original, "---\nnew: 2\n---"),
  "---\nnew: 2\n---\n\n## 读书卡片\n\n```dataviewjs\nconsole.log(1)\n```\n"
);
check("无 frontmatter 原样返回", stripFrontmatter("plain body"), "plain body");
const crlfOriginal = "---\r\nold: 1\r\n---  \r\n\r\n第一行\r\n\r\n第二行\r\n";
check(
  "replaceFrontmatter 允许分隔线尾随空格并逐字节保留 CRLF 正文与前置空行",
  replaceFrontmatter(crlfOriginal, "---\nnew: 2\n---"),
  "---\r\nnew: 2\r\n---\r\n\r\n第一行\r\n\r\n第二行\r\n"
);
check(
  "replaceFrontmatter 对结束线带尾随空格只替换一个头部",
  replaceFrontmatter("---\nold: 1\n---  \n\nbody\n", "---\nnew: 2\n---"),
  "---\nnew: 2\n---\n\nbody\n"
);
let rejectedBrokenHeader = false;
try {
  replaceFrontmatter("---\nold: 1\nbody\n", "---\nnew: 2\n---");
} catch {
  rejectedBrokenHeader = true;
}
check("疑似已有头部却无法切分时拒写", rejectedBrokenHeader);

console.log("frontmatter: YAML 安全往返（真实 yaml 解析器）");
function parseSerializedBlock(block: string): Record<string, unknown> {
  const lines = block.split("\n");
  return parseYaml(lines.slice(1, -1).join("\n")) as Record<string, unknown>;
}

const ambiguousBlock = serializeFrontmatter({
  quote: "A #B 与 平静 #1",
  tags: ["001", "平静 #1", "A #B", "1.5", "true", "ADHD"],
  mood: "平静 #1"
});
const ambiguousParsed = parseSerializedBlock(ambiguousBlock);
check("歧义字符串 quote 往返一致", ambiguousParsed.quote === "A #B 与 平静 #1");
check(
  "001 / 平静 #1 / A #B 等标签保持字符串",
  JSON.stringify(ambiguousParsed.tags) === JSON.stringify(["001", "平静 #1", "A #B", "1.5", "true", "ADHD"]),
  JSON.stringify(ambiguousParsed.tags)
);
check("歧义字符串 mood 往返一致", ambiguousParsed.mood === "平静 #1");

const nestedFields = {
  nested: { a: 1, b: "A #B", c: "001", list: ["x", 2], empty: "" },
  objects: [
    { name: "x", val: "001", note: "A #B" },
    { name: "y", deep: { z: true }, tags: ["平静 #1"] }
  ],
  tags: ["ADHD"]
};
const nestedParsed = parseSerializedBlock(serializeFrontmatter(nestedFields));
check(
  "嵌套映射往返保留字符串与类型",
  JSON.stringify(nestedParsed.nested) === JSON.stringify(nestedFields.nested),
  JSON.stringify(nestedParsed.nested)
);
check(
  "对象数组往返保留嵌套结构与歧义字符串",
  JSON.stringify(nestedParsed.objects) === JSON.stringify(nestedFields.objects),
  JSON.stringify(nestedParsed.objects)
);
check(
  "KnowledgeOS 普通字段风格不被无谓改变",
  serializeFrontmatter({
    created: "2026/04/11",
    book_key: "super-parenting",
    quote: "优势取向可以带来希望。",
    insight: "",
    chapter: 4,
    page: 23,
    tags: ["ADHD", "育儿"],
    mood: "冷静"
  }) === [
    "---",
    "created: 2026/04/11",
    "book_key: super-parenting",
    "quote: 优势取向可以带来希望。",
    "insight:",
    "chapter: 4",
    "page: 23",
    "tags:",
    "  - ADHD",
    "  - 育儿",
    "mood: 冷静",
    "---"
  ].join("\n")
);

console.log("frontmatter: 原样解析与错误检测");
const parsedScalarQuoted = parseYamlScalarValue('"A #B"');
check("双引号解析注释字符", parsedScalarQuoted.ok && parsedScalarQuoted.value === "A #B");
const parsedScalarPlainComment = parseYamlScalarValue("A #B");
check("裸值中的注释按 YAML 语义截断", parsedScalarPlainComment.ok && parsedScalarPlainComment.value === "A");
const parsedSingle = parseYamlScalarValue("'it''s ok'");
check("单引号转义解析", parsedSingle.ok && parsedSingle.value === "it's ok");
const unclosedQuote = parseYamlScalarValue('"unterminated');
check("未闭合双引号判定解析失败", !unclosedQuote.ok);

const rawDocument = [
  "---",
  "quote: 正文",
  "tags:",
  '  - "001"',
  "  - \"平静 #1\"",
  "custom:",
  "  nested:",
  "    a: 1",
  "    b: A #B",
  "  objects:",
  "    - name: x",
  "      val: \"001\"",
  "    - name: y",
  "      deep:",
  "        z: true",
  "mood: 冷静",
  "---",
  "",
  "## 正文",
  ""
].join("\n");
const parsedEntries = parseFrontmatterEntries(rawDocument);
check("frontmatter 条目解析成功", parsedEntries.ok && parsedEntries.entries.length === 4, JSON.stringify(parsedEntries));
if (parsedEntries.ok) {
  const rawCustom = parsedEntries.entries.find((entry) => entry.key === "custom");
  check(
    "未知嵌套映射与对象数组原始行完整保留",
    rawCustom !== undefined
      && rawCustom.rawLines.join("\n").includes("    b: A #B")
      && rawCustom.rawLines.join("\n").includes("      val: \"001\"")
      && rawCustom.rawLines.join("\n").includes("        z: true")
  );
  const tagsEntry = parsedEntries.entries.find((entry) => entry.key === "tags");
  const parsedTags = tagsEntry ? parseYamlStringListFromEntry(tagsEntry) : null;
  check(
    "标签块列表解析保留原始字符串",
    parsedTags?.ok === true && JSON.stringify(parsedTags.values) === JSON.stringify(["001", "平静 #1"])
  );
  const quoteEntry = parsedEntries.entries.find((entry) => entry.key === "quote");
  const parsedQuote = quoteEntry ? parseYamlScalarFromEntry(quoteEntry) : null;
  check("标量条目解析", parsedQuote?.ok === true && parsedQuote.value === "正文");
}
const brokenDoc = parseFrontmatterEntries("---\nquote: 未闭合\n");
check("缺少结束分隔符判定失败", !brokenDoc.ok);

console.log("frontmatter: 严格 YAML 规则（多行 / 引号键 / 列首序列 / 块标量）");
const strictDocument = [
  "---",
  "quote: hello",
  "  external",
  '"mood": old',
  "page: 001",
  'chapter: "04"',
  "tags:",
  "- A",
  "- B",
  "extra: |",
  "  a",
  "  ---",
  "  b",
  "status: true",
  "---",
  "",
  "## 正文",
  ""
].join("\n");
const strictParsed = parseFrontmatterEntries(strictDocument);
const findStrictEntry = (key: string) =>
  strictParsed.ok ? strictParsed.entries.find((entry) => entry.key === key) : undefined;
check("严格文档解析成功", strictParsed.ok, strictParsed.error);
check("多行 plain 标量解析为折叠值", findStrictEntry("quote")?.value === "hello external");
check("带引号的键按 YAML 键名识别", findStrictEntry("mood")?.value === "old");
check("未加引号 001 解析为 YAML 数字 1", findStrictEntry("page")?.value === 1);
check("加引号 04 保持 YAML 字符串", findStrictEntry("chapter")?.value === "04");
check(
  "列首序列标签解析为数组",
  JSON.stringify(findStrictEntry("tags")?.value) === JSON.stringify(["A", "B"]),
  JSON.stringify(findStrictEntry("tags")?.value)
);
check("块标量内缩进 --- 不被截断", findStrictEntry("extra")?.value === "a\n---\nb\n");
check("块标量后字段解析", findStrictEntry("status")?.value === true);
check("块标量内缩进 --- 不误判为 frontmatter 结束符", stripFrontmatter(strictDocument) === "## 正文\n");
const quotedMultiline = parseFrontmatterEntries('---\nquote: "hello\n  external"\n---\n');
check(
  "多行双引号标量解析",
  quotedMultiline.ok && quotedMultiline.entries.find((entry) => entry.key === "quote")?.value === "hello external"
);
const duplicateEntries = parseFrontmatterEntries("---\nquote: first\nquote: hello\n---\n");
check(
  "重复键判定解析失败并说明原因",
  !duplicateEntries.ok && Boolean(duplicateEntries.error?.includes("重复键")),
  duplicateEntries.error
);
const brokenNode = parseFrontmatterEntries("---\nquote: hi\nextra: [broken\n---\n");
check("损坏节点判定解析失败", !brokenNode.ok, brokenNode.error);

console.log("");
if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all frontmatter tests passed");
