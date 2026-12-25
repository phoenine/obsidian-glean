/**
 * 摘抄编辑（列表卡 / 详情信息卡）纯逻辑测试：
 * 草稿字段完整性、章节/页码校验、标签解析与归一化、心情选项与保存载荷。
 * 由 scripts/test-excerpt-edit.mjs 打包后运行。
 */
import {
  applyExcerptUpdatesToSnapshot,
  collectExcerptEditMoodOptions,
  createExcerptEditDraft,
  createExcerptEditSnapshotFromExcerpt,
  ExcerptEditSessionStore,
  getExcerptEditLegacyWarnings,
  parseExcerptNumberInput,
  parseExcerptTagsInput,
  reconcileExcerptEditPointers,
  validateExcerptEditDraft,
  validateExcerptEditSession
} from "../src/utils/excerpt-edit.ts";
import { parseFrontmatterEntries, splitFrontmatter } from "../src/utils/frontmatter.ts";
import { parseExcerptEditSnapshot, validateExcerptUpdateCandidate } from "../src/utils/excerpt-frontmatter.ts";
import { filterExcerpts, resolveExcerptMoodFilter } from "../src/utils/view-logic.ts";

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

console.log("编辑会话：共享草稿 / 仅提交改动字段 / 旧值提示");
const oldCardSnapshot = {
  quote: "旧卡原文",
  insight: "",
  chapter: "序章",
  page: "iv",
  tags: ["A，B"],
  mood: "冷静"
};
const oldSessionStore = new ExcerptEditSessionStore();
const oldSession = oldSessionStore.open("读书卡片/旧卡.md", oldCardSnapshot);
check(
  "旧卡草稿保留非数字章节 / 页码与含逗号单标签",
  oldSession.draft.chapter === "序章"
    && oldSession.draft.page === "iv"
    && oldSession.draft.tags === "A，B"
    && oldSession.draft.mood === "冷静",
  JSON.stringify(oldSession.draft)
);
oldSession.draft.mood = "治愈";
const oldValidation = validateExcerptEditSession(oldSession);
check(
  "只改心情时仅提交 mood 字段",
  oldValidation.ok
    && oldValidation.changes.changed.join(",") === "mood"
    && JSON.stringify(oldValidation.changes.updates) === JSON.stringify({ mood: "治愈" }),
  JSON.stringify(oldValidation)
);
const oldWarnings = getExcerptEditLegacyWarnings(oldCardSnapshot, oldSession.draft);
check(
  "旧值无法用新控件表示时给出明确提示",
  oldWarnings.length === 3
    && oldWarnings.some((warning) => warning.includes("序章"))
    && oldWarnings.some((warning) => warning.includes("iv"))
    && oldWarnings.some((warning) => warning.includes("A，B")),
  oldWarnings.join("|")
);

const editSession = new ExcerptEditSessionStore().open("读书卡片/新卡.md", {
  quote: "原文",
  insight: "旧感悟",
  chapter: "", page: "5", tags: ["旧标签"], mood: "冷静"
});
editSession.draft.quote = " 更新原文 ";
editSession.draft.chapter = " 12 ";
editSession.draft.page = "";
editSession.draft.tags = "# 新标签，行动, 新标签, ";
editSession.draft.mood = "治愈";
const multiValidation = validateExcerptEditSession(editSession);
check(
  "多字段改动时仅提交实际改动字段并归一化",
  multiValidation.ok
    && multiValidation.changes.changed.join(",") === "quote,chapter,page,tags,mood"
    && multiValidation.changes.updates.quote === "更新原文"
    && multiValidation.changes.updates.chapter === 12
    && multiValidation.changes.updates.page === undefined
    && JSON.stringify(multiValidation.changes.updates.tags) === JSON.stringify(["新标签", "行动"])
    && multiValidation.changes.updates.mood === "治愈"
    && !("insight" in multiValidation.changes.updates)
    && "page" in multiValidation.changes.updates,
  JSON.stringify(multiValidation)
);
editSession.draft.quote = "  ";
const emptyQuoteSession = validateExcerptEditSession(editSession);
check(
  "改动 quote 为空时仍拒绝",
  !emptyQuoteSession.ok && emptyQuoteSession.field === "quote" && emptyQuoteSession.message === "摘抄内容不能为空"
);
editSession.draft.page = "2.5";
editSession.draft.quote = "更新原文";
const badPageSession = validateExcerptEditSession(editSession);
check(
  "改动的非法页码拒绝提交",
  !badPageSession.ok && badPageSession.field === "page" && badPageSession.message === "页码需为非负整数"
);

