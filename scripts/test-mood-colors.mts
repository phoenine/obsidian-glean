/**
 * Item 61 设置页优化：移除废弃项 + 心情与颜色可配置
 * 纯逻辑 / 迁移 / 对比度 / 聚合统计配色 / 静态结构断言测试。
 */
import { readFile } from "node:fs/promises";
import { normalizeSettings, DEFAULT_SETTINGS } from "../src/settings.ts";
import {
  CUSTOM_MOOD_PALETTE,
  DEFAULT_MOOD_COLORS,
  DEFAULT_MOOD_NAMES,
  MOOD_COLOR_SWATCHES,
  UNSET_MOOD_DOT_DARK,
  UNSET_MOOD_DOT_LIGHT,
  autoMoodColor,
  buildMoodColorsRecord,
  buildMoodPaletteMap,
  contrastRatio,
  defaultMoodOptions,
  deriveMoodPalette,
  getMoodPalettePair,
  getMoodPalettePairForColor,
  getMoodPalettePairForMood,
  isValidHexColor,
  lookupMoodPalette,
  mixHexColors,
  moodOptionsFromSettings,
  moodPaletteStyleVars,
  normalizeHexColor,
  resolveMoodColor,
  resolveMoodColors,
  suggestMoodColor,
  suggestMoodName,
  validateMoodRows
} from "../src/utils/mood-colors.ts";
import { aggregateMoods, resolveMoodPaletteMap } from "../src/utils/explore-logic.ts";
import { buildMoodDistribution, computeReadingStats } from "../src/utils/stats-logic.ts";
import type { Excerpt } from "../src/types.ts";

let failures = 0;
let assertions = 0;

