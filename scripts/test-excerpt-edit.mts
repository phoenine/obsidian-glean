/**
 * 摘抄编辑（列表卡 / 详情信息卡）纯逻辑测试：
 * 草稿字段完整性、章节/页码校验、标签解析与归一化、心情选项与保存载荷。
 * 由 scripts/test-excerpt-edit.mjs 打包后运行。
 */
import {
  collectExcerptEditMoodOptions,
  createExcerptEditDraft,
  parseExcerptNumberInput,
  parseExcerptTagsInput,
  validateExcerptEditDraft
} from "../src/utils/excerpt-edit.ts";

let failures = 0;

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

console.log("摘抄编辑草稿");
const fullDraft = createExcerptEditDraft({
  quote: "原文",
  insight: "感悟",
  chapter: 4,
  page: 0,
  tags: ["# 觉醒", " 行动 ", "觉醒", ""],
  mood: "冷静"
});
check("草稿包含 quote", fullDraft.quote === "原文");
check("草稿包含 insight", fullDraft.insight === "感悟");
check("草稿包含 chapter/page 字符串", fullDraft.chapter === "4" && fullDraft.page === "0");
check("草稿包含归一化标签文本（去 # 去重）", fullDraft.tags === "觉醒, 行动", `got ${JSON.stringify(fullDraft.tags)}`);
check("草稿包含 mood", fullDraft.mood === "冷静");
check("草稿字段集合完整", Object.keys(fullDraft).sort().join(",") === "chapter,insight,mood,page,quote,tags");

const emptyDraft = createExcerptEditDraft({});
check(
  "缺省摘抄生成空草稿",
  emptyDraft.quote === ""
    && emptyDraft.insight === ""
    && emptyDraft.chapter === ""
    && emptyDraft.page === ""
    && emptyDraft.tags === ""
    && emptyDraft.mood === ""
);

console.log("章节 / 页码非负整数校验");
const emptyNumber = parseExcerptNumberInput("", "章节");
check("空字符串视为清空", emptyNumber.ok && emptyNumber.value === undefined);
const blankNumber = parseExcerptNumberInput("   ", "页码");
check("纯空白视为清空", blankNumber.ok && blankNumber.value === undefined);
const nullNumber = parseExcerptNumberInput(null, "章节");
check("null 视为清空", nullNumber.ok && nullNumber.value === undefined);
const undefinedNumber = parseExcerptNumberInput(undefined, "页码");
check("undefined 视为清空", undefinedNumber.ok && undefinedNumber.value === undefined);
const zeroNumber = parseExcerptNumberInput("0", "页码");
check("0 是合法非负整数", zeroNumber.ok && zeroNumber.value === 0);
const paddedNumber = parseExcerptNumberInput(" 12 ", "章节");
check("去除首尾空白后解析数字", paddedNumber.ok && paddedNumber.value === 12);
const numericValue = parseExcerptNumberInput(7, "章节");
check("数字类型直接接受", numericValue.ok && numericValue.value === 7);

for (const bad of ["abc", "-1", "1.5", "1e2", "12abc", " 3 . 5"]) {
  const result = parseExcerptNumberInput(bad, "章节");
  check(
    `拒绝非法章节输入 ${JSON.stringify(bad)}`,
    !result.ok && result.message === "章节需为非负整数",
    JSON.stringify(result)
  );
}
const badPage = parseExcerptNumberInput("99999999999999999999", "页码");
check("拒绝超大页码", !badPage.ok && badPage.message === "页码需为非负整数");
const badNumberType = parseExcerptNumberInput(-2, "页码");
check("拒绝负数类型", !badNumberType.ok && badNumberType.message === "页码需为非负整数");
const badDecimalType = parseExcerptNumberInput(1.5, "章节");
check("拒绝小数类型", !badDecimalType.ok && badDecimalType.message === "章节需为非负整数");

console.log("标签解析");
check(
  "半角逗号 / 中文逗号分隔并归一化",
  parseExcerptTagsInput(" # 觉醒 ，行动, 成长 , , ").join("|") === "觉醒|行动|成长"
);
check(
  "重复标签按首次出现去重",
  parseExcerptTagsInput("ADHD, adhd, ADHD").join("|") === "ADHD|adhd"
);
check("空输入返回空数组", parseExcerptTagsInput("").length === 0);
check("仅符号 / 空白返回空数组", parseExcerptTagsInput(" , # , ， ").length === 0);

console.log("编辑草稿校验与保存载荷");
const missingQuote = validateExcerptEditDraft({ ...emptyDraft, quote: "   " });
check(
  "quote 为空时拒绝并保持原提示",
  !missingQuote.ok && missingQuote.field === "quote" && missingQuote.message === "摘抄内容不能为空"
);
const badChapterDraft = validateExcerptEditDraft({ ...emptyDraft, quote: "有原文", chapter: "-1" });
check(
  "非法章节不提交并给出字段提示",
  !badChapterDraft.ok && badChapterDraft.field === "chapter" && badChapterDraft.message === "章节需为非负整数"
);
const badPageDraft = validateExcerptEditDraft({ ...emptyDraft, quote: "有原文", page: "2.5" });
check(
  "非法页码不提交并给出字段提示",
  !badPageDraft.ok && badPageDraft.field === "page" && badPageDraft.message === "页码需为非负整数"
);

const valid = validateExcerptEditDraft({
  quote: "  真实原文  ",
  insight: "  真实感悟  ",
  chapter: " 06 ",
  page: "",
  tags: "#觉醒，行动, 觉醒,  ",
  mood: " 治愈 "
});
check(
  "合法草稿归一化保存载荷",
  valid.ok
    && valid.value.quote === "真实原文"
    && valid.value.insight === "真实感悟"
    && valid.value.chapter === 6
    && valid.value.page === undefined
    && valid.value.tags.join("|") === "觉醒|行动"
    && valid.value.mood === "治愈",
  JSON.stringify(valid)
);
const cleared = validateExcerptEditDraft({
  quote: "仅原文",
  insight: "",
  chapter: "",
  page: "",
  tags: "",
  mood: ""
});
check(
  "空章节/页码/标签/心情允许并解析为清空值",
  cleared.ok
    && cleared.value.chapter === undefined
    && cleared.value.page === undefined
    && cleared.value.tags.length === 0
    && cleared.value.mood === ""
);

console.log("心情下拉选项");
const moodOptions = collectExcerptEditMoodOptions(
  ["冷静", "警醒", "冷静", " "],
  [{ mood: "冷静" }, { mood: "自定义心情" }, { mood: "" }],
  "当前草稿心情"
);
check(
  "settings.moods + 自定义心情去重并补齐当前值",
  moodOptions.join("|") === "冷静|警醒|自定义心情|当前草稿心情",
  moodOptions.join("|")
);
const presetIncluded = collectExcerptEditMoodOptions(["冷静"], [{ mood: "冷静" }], "治愈");
check("预填心情不在配置中时补齐", presetIncluded.join("|") === "冷静|治愈");

console.log("");
if (failures > 0) {
  console.error(`${failures} excerpt-edit test(s) failed`);
  process.exit(1);
}
console.log("all excerpt-edit tests passed");