const rawSnapshotDraft = createExcerptEditDraft({
  quote: "解析后旧值",
  insight: "",
  chapter: 3,
  page: 9,
  tags: ["归一化标签"],
  mood: "冷静",
  rawEditSnapshot: oldCardSnapshot
});
check(
  "草稿优先采用原始快照（供旧值保留）",
  rawSnapshotDraft.chapter === "序章" && rawSnapshotDraft.page === "iv" && rawSnapshotDraft.tags === "A，B"
);
const fallbackSnapshot = createExcerptEditSnapshotFromExcerpt({
  quote: "q",
  insight: "i",
  chapter: 3,
  page: 9,
  tags: ["# 标签", "标签"],
  mood: "冷静"
});
check(
  "无原始快照时回退解析后字段",
  fallbackSnapshot.chapter === "3"
    && fallbackSnapshot.page === "9"
    && fallbackSnapshot.tags.join("|") === "标签"
);

console.log("编辑会话：共享 / 延迟保存 / 重复提交保护");
const store = new ExcerptEditSessionStore();
const sessionA = store.open("A.md", oldCardSnapshot);
const reopenedA = store.open("A.md", { ...oldCardSnapshot, quote: "另一快照" });
check("同一路径共用同一个会话", reopenedA === sessionA && sessionA.draft.quote === "旧卡原文");
sessionA.draft.page = "10";
const begunA = store.beginSave("A.md");
const duplicateBegin = store.beginSave("A.md");
check("同一会话保存中不会重复提交", begunA === sessionA && duplicateBegin === null);
store.discard("A.md");
const sessionB = store.open("B.md", { ...oldCardSnapshot, quote: "B 原文" });
sessionB.draft.quote = "B 草稿";
const completedA = store.finishSave(sessionA);
check(
  "延迟保存 A 返回时不清掉新打开的 B 草稿",
  completedA === "stale"
    && store.get("B.md") === sessionB
    && store.get("B.md")?.draft.quote === "B 草稿"
    && store.has("A.md") === false
);
store.failSave(sessionB, "保存冲突");
check(
  "保存失败保留草稿与会话并记录错误",
  store.get("B.md") === sessionB && sessionB.saving === false && sessionB.draft.quote === "B 草稿" && sessionB.error === "保存冲突"
);
const success = store.beginSave("B.md");
check(
  "失败后可再次提交且成功后清理对应会话",
  success === sessionB && store.finishSave(sessionB) === "cleared" && store.get("B.md") === undefined
);

console.log("编辑会话：保存期间继续输入 / 重命名 / 快照合并");
const typingStore = new ExcerptEditSessionStore();
const typingSession = typingStore.open("typing.md", {
  quote: "原文",
  insight: "",
  chapter: "",
  page: "2",
  tags: [],
  mood: "冷静"
});
typingSession.draft.page = "3";
const typingFirst = typingStore.beginSave(typingSession);
typingSession.draft.page = "4";
const typingResult = typingStore.finishSave(typingSession, { page: 3 });
check(
  "保存期间继续输入会保留新草稿并更新已保存快照",
  typingFirst === typingSession
    && typingResult === "kept-newer-draft"
    && typingStore.get("typing.md") === typingSession
    && typingSession.saving === false
    && typingSession.draft.page === "4"
    && typingSession.baselineDraft.page === "3"
    && typingSession.rawBaseline.page === "3",
  JSON.stringify({ result: typingResult, session: typingSession })
);
const typingNext = validateExcerptEditSession(typingSession);
check(
  "保存期间新输入在下次保存时仅提交新值",
  typingNext.ok
    && typingNext.changes.changed.join(",") === "page"
    && typingNext.changes.updates.page === 4,
  JSON.stringify(typingNext)
);
typingStore.beginSave(typingSession);
const typingFinish = typingStore.finishSave(typingSession, { page: 4 });
check(
  "再次保存成功并清理会话",
  typingFinish === "cleared" && typingStore.get("typing.md") === undefined
);

