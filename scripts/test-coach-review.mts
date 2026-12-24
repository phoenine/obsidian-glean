/**
 * 教练点评 callout 解析 / 序列化 / 与思考卡片共存。
 */
import {
  parseCoachReview,
  replaceCoachReview,
  scoreToStars,
  serializeCoachReview
} from "../src/utils/coach-review.ts";
import { replaceThinkingCard, type ThinkingCard } from "../src/utils/thinking-card.ts";

let failures = 0;

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

check("4 分四星", scoreToStars(4) === "★★★★☆");
check("3.5 分半星", scoreToStars(3.5) === "★★★½☆");

const review = {
  score: 4,
  praise: "类比已经落到锁龙井上。",
  gaps: "「修补」还停在能不能。",
  questions: ["创伤是被藏起来了，还是被转化了？"]
};
const block = serializeCoachReview(review);
check("标题不含数字分数", block.startsWith("> [!quote] 教练点评\n> ★★★★☆"));
check("含亮点", block.includes("> **亮点**\n> 类比已经落到锁龙井上。"));
check("含可再深挖", block.includes("> **可再深挖**"));
check("含提问列表", block.includes("> - 创伤是被藏起来了，还是被转化了？"));

const parsed = parseCoachReview(`前文\n\n${block}\n`);
check("解析分数", parsed?.score === 4);
check("解析亮点", parsed?.praise === review.praise);
check("解析缺口", parsed?.gaps === review.gaps);
check("解析提问", parsed?.questions[0] === review.questions[0]);

const half = serializeCoachReview({ ...review, score: 3.5 });
check("半星往返", parseCoachReview(half)?.score === 3.5);

const legacy = parseCoachReview("> [!quote] 教练点评 · 8/10\n> 旧的一整段点评。\n");
check("兼容旧 10 分制", legacy?.score === 4 && legacy.praise === "旧的一整段点评。");

const replaced = replaceCoachReview("---\nx: 1\n---\n\n## 思考卡片\n\n---\n", review);
check("无点评时追加到文末", replaced.includes("> [!quote] 教练点评") && replaced.includes(review.praise));
const updated = replaceCoachReview(replaced, { ...review, praise: "新的点评", score: 4.5 });
check("替换已有点评", updated.includes("新的点评") && !updated.includes(review.praise) && updated.includes("★★★★½"));

// 点评后允许有用户手工追加的 Markdown，重复点评不能吞掉它。
const prefix = "---\nx: 1\n---\n\n正文  \n\n";
const tail = "\n\n> [!note] 我的读书笔记\n> 重要补充，不应删除\n\n    保留缩进\n";
const adjacent = prefix + block + tail;
const firstUpdate = replaceCoachReview(adjacent, { ...review, praise: "第一次点评" });
const secondUpdate = replaceCoachReview(firstUpdate, { ...review, praise: "第二次点评" });
check("重复点评保持前文和后续 callout 原样", firstUpdate.startsWith(prefix) && firstUpdate.endsWith(tail) && secondUpdate.startsWith(prefix) && secondUpdate.endsWith(tail));
check("后续 callout 不属于点评", parseCoachReview(firstUpdate)?.questions.length === 1 && parseCoachReview(secondUpdate)?.questions.length === 1);

// 兼容旧实现已去掉空行的相邻 callout，避免再次点评时删除用户内容。
const joined = prefix + block + tail.slice(1);
const repaired = replaceCoachReview(joined, { ...review, praise: "修复点评" });
check("紧接的独立 callout 不被覆盖", repaired.endsWith(tail) && parseCoachReview(joined)?.questions.length === 1);

// Windows / 同步后的 CRLF 笔记也必须更新而非追加重复点评。
const crlf = adjacent.replaceAll("\n", "\r\n");
const crlfUpdated = replaceCoachReview(crlf, { ...review, praise: "CRLF 点评" });
check("CRLF 点评可解析", parseCoachReview(crlf)?.praise === review.praise);
check("CRLF 更新保留换行符、前后正文且不重复", crlfUpdated === (prefix + serializeCoachReview({ ...review, praise: "CRLF 点评" }) + tail).replaceAll("\n", "\r\n"));

const card: ThinkingCard = {
  topic: "主题A",
  initial: "",
  kid: "",
  gap: "",
  analogy: "",
  final: "结论"
};
const withReview = `---\ncreated: 1\n---\n\n## 思考卡片\n\n---\n\n> [!note] Topic\n> 旧主题\n\n---\n\n${block}\n`;
const thinkingReplaced = replaceThinkingCard(withReview, card);
check("写思考卡片保留点评", thinkingReplaced.includes("> [!quote] 教练点评") && thinkingReplaced.includes(review.praise));
check("写思考卡片更新主题", thinkingReplaced.includes("> 主题A") && !thinkingReplaced.includes("旧主题"));
check("点评仍在思考卡片之后", thinkingReplaced.indexOf("## 思考卡片") < thinkingReplaced.indexOf("教练点评"));

console.log("");
if (failures > 0) {
  console.error(`${failures} coach-review test(s) failed`);
  process.exit(1);
}
console.log("all coach-review tests passed");