function check(name: string, condition: boolean, detail?: string): void {
  assertions += 1;
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? `\n  ${detail}` : ""}`);
  }
}

function excerpt(overrides: Partial<Excerpt>): Excerpt {
  return {
    file: null as unknown as Excerpt["file"],
    path: overrides.path ?? "读书记录/文章摘要_测试.md",
    ...overrides
  };
}

const isHex = (value: unknown): boolean => /^#[0-9a-f]{6}$/.test(String(value));

console.log("颜色校验与规范化");
check("6 位 hex 归一化为小写（去首尾空白）", normalizeHexColor(" #3E84E6 ") === "#3e84e6");
check("3 位 hex 展开为 6 位", normalizeHexColor("#AbC") === "#aabbcc");
const invalidColors: unknown[] = ["", "   ", "red", "#12", "#1234", "#12345g", "rgb(0,0,0)", "var(--x)", "url(javascript:1)", "#fff;background:red", null, undefined, 123, {}, []];
check(
  "非 #RGB/#RRGGBB 输入全部拒绝",
  invalidColors.every((value) => normalizeHexColor(value) === null && !isValidHexColor(value))
);
check("isValidHexColor 接受合法颜色", isValidHexColor("#3e84e6") && isValidHexColor("#fff"));
check("颜色混合按权重计算", mixHexColors("#000000", "#ffffff", 0.5) === "#808080" && mixHexColors("#112233", "#ffffff", 1) === "#112233");
check("WCAG 对比度：黑白 21:1、同色 1:1", contrastRatio("#000000", "#ffffff") > 20.9 && contrastRatio("#ffffff", "#ffffff") === 1);
check("非法颜色计算对比度会抛错", (() => {
  let threw = false;
  try {
    contrastRatio("not-a-color", "#ffffff");
  } catch {
    threw = true;
  }
  return threw;
})());

console.log("默认 5 色保持定稿方案 A");
check("默认颜色表与定稿 5 色一致", DEFAULT_MOOD_NAMES.join(",") === "冷静,警醒,成长,认知,治愈"
  && DEFAULT_MOOD_COLORS["冷静"] === "#3e84e6"
  && DEFAULT_MOOD_COLORS["警醒"] === "#e35c5c"
  && DEFAULT_MOOD_COLORS["成长"] === "#d9941e"
  && DEFAULT_MOOD_COLORS["认知"] === "#9b62cc"
  && DEFAULT_MOOD_COLORS["治愈"] === "#269ea1");
check("DEFAULT_SETTINGS 使用默认 5 心情与配色", DEFAULT_SETTINGS.moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
  && DEFAULT_MOOD_NAMES.every((name) => DEFAULT_SETTINGS.moodColors[name] === DEFAULT_MOOD_COLORS[name]));
check("预设色板包含默认 5 色与全部自动备用色", MOOD_COLOR_SWATCHES.length === DEFAULT_MOOD_NAMES.length + CUSTOM_MOOD_PALETTE.length
  && DEFAULT_MOOD_NAMES.every((name) => MOOD_COLOR_SWATCHES.includes(DEFAULT_MOOD_COLORS[name]))
  && CUSTOM_MOOD_PALETTE.every((color) => MOOD_COLOR_SWATCHES.includes(color)));
check("自定义自动色板与默认 5 色不重复", CUSTOM_MOOD_PALETTE.every((color) => !Object.values(DEFAULT_MOOD_COLORS).includes(color)));

const expectedDarkDots: Record<string, string> = {
  "冷静": "#74b0fc",
  "警醒": "#f78585",
  "成长": "#f0b751",
  "认知": "#c694ed",
  "治愈": "#5cccd0"
};
for (const name of DEFAULT_MOOD_NAMES) {
  const pair = getMoodPalettePair(name, DEFAULT_MOOD_COLORS[name]);
  check(
    `默认心情「${name}」浅/深色色点保持定稿 token`,
    pair.light.dot === DEFAULT_MOOD_COLORS[name] && pair.dark.dot === expectedDarkDots[name],
    JSON.stringify(pair)
  );
  check(
    `默认心情「${name}」浅色卡片底/边框/文字合法且文字达 WCAG AA`,
    [pair.light.dot, pair.light.bg, pair.light.border, pair.light.text].every(isHex)
      && contrastRatio(pair.light.text, pair.light.bg) >= 4.5
      && contrastRatio(pair.light.text, "#ffffff") >= 4.5
      && contrastRatio(pair.light.text, "#fbfcf8") >= 4.5,
    JSON.stringify(pair.light)
  );
  check(
    `默认心情「${name}」深色卡片底/边框/文字/色点达 WCAG AA`,
    [pair.dark.dot, pair.dark.bg, pair.dark.border, pair.dark.text].every(isHex)
      && contrastRatio(pair.dark.text, pair.dark.bg) >= 4.5
      && contrastRatio(pair.dark.text, "#222923") >= 4.5
      && contrastRatio(pair.dark.dot, "#222923") >= 4.5,
    JSON.stringify(pair.dark)
  );
}
check("中文默认心情「成长」仍为暖琥珀色系", getMoodPalettePair("成长", "#d9941e").light.dot === "#d9941e"
  && getMoodPalettePair("成长", "#d9941e").light.text === "#8f5407");

console.log("任意自定义颜色的浅/深色可读配色派生");
for (const color of ["#ff8800", "#111111", "#fefefe", "#00a86b", "#7a3bd6", "#e0b0ff"]) {
  const light = deriveMoodPalette(color, "light");
  const dark = deriveMoodPalette(color, "dark");
  check(
    `派生配色 ${color} 浅色可读且保持配置主色`,
    light.dot === color
      && [light.dot, light.bg, light.border, light.text].every(isHex)
      && contrastRatio(light.text, light.bg) >= 4.5
      && contrastRatio(light.text, "#ffffff") >= 4.5
      && contrastRatio(light.text, "#fbfcf8") >= 4.5,
    JSON.stringify(light)
  );
  check(
    `派生配色 ${color} 深色可读且色点/文字达 AA`,
    [dark.dot, dark.bg, dark.border, dark.text].every(isHex)
      && contrastRatio(dark.text, dark.bg) >= 4.5
      && contrastRatio(dark.text, "#222923") >= 4.5
      && contrastRatio(dark.dot, "#222923") >= 4.5,
    JSON.stringify(dark)
  );
}
check("派生函数拒绝非法主色", (() => {
  let threw = false;
  try {
    deriveMoodPalette("not-a-color", "light");
  } catch {
    threw = true;
  }
  return threw;
})());
check("仅凭颜色取配色保持主色", getMoodPalettePairForColor("#FF8800").light.dot === "#ff8800"
  && isHex(getMoodPalettePairForColor("#FF8800").dark.dot));
const styleVars = moodPaletteStyleVars(getMoodPalettePairForMood("专注", { "专注": "#ff8800" }));
check(
  "CSS 变量注入值全部为合法 hex（无任意字符串/分号/var）",
  Object.keys(styleVars).length === 8
    && Object.values(styleVars).every((value) => isHex(value))
    && styleVars["--zz-mood-light-dot"] === "#ff8800"
    && Object.values(styleVars).every((value) => !/[;{}()]/.test(value))
    && styleVars["--zz-mood-dark-dot"] === getMoodPalettePair("专注", "#ff8800").dark.dot
);

console.log("normalizeSettings 旧格式 / 新格式迁移");
const legacyNormalized = normalizeSettings({
  booksFolder: "我的书",
  excerptsFolder: "我的摘抄",
  moods: ["冷静", "专注"],
  homeFile: "Custom/Home.base",
  includeThinkingCallouts: false
});
check(
  "旧 moods:string[] 保留名称并映射默认色 + 未知名称自动色",
  legacyNormalized.moods.join(",") === "冷静,专注"
    && legacyNormalized.moodColors["冷静"] === "#3e84e6"
    && isHex(legacyNormalized.moodColors["专注"])
    && !Object.values(DEFAULT_MOOD_COLORS).includes(legacyNormalized.moodColors["专注"]),
  JSON.stringify(legacyNormalized.moodColors)
);
check(
  "旧数据其他设置不受心情迁移影响",
  legacyNormalized.booksFolder === "我的书"
    && legacyNormalized.excerptsFolder === "我的摘抄"
    && legacyNormalized.includeThinkingCallouts === false
    && legacyNormalized.homeFile === "Custom/Home.base"
    && legacyNormalized.includeDataviewSection === true
    && legacyNormalized.aiModel.runtime === "openai-compatible"
);
check(
  "未知自定义心情自动配色稳定可复现",
  normalizeSettings({ moods: ["专注"] }).moodColors["专注"] === legacyNormalized.moodColors["专注"]
);
const legacyComma = normalizeSettings({ moods: " 冷静，警醒 , 专注 " });
check(
  "旧逗号字符串 moods 兼容解析",
  legacyComma.moods.join(",") === "冷静,警醒,专注"
    && legacyComma.moodColors["冷静"] === "#3e84e6"
    && legacyComma.moodColors["警醒"] === "#e35c5c"
    && isHex(legacyComma.moodColors["专注"])
);
const legacyMissing = normalizeSettings({ booksFolder: "Books" });
check(
  "缺少 moods 时回退默认 5 项与默认配色",
  legacyMissing.moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
    && DEFAULT_MOOD_NAMES.every((name) => legacyMissing.moodColors[name] === DEFAULT_MOOD_COLORS[name])
);
const newNormalized = normalizeSettings({
  moods: ["冷静", "专注", "顿悟"],
  moodColors: {
    "冷静": "#112233",
    "专注": "#FF8800",
    "顿悟": "not-a-color",
    "未配置": "#000000"
  }
});
check(
  "新格式 moods + moodColors 保留自定义颜色并归一化小写",
  newNormalized.moods.join(",") === "冷静,专注,顿悟"
    && newNormalized.moodColors["冷静"] === "#112233"
    && newNormalized.moodColors["专注"] === "#ff8800"
);
check(
  "新格式非法颜色回退自动色、未配置项不写入",
  isHex(newNormalized.moodColors["顿悟"])
    && newNormalized.moodColors["顿悟"] !== "not-a-color"
    && !Object.prototype.hasOwnProperty.call(newNormalized.moodColors, "未配置")
    && Object.keys(newNormalized.moodColors).join(",") === "冷静,专注,顿悟"
);
check(
  "默认心情配置了非法颜色时回退定稿默认色",
  normalizeSettings({ moods: ["冷静"], moodColors: { "冷静": "red" } }).moodColors["冷静"] === "#3e84e6"
);
const dedupNormalized = normalizeSettings({ moods: [" 冷静 ", "冷静", "", "  ", "警醒"] });
check(
  "空名称 / 重复名称归一化时去重过滤",
  dedupNormalized.moods.join(",") === "冷静,警醒"
    && Object.keys(dedupNormalized.moodColors).join(",") === "冷静,警醒"
);
check(
  "空 moods 数组回退默认 5 项",
  normalizeSettings({ moods: [] }).moods.join(",") === DEFAULT_MOOD_NAMES.join(",")
);
const objectItemNormalized = normalizeSettings({
  moods: [{ name: "专注", color: "#123456" }, { mood: "冷静", color: "#ABCDEF" }]
});
check(
  "兼容 { name, color } 对象数组结构",
  objectItemNormalized.moods.join(",") === "专注,冷静"
    && objectItemNormalized.moodColors["专注"] === "#123456"
    && objectItemNormalized.moodColors["冷静"] === "#abcdef"
);
const roundTrip = normalizeSettings(JSON.parse(JSON.stringify(newNormalized)));
check(
  "自定义心情颜色保存（序列化）后读取保持",
  JSON.stringify(roundTrip.moods) === JSON.stringify(newNormalized.moods)
    && JSON.stringify(roundTrip.moodColors) === JSON.stringify(newNormalized.moodColors)
);
check(
  "normalizeSettings 不污染 DEFAULT_SETTINGS 默认值",
  DEFAULT_SETTINGS.moods.length === 5
    && DEFAULT_SETTINGS.moodColors["冷静"] === "#3e84e6"
    && !Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS.moodColors, "专注")
);
check(
  "隐藏字段 homeFile 缺键/空值保持基线默认值且保留旧值",
  DEFAULT_SETTINGS.homeFile === "Database/藏书阁.base"
    && normalizeSettings({}).homeFile === "Database/藏书阁.base"
    && normalizeSettings({ homeFile: "   " }).homeFile === "Database/藏书阁.base"
    && normalizeSettings({ homeFile: "Legacy/Home.base" }).homeFile === "Legacy/Home.base"
);
const protoMoodColors: Record<string, string> = {};
Object.defineProperty(protoMoodColors, "__proto__", {
  value: "#123456",
  enumerable: true,
  writable: true,
  configurable: true
});
protoMoodColors["专注"] = "#ff8800";
const protoNormalized = normalizeSettings({ moods: ["__proto__", "专注"], moodColors: protoMoodColors });
check(
  "__proto__ 心情键颜色不丢失且不污染原型",
  Object.prototype.hasOwnProperty.call(protoNormalized.moodColors, "__proto__")
    && protoNormalized.moodColors["__proto__"] === "#123456"
    && protoNormalized.moodColors["专注"] === "#ff8800"
    && Object.getPrototypeOf(protoNormalized.moodColors) === Object.prototype
    && ({} as Record<string, unknown>).polluted === undefined
);

console.log("自定义自动配色、校验与设置页编辑行");
check("自动配色确定且为合法 hex", autoMoodColor("专注") === autoMoodColor("专注") && isHex(autoMoodColor("专注")));
check(
  "批量自动配色互不撞色且避开默认 5 色",
  (() => {
    const resolved = resolveMoodColors(["专注", "顿悟", "复盘"], {});
    const values = Object.values(resolved);
    return values.every(isHex)
      && new Set(values).size === 3
      && values.every((color) => !Object.values(DEFAULT_MOOD_COLORS).includes(color));
  })()
);
check(
  "配置色优先于自动色；旧自定义配色避开已占用颜色",
  resolveMoodColors(["专注"], { "专注": "#c94f8a" })["专注"] === "#c94f8a"
    && resolveMoodColor("未知心情", { "其他": "#c94f8a" }) !== "#c94f8a"
    && isHex(resolveMoodColor("未知心情", { "其他": "#c94f8a" }))
);
check("resolveMoodColor 默认 5 色保持配置色", resolveMoodColor("成长") === "#d9941e");
check(
  "validateMoodRows 合法行通过并归一化颜色",
  (() => {
    const result = validateMoodRows([
      { name: "冷静", color: "#3e84e6" },
      { name: "专注", color: "#FF8800" }
    ]);
    return result.ok
      && result.generalError === null
      && result.rowErrors.every((error) => error === "")
      && result.options.map((option) => `${option.name}:${option.color}`).join(",") === "冷静:#3e84e6,专注:#ff8800";
  })()
);
check("validateMoodRows 空名称提示且不通过", (() => {
  const result = validateMoodRows([{ name: "  ", color: "#3e84e6" }]);
  return !result.ok && result.rowErrors[0].includes("不能为空");
})());
check("validateMoodRows 重复名称提示且不通过", (() => {
  const result = validateMoodRows([
    { name: "专注", color: "#3e84e6" },
    { name: " 专注 ", color: "#ff8800" }
  ]);
  return !result.ok && result.rowErrors[0].includes("重复") && result.rowErrors[1].includes("重复");
})());
check("validateMoodRows 非法颜色提示且不通过", (() => {
  const result = validateMoodRows([{ name: "专注", color: "red" }]);
  return !result.ok && result.rowErrors[0].includes("颜色");
})());
check("validateMoodRows 空列表提示至少保留一个", (() => {
  const result = validateMoodRows([]);
  return !result.ok && result.generalError === "至少保留一个心情";
})());
check(
  "设置行映射默认/自定义颜色",
  (() => {
    const rows = moodOptionsFromSettings(["冷静", "专注"], { "专注": "#ff8800" });
    return rows.length === 2
      && rows[0].name === "冷静" && rows[0].color === "#3e84e6"
      && rows[1].name === "专注" && rows[1].color === "#ff8800";
  })()
);
check(
  "重置默认行返回 5 个定稿配色",
  defaultMoodOptions().length === 5
    && defaultMoodOptions().every((row) => row.color === DEFAULT_MOOD_COLORS[row.name])
);
check(
  "buildMoodColorsRecord 输出可读映射并安全处理 __proto__ 键",
  (() => {
    const record = buildMoodColorsRecord([
      { name: "专注", color: "#FF8800" },
      { name: "__proto__", color: "#123456" }
    ]);
    return record["专注"] === "#ff8800"
      && Object.prototype.hasOwnProperty.call(record, "__proto__")
      && record["__proto__"] === "#123456"
      && Object.getPrototypeOf(record) === Object.prototype
      && ({} as Record<string, unknown>).polluted === undefined;
  })()
);
check(
  "添加心情默认名称避免重复",
  suggestMoodName(["冷静"]) === "新心情"
    && suggestMoodName(["冷静", "新心情"]) === "新心情 2"
    && suggestMoodName(["新心情", "新心情 2"]) === "新心情 3"
);
check(
  "添加心情默认颜色避开已占用颜色",
  (() => {
    const used = [...Object.values(DEFAULT_MOOD_COLORS), "#c94f8a"];
    const color = suggestMoodColor("新心情", used);
    return isHex(color) && !used.includes(color);
  })()
);

console.log("聚合 / 统计 / 卡片配色使用配置色");
const configuredMoods = ["冷静", "专注"];
const moodColors = { "冷静": "#3e84e6", "专注": "#ff8800" };
const moodExcerpts: Excerpt[] = [
  excerpt({ path: "m1.md", mood: "冷静", bookKey: "A", created: "2026/01/01" }),
  excerpt({ path: "m2.md", mood: "专注", bookKey: "A", created: "2026/01/02" }),
  excerpt({ path: "m3.md", mood: "顿悟", bookKey: "B", created: "2026/01/03" }),
  excerpt({ path: "m4.md", mood: "", bookKey: "B", created: "2026/01/04" })
];
const moodAgg = aggregateMoods(configuredMoods, moodExcerpts, moodColors);
const aggCalm = moodAgg.items.find((item) => item.mood === "冷静")!;
const aggFocus = moodAgg.items.find((item) => item.mood === "专注")!;
const aggLegacy = moodAgg.items.find((item) => item.mood === "顿悟")!;
check(
  "聚合：默认心情保持定稿色点，自定义配置心情使用配置色",
  aggCalm.palette.light.dot === "#3e84e6"
    && aggCalm.palette.dark.dot === "#74b0fc"
    && aggFocus.palette.light.dot === "#ff8800"
    && aggFocus.color === "#ff8800"
    && isHex(aggFocus.palette.dark.dot)
);
check(
  "聚合：自定义配置色派生可读文字/底色，未配置旧自定义心情自动配色且不撞默认紫",
  contrastRatio(aggFocus.palette.light.text, aggFocus.palette.light.bg) >= 4.5
    && contrastRatio(aggFocus.palette.dark.text, aggFocus.palette.dark.bg) >= 4.5
    && isHex(aggLegacy.palette.light.dot)
    && aggLegacy.palette.light.dot !== "#9b62cc"
    && aggLegacy.palette.light.dot !== "#ff8800"
    && aggLegacy.hint === "自定义心情"
);
check(
  "聚合：未设心情归集与计数规则不变",
  moodAgg.unset.count === 1 && moodAgg.unset.bookCount === 1 && aggFocus.count === 1
    && moodAgg.items.map((item) => item.mood).join(",") === "冷静,专注,顿悟"
);
const moodRows = buildMoodDistribution(configuredMoods, moodExcerpts, moodColors);
const statsFocus = moodRows.find((row) => row.label === "专注")!;
const statsCalm = moodRows.find((row) => row.label === "冷静")!;
const statsLegacy = moodRows.find((row) => row.label === "顿悟")!;
const statsUnset = moodRows.find((row) => row.isUnset)!;
check(
  "统计：自定义心情分布色点使用配置色（非统一紫色 custom-dot）",
  statsFocus.dotColor === "#ff8800"
    && isHex(statsFocus.darkDotColor)
    && contrastRatio(statsFocus.darkDotColor, "#222923") >= 4.5
    && statsFocus.isCustom === true
);
check(
  "统计：默认心情沿用定稿浅/深色色点",
  statsCalm.dotColor === "#3e84e6" && statsCalm.darkDotColor === "#74b0fc" && statsCalm.isCustom === false
);
check(
  "统计：未配置旧自定义心情自动色点稳定，未设心情沿用 unset token",
  isHex(statsLegacy.dotColor)
    && statsLegacy.dotColor === aggLegacy.palette.light.dot
    && statsLegacy.dotColor !== "#9b62cc"
    && isHex(statsLegacy.darkDotColor)
    && statsUnset.dotColor === UNSET_MOOD_DOT_LIGHT
    && statsUnset.darkDotColor === UNSET_MOOD_DOT_DARK
);
const statsResult = computeReadingStats({
  books: [],
  excerpts: moodExcerpts,
  configuredMoods,
  moodColors
});
check(
  "computeReadingStats 透传 moodColors 到心情分布",
  statsResult.moodRows.find((row) => row.label === "专注")?.dotColor === "#ff8800"
);
check(
  "卡片/详情/聚合共用的纯配色函数使用配置色",
  (() => {
    const pair = getMoodPalettePairForMood("专注", moodColors);
    const legacyPair = getMoodPalettePairForMood("顿悟", moodColors);
    return pair.light.dot === "#ff8800"
      && contrastRatio(pair.light.text, pair.light.bg) >= 4.5
      && contrastRatio(pair.dark.text, pair.dark.bg) >= 4.5
      && isHex(legacyPair.light.dot)
      && JSON.stringify(legacyPair) === JSON.stringify(getMoodPalettePairForMood("顿悟", moodColors));
  })()
);

console.log("跨消费点遗留自定义心情自动色一致性（P1 回归）");
const legacyConfiguredMoods = [...DEFAULT_MOOD_NAMES, "规划"];
const legacyMoodColors = { ...DEFAULT_MOOD_COLORS, "规划": "#c94f8a" };
const legacyMoodNames = ["灵感", "夜读", "专注", "顿悟", "复盘", "反思", "平静", "期待", "focus", "review"];
const legacyExcerpts: Excerpt[] = [
  ...legacyMoodNames.map((mood, index) => excerpt({
    path: `legacy/${index}.md`,
    mood,
    bookKey: "L",
    created: `2026/02/${String(index + 1).padStart(2, "0")}`
  })),
  ...DEFAULT_MOOD_NAMES.map((mood, index) => excerpt({
    path: `default/${index}.md`,
    mood,
    bookKey: "D",
    created: `2026/01/${String(index + 1).padStart(2, "0")}`
  }))
];
const unifiedMap = resolveMoodPaletteMap(legacyConfiguredMoods, legacyExcerpts, legacyMoodColors);
const unifiedMapReversed = resolveMoodPaletteMap(
  [...legacyConfiguredMoods].reverse(),
  [...legacyExcerpts].reverse(),
  legacyMoodColors
);
check(
  "统一映射覆盖设置心情与全部遗留中英文心情",
  legacyConfiguredMoods.every((mood) => lookupMoodPalette(unifiedMap, mood) !== null)
    && legacyMoodNames.every((mood) => lookupMoodPalette(unifiedMap, mood) !== null)
);
const legacyPalettes = legacyMoodNames.map((mood) => lookupMoodPalette(unifiedMap, mood)!);
check(
  "10 个未配置遗留心情自动色互不撞色并避开默认/已配置颜色",
  new Set(legacyPalettes.map((palette) => palette.light.dot)).size === legacyMoodNames.length
    && new Set(legacyPalettes.map((palette) => palette.dark.dot)).size === legacyMoodNames.length
    && legacyPalettes.every((palette) =>
      isHex(palette.light.dot)
      && isHex(palette.dark.dot)
      && palette.light.dot !== "#c94f8a"
      && !Object.values(DEFAULT_MOOD_COLORS).includes(palette.light.dot)
      && contrastRatio(palette.light.text, palette.light.bg) >= 4.5
      && contrastRatio(palette.dark.text, palette.dark.bg) >= 4.5
    )
);
check(
  "遗留心情自动色对设置/摘抄顺序变化稳定",
  legacyMoodNames.every((mood) => {
    const forward = lookupMoodPalette(unifiedMap, mood);
    const reversed = lookupMoodPalette(unifiedMapReversed, mood);
    return forward !== null && reversed !== null && JSON.stringify(forward) === JSON.stringify(reversed);
  })
);
const aggregatedForward = aggregateMoods(legacyConfiguredMoods, legacyExcerpts, legacyMoodColors);
const aggregatedReversed = aggregateMoods(
  [...legacyConfiguredMoods].reverse(),
  [...legacyExcerpts].reverse(),
  legacyMoodColors
);
check(
  "聚合/快切条配色与统一映射逐项一致（含顺序变化）",
  legacyMoodNames.every((mood) => {
    const forward = aggregatedForward.items.find((item) => item.mood === mood);
    const reversed = aggregatedReversed.items.find((item) => item.mood === mood);
    const mapPalette = lookupMoodPalette(unifiedMap, mood);
    return Boolean(forward && reversed && mapPalette)
      && JSON.stringify(forward!.palette) === JSON.stringify(mapPalette)
      && JSON.stringify(reversed!.palette) === JSON.stringify(mapPalette)
      && forward!.color === mapPalette!.light.dot
      && reversed!.color === mapPalette!.light.dot;
  })
);
const statRowsForward = buildMoodDistribution(legacyConfiguredMoods, legacyExcerpts, legacyMoodColors);
const statRowsReversed = buildMoodDistribution(
  [...legacyConfiguredMoods].reverse(),
  [...legacyExcerpts].reverse(),
  legacyMoodColors
);
check(
  "统计心情分布色点与统一映射/聚合一致（含顺序变化）",
  legacyMoodNames.every((mood) => {
    const forward = statRowsForward.find((row) => row.label === mood);
    const reversed = statRowsReversed.find((row) => row.label === mood);
    const mapPalette = lookupMoodPalette(unifiedMap, mood);
    return Boolean(forward && reversed && mapPalette)
      && forward!.dotColor === mapPalette!.light.dot
      && forward!.darkDotColor === mapPalette!.dark.dot
      && reversed!.dotColor === mapPalette!.light.dot
      && reversed!.darkDotColor === mapPalette!.dark.dot;
  })
);
const legacyReadingStats = computeReadingStats({
  books: [],
  excerpts: legacyExcerpts,
  configuredMoods: legacyConfiguredMoods,
  moodColors: legacyMoodColors
});
check(
  "computeReadingStats 心情分布与统一映射一致",
  legacyMoodNames.every((mood) => {
    const row = legacyReadingStats.moodRows.find((item) => item.label === mood);
    const mapPalette = lookupMoodPalette(unifiedMap, mood);
    return Boolean(row && mapPalette)
      && row!.dotColor === mapPalette!.light.dot
      && row!.darkDotColor === mapPalette!.dark.dot;
  })
);
check(
  "卡片/详情/标题消费的统一映射样式变量与聚合统计一致",
  legacyMoodNames.every((mood) => {
    const palette = lookupMoodPalette(unifiedMap, mood)!;
    const vars = moodPaletteStyleVars(palette);
    const statRow = statRowsForward.find((row) => row.label === mood)!;
    return vars["--zz-mood-light-dot"] === statRow.dotColor
      && vars["--zz-mood-dark-dot"] === statRow.darkDotColor
      && vars["--zz-mood-light-bg"] === palette.light.bg
      && vars["--zz-mood-light-border"] === palette.light.border
      && vars["--zz-mood-light-text"] === palette.light.text
      && Object.values(vars).every(isHex);
  })
);
check(
  "buildMoodPaletteMap 与 resolveMoodPaletteMap 对同一列表结果一致",
  (() => {
    const direct = buildMoodPaletteMap(
      [...legacyConfiguredMoods, ...legacyMoodNames],
      legacyMoodColors
    );
    return legacyMoodNames.every((mood) =>
      JSON.stringify(direct[mood]) === JSON.stringify(unifiedMap[mood])
    );
  })()
);

console.log("设置页移除项与结构静态断言");
const settingsSource = await readFile("src/settings.ts", "utf8");
const centerViewSource = await readFile("src/ui/center-view.ts", "utf8");
const importViewSource = await readFile("src/ui/import-view.ts", "utf8");
const stylesSource = await readFile("styles.css", "utf8");
const mainSource = await readFile("src/main.ts", "utf8");
check(
  "设置页不再展示「拾墨主页文件（兼容保留）」",
  !settingsSource.includes("拾墨主页文件")
    && !settingsSource.includes("保留旧配置项以兼容既有设置")
    && !settingsSource.includes("setPlaceholder(\"Database/藏书阁.base\")")
);
check(
  "normalizeSettings 仍隐藏保留 homeFile 归一化兼容且默认值保持基线",
  settingsSource.includes("homeFile: normalizePathValue(raw.homeFile, DEFAULT_SETTINGS.homeFile)")
    && settingsSource.includes("homeFile: \"Database/藏书阁.base\"")
    && normalizeSettings({ homeFile: "Legacy/Home.base" }).homeFile === "Legacy/Home.base"
    && normalizeSettings({}).homeFile === "Database/藏书阁.base"
);
check(
  "normalizeMoodSettings 使用无原型映射避免 __proto__ 键丢失",
  settingsSource.includes("const rawColors: Record<string, unknown> = Object.create(null);")
    && settingsSource.includes("const explicitColors: Record<string, string> = Object.create(null);")
);
check(
  "设置页移除整个「高亮导入与账本」分区与两个按钮",
  !settingsSource.includes("高亮导入与账本")
    && !settingsSource.includes("导入向导与账本")
    && !settingsSource.includes("管理忽略记录")
    && !settingsSource.includes("打开导入向导")
    && !settingsSource.includes("openImportView")
    && !mainSource.includes("openImportView")
);
check(
  "设置页仍保留结构化心情管理控件（名称/颜色/删除/添加/重置）",
  settingsSource.includes("心情选项")
    && settingsSource.includes("添加心情")
    && settingsSource.includes("重置默认")
    && settingsSource.includes("type: \"color\"")
    && settingsSource.includes("validateMoodRows")
    && settingsSource.includes("moodColors")
    && !settingsSource.includes("用逗号分隔")
    && !settingsSource.includes(".addText((text) =>\n        text\n          .setPlaceholder(DEFAULT_SETTINGS.moods.join(\",\"))")
);
check(
  "顶部导入按钮与导入视图账本管理能力保留",
  centerViewSource.includes("openImport(\"wizard\")")
    && importViewSource.includes("已忽略与导入记录")
    && importViewSource.includes("view === \"ledger\"")
);
check(
  "摘抄卡片与详情不再拼接任意 mood 类名，改用安全主题类与 CSS 变量",
  !centerViewSource.includes("zz-mood-${excerpt.mood}")
    && !centerViewSource.includes("var(--mood-")
    && centerViewSource.includes("zz-excerpt-card${excerptPalette ? \" zz-mood-themed\"")
    && centerViewSource.includes("zz-excerpt-hero-card${excerptPalette ? \" zz-mood-themed\"")
    && centerViewSource.includes("aggregateMoods(this.plugin.settings.moods, excerpts, this.plugin.settings.moodColors)")
    && centerViewSource.includes("moodColors: this.plugin.settings.moodColors")
    && centerViewSource.includes("applyMoodPaletteFor")
    && centerViewSource.includes("applyMoodDotColors")
);
check(
  "卡片/详情/标题/聚合/快切条共用统一心情配色映射（无单名称解析残留）",
  !centerViewSource.includes("getMoodPalettePairForMood")
    && !centerViewSource.includes("resolveMoodColor(")
    && centerViewSource.includes("resolveMoodPaletteMap(")
    && centerViewSource.includes("lookupMoodPalette(this.getMoodPaletteMap(), excerptMood)")
    && centerViewSource.includes("applyMoodPaletteFor(title, selection.mood, this.getMoodPaletteMap())")
    && centerViewSource.includes("applyMoodPalettePair(card, item.palette)")
    && centerViewSource.includes("applyMoodPalettePair(chip, item.palette)")
    && centerViewSource.includes("this.moodPaletteMap = null;")
);
check(
  "styles.css 移除硬编码默认 5 心情类/token，改用主题变量与 .zz-mood-themed",
  !stylesSource.includes("--mood-冷静-dot")
    && !stylesSource.includes("--mood-治愈-text")
    && !stylesSource.includes(".zz-mood-成长 {")
    && !stylesSource.includes("data-mood-tone=\"冷静\"")
    && stylesSource.includes(".zz-mood-themed")
    && stylesSource.includes(".theme-dark .zz-mood-themed")
    && stylesSource.includes(".zz-excerpt-card.zz-mood-themed")
    && stylesSource.includes(".zz-excerpt-hero-card.zz-mood-themed")
    && stylesSource.includes(".zz-workspace .zz-mood-card.zz-mood-themed")
    && stylesSource.includes(".zz-workspace .zz-rail-chip.zz-mood-themed.is-active")
    && stylesSource.includes(".zz-mood-color-fill")
);
check(
  "设置页心情编辑器样式存在",
  stylesSource.includes(".zz-mood-settings-row")
    && stylesSource.includes(".zz-mood-settings-preview")
    && stylesSource.includes(".zz-mood-settings-color-input")
    && stylesSource.includes(".zz-mood-swatch")
    && stylesSource.includes(".zz-mood-settings-error")
);

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} mood-colors test(s) failed`);
  process.exit(1);
}
console.log("all mood-colors tests passed");