const renameStore = new ExcerptEditSessionStore();
const renameSession = renameStore.open("old.md", oldCardSnapshot);
renameSession.draft.page = "5";
const renameValidation = validateExcerptEditSession(renameSession);
renameStore.beginSave(renameSession);
renameStore.rename("old.md", "new.md");
const renameFinish = renameStore.finishSave(renameSession, renameValidation.ok ? renameValidation.changes.updates : {});
check(
  "保存中重命名后按会话对象成功收尾并清理新路径",
  renameFinish === "cleared"
    && renameStore.has("new.md") === false
    && renameSession.saving === false
    && renameSession.path === "new.md",
  JSON.stringify({ finish: renameFinish, saving: renameSession.saving, path: renameSession.path })
);
const reopenedAfterRename = renameStore.open("new.md", { ...oldCardSnapshot, page: "8" });
reopenedAfterRename.draft.quote = "重命名后继续编辑";
const reopenedValidation = validateExcerptEditSession(reopenedAfterRename);
const reopenedStarted = renameStore.beginSave(reopenedAfterRename);
check(
  "重命名后新路径可继续编辑并提交",
  reopenedValidation.ok && reopenedStarted === reopenedAfterRename
);
renameStore.finishSave(reopenedAfterRename, reopenedValidation.ok ? reopenedValidation.changes.updates : {});
check("重命名后新路径保存完成清理", renameStore.has("new.md") === false);

const failRenameSession = renameStore.open("old2.md", oldCardSnapshot);
renameStore.beginSave(failRenameSession);
renameStore.rename("old2.md", "new2.md");
const failedRename = renameStore.failSave(failRenameSession, "保存失败");
check(
  "保存中重命名失败后会话迁到新路径且 saving 复位",
  failedRename === true
    && renameStore.get("new2.md") === failRenameSession
    && failRenameSession.saving === false
    && failRenameSession.path === "new2.md"
);
const retryStarted = renameStore.beginSave(failRenameSession);
const retryFinished = renameStore.finishSave(failRenameSession, {});
check(
  "重命名失败会话可重试并成功清理",
  retryStarted === failRenameSession && retryFinished === "cleared" && renameStore.has("new2.md") === false
);

const mergedSnapshot = applyExcerptUpdatesToSnapshot(
  { quote: "保留", insight: "", chapter: "序章", page: "iv", tags: ["A，B"], mood: "冷静" },
  { chapter: undefined, page: 5, tags: ["# 新标签", "新标签"], mood: "" }
);
check(
  "已保存字段合并进初始快照且不触碰未提交字段",
  mergedSnapshot.quote === "保留"
    && mergedSnapshot.chapter === ""
    && mergedSnapshot.page === "5"
    && JSON.stringify(mergedSnapshot.tags) === JSON.stringify(["新标签"])
    && mergedSnapshot.mood === ""
    && JSON.stringify(mergedSnapshot).includes("序章") === false,
  JSON.stringify(mergedSnapshot)
);

console.log("编辑指针同步与失效心情筛选");
const reconciled = reconcileExcerptEditPointers(
  { inlineEditPath: "A.md", detailEditPath: "A.md" },
  { activeDetailPath: "B.md", visiblePaths: ["B.md"] }
);
check(
  "筛选切到 B 后清理 A 的编辑指针",
  reconciled.state.inlineEditPath === null
    && reconciled.state.detailEditPath === null
    && reconciled.discardedPaths.includes("A.md")
);
const kept = reconcileExcerptEditPointers(
  { inlineEditPath: "A.md", detailEditPath: "B.md" },
  { activeDetailPath: "B.md", visiblePaths: ["A.md", "B.md"] }
);
check(
  "仍可见且仍活动的编辑态保持不变",
  kept.state.inlineEditPath === "A.md" && kept.state.detailEditPath === "B.md" && kept.discardedPaths.length === 0
);
const sceneStore = new ExcerptEditSessionStore();
const sceneSessionA = sceneStore.open("A.md", oldCardSnapshot);
const sceneSessionB = sceneStore.open("B.md", { ...oldCardSnapshot, quote: "B 原文" });
sceneSessionB.draft.quote = "B 未保存草稿";
const switched = reconcileExcerptEditPointers(
  { inlineEditPath: null, detailEditPath: "A.md" },
  { activeDetailPath: "B.md", visiblePaths: ["A.md", "B.md"] }
);
for (const path of switched.discardedPaths) sceneStore.discard(path);
check(
  "活动路径由 A 切到 B 时清理 A 会话且保留 B 草稿",
  switched.state.detailEditPath === null
    && sceneStore.get("A.md") === undefined
    && sceneStore.get("B.md") === sceneSessionB
    && sceneSessionB.draft.quote === "B 未保存草稿"
);
check("已切换的 A 会话引用不再匹配当前会话", sceneStore.finishSave(sceneSessionA) === "stale");

