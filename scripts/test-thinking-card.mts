/**
 * 思考卡片（六个 callout）解析/序列化/替换测试。
 */
import {
  EMPTY_THINKING_CARD,
  parseThinkingCard,
  replaceThinkingCard,
  serializeThinkingCard,
  type ThinkingCard
} from "../src/utils/thinking-card.ts";

let failures = 0;

const THINKING_TITLES = [
  { callout: "note", title: "Topic" },
  { callout: "abstract", title: "Initial Understanding" },
  { callout: "tip", title: "Explanation for a kid" },
  { callout: "warning", title: "Knowledge Gap" },
  { callout: "example", title: "Analogy" },
  { callout: "success", title: "Final Explanation" }
];

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

const emptyBlock = serializeThinkingCard(EMPTY_THINKING_CARD);
check(
  "空卡序列化与 Flashcard 模板结构一致",
  emptyBlock === [
    "## 思考卡片",
    "",
    "---",
    "",
    "> [!note] Topic",
    "> ",
    "",
    "> [!abstract] Initial Understanding",
    "> ",
    "",
    "> [!tip] Explanation for a kid",
    "> ",
    "",
    "> [!warning] Knowledge Gap",
    "> ",
    "",
    "> [!example] Analogy",
    "> ",
    "",
    "> [!success] Final Explanation",
    "> ",
    "",
    "---"
  ].join("\n"),
  `\n${emptyBlock}`
);

const fullCard: ThinkingCard = {
  topic: "真正的觉醒是发自内心的渴望",
  initial: "我以为觉醒是顿悟，其实需要练习。",
  kid: "就像学骑车，一开始总要扶着，后来就会了。",
  gap: "不知道「元认知」和「自控力」的区别。",
  analogy: "觉醒像每天早上拉开窗帘，让光照进来。",
  final: "觉醒是一种可以通过刻意练习获得的觉察能力。"
};

const fullBlock = serializeThinkingCard(fullCard);
check("完整卡序列化包含全部标题", THINKING_TITLES.every((t) => fullBlock.includes(`[!${t.callout}] ${t.title}`)), fullBlock);
check("完整卡内容写为引用行", fullBlock.includes("> 真正的觉醒是发自内心的渴望"));
check("多行内容每行加前缀", serializeThinkingCard({ ...EMPTY_THINKING_CARD, topic: "第一行\n第二行" }).includes("> 第一行\n> 第二行"));

// 解析：空骨架
const parsedEmpty = parseThinkingCard(emptyBlock);
check("空骨架可解析", parsedEmpty !== null);
check("空骨架内容为空字符串", parsedEmpty?.topic === "" && parsedEmpty?.final === "");

// 解析：完整卡
const parsed = parseThinkingCard(fullBlock)!;
check("完整卡解析 topic", parsed.topic === fullCard.topic);
check("完整卡解析 initial", parsed.initial === fullCard.initial);
check("完整卡解析 kid", parsed.kid === fullCard.kid);
check("完整卡解析 gap", parsed.gap === fullCard.gap);
check("完整卡解析 analogy", parsed.analogy === fullCard.analogy);
check("完整卡解析 final", parsed.final === fullCard.final);

// 解析：真实 KnowledgeOS 摘抄文件体
const realBody = `## 思考卡片

---

> [!note] Topic
> 

> [!abstract] Initial Understanding
> 

> [!tip] Explanation for a kid
> 

> [!warning] Knowledge Gap
> 

> [!example] Analogy
> 

> [!success] Final Explanation
> 

---
`;
const parsedReal = parseThinkingCard(realBody);
check("真实文件骨架可解析", parsedReal !== null && parsedReal.topic === "");

const realFilled = realBody
  .replace("> [!note] Topic\n> ", "> [!note] Topic\n> 优势取向带来希望")
  .replace("> [!success] Final Explanation\n> ", "> [!success] Final Explanation\n> 换个视角，问题就不同了");
const parsedFilled = parseThinkingCard(realFilled)!;
check("真实文件填充后解析 topic", parsedFilled.topic === "优势取向带来希望");
check("真实文件填充后解析 final", parsedFilled.final === "换个视角，问题就不同了");

