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