const clearedExcerpts = [
  { path: "A.md", mood: "成长" },
  { path: "B.md" },
  { path: "C.md", mood: "冷静" }
];
const resolvedFilter = resolveExcerptMoodFilter("唯一自定义心情", ["冷静", "成长"], clearedExcerpts);
check("失效心情筛选在计算前回退为 all", resolvedFilter === "all");
check(
  "回退后同一轮筛选结果包含全部卡片",
  filterExcerpts(clearedExcerpts, { query: "", bookFilter: "all", moodFilter: resolvedFilter }).length === 3
);
check(
  "仍存在的自定义心情筛选保持有效",
  resolveExcerptMoodFilter("成长", ["冷静", "成长"], clearedExcerpts) === "成长"
);

console.log("候选内容严格复解析校验");
const candidateOriginalContent = [
  "---",
  "created: 2026/04/20",
  "book_key: super-parenting",
  "quote: hello",
  'book: "[[《分心的孩子这样教》]]"',
  "insight:",
  "chapter:",
  "page:",
  "tags:",
  "mood: old",
  "custom:",
  "  nested:",
  "    a: 1",
  "---",
  "",
  "## 正文",
  "",
  "保留",
  ""
].join("\n");
const candidateOriginal = parseFrontmatterEntries(candidateOriginalContent);
const candidateOriginalSplit = splitFrontmatter(candidateOriginalContent);
const candidateSnapshotResult = parseExcerptEditSnapshot(candidateOriginalContent);
check(
  "候选校验准备数据解析成功",
  candidateOriginal.ok
    && candidateOriginalSplit.ok
    && candidateSnapshotResult.ok
    && candidateSnapshotResult.snapshot !== undefined
);
if (candidateOriginal.ok && candidateOriginalSplit.ok && candidateSnapshotResult.ok && candidateSnapshotResult.snapshot) {
  const validCandidate = [
    "---",
    "created: 2026/04/20",
    "book_key: super-parenting",
    "quote: hello",
    'book: "[[《分心的孩子这样教》]]"',
    "insight:",
    "chapter:",
    "page:",
    "tags:",
    "mood: new",
    "custom:",
    "  nested:",
    "    a: 1",
    "---",
    "",
    "## 正文",
    "",
    "保留",
    ""
  ].join("\n");
  const validationBase = {
    original: candidateOriginal,
    originalSnapshot: candidateSnapshotResult.snapshot,
    originalBody: candidateOriginalSplit.body,
    normalized: { mood: "new" }
  };
  check("合法候选内容校验通过", validateExcerptUpdateCandidate({ ...validationBase, candidateContent: validCandidate }).ok);
  const brokenCandidate = validateExcerptUpdateCandidate({
    ...validationBase,
    candidateContent: validCandidate.replace("mood: new", "mood: [broken")
  });
  check(
    "候选内容 YAML 解析失败拒绝",
    !brokenCandidate.ok && brokenCandidate.error.includes("候选 frontmatter 无法严格解析"),
    JSON.stringify(brokenCandidate)
  );
  const wrongValueCandidate = validateExcerptUpdateCandidate({
    ...validationBase,
    candidateContent: validCandidate.replace("mood: new", "mood: other")
  });
  check(
    "候选修改后的字段值不符拒绝",
    !wrongValueCandidate.ok && wrongValueCandidate.error.includes("字段值与预期不一致"),
    JSON.stringify(wrongValueCandidate)
  );
  const missingFieldCandidate = validateExcerptUpdateCandidate({
    ...validationBase,
    candidateContent: validCandidate.replace("book_key: super-parenting\n", "")
  });
  check(
    "候选丢失未编辑字段拒绝",
    !missingFieldCandidate.ok && missingFieldCandidate.error.includes("丢失未编辑字段"),
    JSON.stringify(missingFieldCandidate)
  );
  const changedUntouchedCandidate = validateExcerptUpdateCandidate({
    ...validationBase,
    candidateContent: validCandidate.replace("book_key: super-parenting", "book_key: changed")
  });
  check(
    "候选未编辑字段值变化拒绝",
    !changedUntouchedCandidate.ok && changedUntouchedCandidate.error.includes("未编辑字段"),
    JSON.stringify(changedUntouchedCandidate)
  );
  const changedBodyCandidate = validateExcerptUpdateCandidate({
    ...validationBase,
    candidateContent: validCandidate.replace("保留", "被改")
  });
  check(
    "候选正文变化拒绝",
    !changedBodyCandidate.ok && changedBodyCandidate.error.includes("候选正文与原文不一致"),
    JSON.stringify(changedBodyCandidate)
  );
}

console.log("");
if (failures > 0) {
  console.error(`${failures} excerpt-edit test(s) failed`);
  process.exit(1);
}
console.log("all excerpt-edit tests passed");