// 替换
const withHeading = `---\ncreated: 2026/04/11\n---\n\n${realBody}`;
const replaced = replaceThinkingCard(withHeading, fullCard);
check("替换保留 frontmatter", replaced.startsWith("---\ncreated: 2026/04/11\n---"));
check("替换后包含新内容", replaced.includes("> 真正的觉醒是发自内心的渴望"));
check("替换后无旧内容残留", !replaced.includes("优势取向带来希望"));
check("替换后以结尾分隔线收尾", replaced.trimEnd().endsWith("---"));

const noHeading = "---\nx: 1\n---\n\n## 读书卡片\n\n正文\n";
const appended = replaceThinkingCard(noHeading, fullCard);
check("无标题时追加到末尾", appended.includes("## 思考卡片") && appended.indexOf("## 思考卡片") > appended.indexOf("## 读书卡片"));
check("无标题追加时保留原有正文", appended.startsWith(noHeading.trimEnd()));

// 思考卡片后含教练点评 / dataviewjs / 自定义尾部内容：只能替换思考卡片区域，不能截断后续正文。
const coachBlock = [
  "> [!quote] 教练点评",
  "> ★★★★☆",
  "> **亮点**",
  "> 点评保留",
  ""
].join("\n");
const customTail = [
  "",
  "## 读书卡片",
  "",
  "```dataviewjs",
  "const current = dv.current();",
  "```",
  "",
  "### 自定义说明",
  "",
  "尾部额外段落，替换思考卡片后必须逐字保留。",
  ""
].join("\n");
const prefixBefore = "---\ncreated: 2026/04/11\n---\n\n";
const thinkingWithReviewAndTail = `${prefixBefore}${realBody}\n${coachBlock}${customTail}`;
const replacedWithTail = replaceThinkingCard(thinkingWithReviewAndTail, fullCard);
check(
  "替换思考卡片保留其后教练点评与 dataviewjs/自定义尾文",
  replacedWithTail.startsWith(prefixBefore)
    && replacedWithTail.endsWith(`${coachBlock}${customTail}`)
    && replacedWithTail.includes("> 真正的觉醒是发自内心的渴望")
    && !replacedWithTail.includes("> 优势取向带来希望")
    && (replacedWithTail.match(/^## 思考卡片$/gm) ?? []).length === 1,
  replacedWithTail
);
const thinkingWithTailOnly = `${prefixBefore}${realBody}\n${customTail}`;
const replacedTailOnly = replaceThinkingCard(thinkingWithTailOnly, fullCard);
check(
  "无教练点评时思考卡片后的额外段落不被截断",
  replacedTailOnly.endsWith(customTail)
    && replacedTailOnly.includes("const current = dv.current();")
    && replacedTailOnly.includes("尾部额外段落")
    && replacedTailOnly.startsWith(prefixBefore),
  replacedTailOnly
);
const beforeAndAfter = `${prefixBefore}前方说明\n\n${realBody}\n\n## 附录\n\n后续内容\n`;
const replacedBoth = replaceThinkingCard(beforeAndAfter, fullCard);
check(
  "思考卡片前后正文均按原样保留",
  replacedBoth.startsWith(`${prefixBefore}前方说明\n\n`) && replacedBoth.endsWith("\n\n## 附录\n\n后续内容\n"),
  replacedBoth
);
const crlfThinking = `---\r\ncreated: 1\r\n---\r\n\r\n${realBody.replaceAll("\n", "\r\n")}\r\n${coachBlock.replaceAll("\n", "\r\n")}\r\n`;
const replacedCrlf = replaceThinkingCard(crlfThinking, fullCard);
check(
  "CRLF 思考卡片替换后保留后方点评与换行符",
  replacedCrlf.includes("> 真正的觉醒是发自内心的渴望")
    && replacedCrlf.includes("> [!quote] 教练点评\r\n> ★★★★☆")
    && replacedCrlf.startsWith("---\r\ncreated: 1\r\n---\r\n\r\n"),
  replacedCrlf
);

// 往返一致性
check("解析(序列化(card)) 恒等", JSON.stringify(parseThinkingCard(fullBlock)) === JSON.stringify(fullCard));

console.log("");
if (failures > 0) {
  console.error(`${failures} thinking-card test(s) failed`);
  process.exit(1);
}
console.log("all thinking-card tests passed");
