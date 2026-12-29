/**
 * Item 61 设置页优化：移除废弃项 + 心情与颜色可配置
 * 纯逻辑 / 迁移 / 对比度 / 聚合统计配色 / 静态结构断言测试。
 */
import { readdir, readFile } from "node:fs/promises";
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
import {
  MOOD_CARD_THEME_CLASS,
  MOOD_CARD_THEME_VAR_NAMES,
  MoodThemeStyleController,
  applyMoodCardTheme,
  buildMoodCardThemeMap,
  createMoodThemeDocumentHost,
  deriveMoodCardThemeTokens,
  moodCardThemeStyleVars,
  resolveMoodCardMood
} from "../src/utils/mood-theme.ts";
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
    && !Object.prototype.hasOwnProperty.call(legacyNormalized, "includeThinkingCallouts")
    && legacyNormalized.homeFile === "Custom/Home.base"
    && legacyNormalized.includeDataviewSection === true
    && legacyNormalized.aiModel.runtime === "disabled"
);
check(
  "设置类型与默认值不再包含 includeThinkingCallouts（旧 data.json 静默忽略）",
  !("includeThinkingCallouts" in DEFAULT_SETTINGS)
    && !("includeThinkingCallouts" in normalizeSettings({ includeThinkingCallouts: false, booksFolder: "CustomBooks" }))
    && normalizeSettings({ includeThinkingCallouts: false, booksFolder: "CustomBooks" }).booksFolder === "CustomBooks"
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
  return !result.ok && result.generalError === "至少保留 1 个心情";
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

console.log("笔记卡片心情配色变量与兼容解析（Item 69 / 1.2.1）");

function cardElement(attributes: Record<string, string>): Element {
  return {
    getAttribute(name: string): string | null {
      return Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null;
    }
  } as unknown as Element;
}

function themeVarsFor(
  themes: ReturnType<typeof buildMoodCardThemeMap>,
  mood: string
): Record<string, string> {
  const tokens = themes.get(mood);
  return tokens ? moodCardThemeStyleVars(tokens) : {};
}

check(
  "新标记类固定为 zz-mood-xcard-themed 且不依赖 style/link 元素",
  MOOD_CARD_THEME_CLASS === "zz-mood-xcard-themed"
    && MOOD_CARD_THEME_CLASS !== "zz-mood-themed"
    && MOOD_CARD_THEME_VAR_NAMES.length === 18
    && MOOD_CARD_THEME_VAR_NAMES.every((name) => name.startsWith("--zz-mood-card-"))
);

const defaultThemeMap = buildMoodCardThemeMap(DEFAULT_MOOD_NAMES, [], DEFAULT_MOOD_COLORS);
check(
  "卡片心情配色映射覆盖默认 5 色且键与设置心情一致",
  defaultThemeMap.size === DEFAULT_MOOD_NAMES.length
    && DEFAULT_MOOD_NAMES.every((name) => defaultThemeMap.has(name)),
  [...defaultThemeMap.keys()].join(",")
);
for (const name of DEFAULT_MOOD_NAMES) {
  const expectedPair = getMoodPalettePair(name, DEFAULT_MOOD_COLORS[name]);
  const expectedTokens = deriveMoodCardThemeTokens(expectedPair);
  const tokens = defaultThemeMap.get(name);
  const vars = tokens ? moodCardThemeStyleVars(tokens) : {};
  check(
    `默认心情「${name}」卡片浅/深色变量与统一配色一致`,
    Boolean(tokens)
      && vars["--zz-mood-card-light-dot"] === DEFAULT_MOOD_COLORS[name]
      && vars["--zz-mood-card-light-dot"] === expectedPair.light.dot
      && vars["--zz-mood-card-light-bg"] === expectedPair.light.bg
      && vars["--zz-mood-card-light-bg-end"] === expectedTokens.light.bgEnd
      && vars["--zz-mood-card-light-border"] === expectedPair.light.border
      && vars["--zz-mood-card-light-text"] === expectedPair.light.text
      && vars["--zz-mood-card-light-stripe-from"] === expectedTokens.light.stripeFrom
      && vars["--zz-mood-card-light-stripe-to"] === expectedTokens.light.stripeTo
      && vars["--zz-mood-card-light-tag-bg"] === expectedTokens.light.tagBg
      && vars["--zz-mood-card-light-tag-text"] === expectedTokens.light.tagText
      && vars["--zz-mood-card-dark-dot"] === expectedPair.dark.dot
      && vars["--zz-mood-card-dark-dot"] === expectedDarkDots[name]
      && vars["--zz-mood-card-dark-bg"] === expectedPair.dark.bg
      && vars["--zz-mood-card-dark-bg-end"] === expectedTokens.dark.bgEnd
      && vars["--zz-mood-card-dark-border"] === expectedPair.dark.border
      && vars["--zz-mood-card-dark-text"] === expectedPair.dark.text
      && vars["--zz-mood-card-dark-stripe-from"] === expectedTokens.dark.stripeFrom
      && vars["--zz-mood-card-dark-stripe-to"] === expectedTokens.dark.stripeTo
      && vars["--zz-mood-card-dark-tag-bg"] === expectedTokens.dark.tagBg
      && vars["--zz-mood-card-dark-tag-text"] === expectedTokens.dark.tagText,
    JSON.stringify({ vars, expectedPair })
  );
  check(
    `默认心情「${name}」变量名固定且值全部为合法 hex`,
    Object.keys(vars).length === MOOD_CARD_THEME_VAR_NAMES.length
      && MOOD_CARD_THEME_VAR_NAMES.every((varName) => Object.prototype.hasOwnProperty.call(vars, varName))
      && Object.values(vars).every(isHex),
    JSON.stringify(vars)
  );
}

const customThemeMap = buildMoodCardThemeMap(
  ["冷静", "专注"],
  [],
  { "冷静": "#112233", "专注": "#ff8800" }
);
const focusVars = themeVarsFor(customThemeMap, "专注");
const focusPair = getMoodPalettePair("专注", "#ff8800");
check(
  "自定义配置色优先于默认/自动色并写入浅深色变量",
  focusVars["--zz-mood-card-light-dot"] === "#ff8800"
    && focusVars["--zz-mood-card-light-bg"] === focusPair.light.bg
    && focusVars["--zz-mood-card-light-border"] === focusPair.light.border
    && focusVars["--zz-mood-card-light-text"] === focusPair.light.text
    && focusVars["--zz-mood-card-dark-dot"] === focusPair.dark.dot
    && focusVars["--zz-mood-card-dark-bg"] === focusPair.dark.bg,
  JSON.stringify(focusVars)
);
const coolVarsInCustom = themeVarsFor(customThemeMap, "冷静");
check(
  "默认心情被配置色覆盖时以配置色为准",
  coolVarsInCustom["--zz-mood-card-light-dot"] === "#112233"
    && coolVarsInCustom["--zz-mood-card-light-bg"] === getMoodPalettePair("冷静", "#112233").light.bg
);

const legacyThemeMap = buildMoodCardThemeMap(legacyConfiguredMoods, legacyExcerpts, legacyMoodColors);
const themeMoodNames = [...legacyConfiguredMoods, ...legacyMoodNames];
check(
  "卡片变量映射覆盖设置心情与全部遗留自定义心情",
  themeMoodNames.every((mood) => {
    const vars = themeVarsFor(legacyThemeMap, mood);
    return Object.keys(vars).length === MOOD_CARD_THEME_VAR_NAMES.length
      && Object.values(vars).every(isHex);
  })
);
const legacyThemeLightDots = legacyMoodNames.map(
  (mood) => themeVarsFor(legacyThemeMap, mood)["--zz-mood-card-light-dot"]
);
const legacyThemeDarkDots = legacyMoodNames.map(
  (mood) => themeVarsFor(legacyThemeMap, mood)["--zz-mood-card-dark-dot"]
);
check(
  "多个遗留自定义心情卡片变量色互不撞色且避开默认/已配置色",
  new Set(legacyThemeLightDots).size === legacyMoodNames.length
    && new Set(legacyThemeDarkDots).size === legacyMoodNames.length
    && legacyThemeLightDots.every((color) =>
      isHex(color)
      && color !== "#c94f8a"
      && !Object.values(DEFAULT_MOOD_COLORS).includes(color)
    ),
  JSON.stringify(legacyThemeLightDots)
);
check(
  "卡片变量色点与统一映射/聚合统计跨消费点一致",
  legacyMoodNames.every((mood) => {
    const mapPalette = lookupMoodPalette(unifiedMap, mood)!;
    const statRow = statRowsForward.find((row) => row.label === mood)!;
    const vars = themeVarsFor(legacyThemeMap, mood);
    return vars["--zz-mood-card-light-dot"] === mapPalette.light.dot
      && vars["--zz-mood-card-dark-dot"] === mapPalette.dark.dot
      && vars["--zz-mood-card-light-dot"] === statRow.dotColor
      && vars["--zz-mood-card-dark-dot"] === statRow.darkDotColor
      && vars["--zz-mood-card-light-bg"] === mapPalette.light.bg
      && vars["--zz-mood-card-dark-bg"] === mapPalette.dark.bg;
  })
);
const legacyThemeMapReversed = buildMoodCardThemeMap(
  [...legacyConfiguredMoods].reverse(),
  [...legacyExcerpts].reverse(),
  legacyMoodColors
);
check(
  "卡片变量映射对设置/摘抄顺序变化稳定",
  legacyMoodNames.every((mood) => {
    const forward = themeVarsFor(legacyThemeMap, mood);
    const reversed = themeVarsFor(legacyThemeMapReversed, mood);
    return forward["--zz-mood-card-light-dot"] === reversed["--zz-mood-card-light-dot"]
      && forward["--zz-mood-card-dark-dot"] === reversed["--zz-mood-card-dark-dot"]
      && forward["--zz-mood-card-light-bg"] === reversed["--zz-mood-card-light-bg"];
  })
);
const initialThemeMap = buildMoodCardThemeMap(["冷静", "专注"], [], { "专注": "#ff8800" });
check(
  "摘抄为空时初始映射覆盖全部设置心情",
  Boolean(themeVarsFor(initialThemeMap, "冷静")["--zz-mood-card-light-dot"])
    && Boolean(themeVarsFor(initialThemeMap, "专注")["--zz-mood-card-light-dot"])
    && !initialThemeMap.has("顿悟")
);
const refreshedThemeMap = buildMoodCardThemeMap(
  ["冷静", "专注"],
  [excerpt({ path: "legacy/new.md", mood: "顿悟" })],
  { "专注": "#ff8800" }
);
check(
  "摘抄新增遗留自定义心情后映射包含该心情",
  refreshedThemeMap.has("顿悟")
    && Boolean(themeVarsFor(refreshedThemeMap, "顿悟")["--zz-mood-card-light-dot"])
    && Boolean(themeVarsFor(refreshedThemeMap, "顿悟")["--zz-mood-card-dark-dot"])
);

console.log("恶意心情名与解析防护");
const maliciousMoods = [
  "夜 读",
  "a\"b",
  "a'b",
  "a\\b",
  "</style><script>alert(1)</script>",
  "evil\"; } body { background: red; } .x {",
  "semi;colon{brace}",
  "line\nbreak",
  "1digit",
  "$dollar@at",
  "emoji😀"
];
const legacyMaliciousMood = "legacy\"</style>\\mood";
const maliciousThemeMap = buildMoodCardThemeMap(
  ["冷静", ...maliciousMoods],
  [excerpt({ path: "malicious/legacy.md", mood: legacyMaliciousMood })],
  { "冷静": "#3e84e6" }
);
const expectedMaliciousMoodCount = 1 + maliciousMoods.length + 1;
check(
  "恶意/特殊心情名仅作为映射键且所有变量值为合法 hex",
  maliciousThemeMap.size === expectedMaliciousMoodCount
    && [...maliciousThemeMap.values()].every((tokens) => {
      const vars = moodCardThemeStyleVars(tokens);
      return Object.keys(vars).length === MOOD_CARD_THEME_VAR_NAMES.length
        && Object.keys(vars).every((name) => name.startsWith("--zz-mood-card-"))
        && Object.values(vars).every(isHex);
    })
);
const allMaliciousVarsText = JSON.stringify(
  [...maliciousThemeMap.values()].map(moodCardThemeStyleVars)
);
check(
  "恶意/特殊心情名不会进入 CSS 属性名或值（无注入面）",
  !allMaliciousVarsText.includes("<style")
    && !allMaliciousVarsText.includes("</script")
    && !allMaliciousVarsText.includes("background")
    && maliciousMoods.every((mood) => !allMaliciousVarsText.includes(mood))
);
check(
  "data-zz-mood 优先并原样保留含空格/引号/特殊字符心情名",
  resolveMoodCardMood(
    cardElement({ "data-zz-mood": "</style><script>alert(1)</script>", class: "x-card x-mood-冷静" }),
    maliciousThemeMap.keys()
  ) === "</style><script>alert(1)</script>"
    && resolveMoodCardMood(cardElement({ "data-zz-mood": " 夜 读 " }), ["夜 读"]) === "夜 读"
);
check(
  "旧模板 x-mood-* 类名兼容（含带空格心情名完整匹配）",
  resolveMoodCardMood(cardElement({ class: "x-card x-card-clickable x-mood-冷静" }), ["冷静"]) === "冷静"
    && resolveMoodCardMood(cardElement({ class: "x-card x-card-clickable x-mood-夜 读" }), ["夜", "夜 读"]) === "夜 读"
    && resolveMoodCardMood(cardElement({ class: "x-card x-mood-专注" }), []) === "专注"
);
check(
  "无心情标记或空值返回 null",
  resolveMoodCardMood(cardElement({ class: "x-card x-card-clickable" })) === null
    && resolveMoodCardMood(cardElement({ class: "x-card x-mood-" })) === null
    && resolveMoodCardMood(cardElement({ "data-zz-mood": "   " })) === null
);

console.log("笔记卡片 dataviewjs 模板资产断言");
const templateSource = await readFile("src/assets/book-cards.dataview.txt", "utf8");
check(
  "笔记卡片模板保留 x-card/x-mood 兼容类并新增稳定属性与类",
  templateSource.includes("x-card x-card-clickable")
    && templateSource.includes("x-mood-${mood}")
    && templateSource.includes("zz-mood")
    && templateSource.includes("\"data-zz-mood\": mood")
    && templateSource.includes("attr:")
    && templateSource.includes("const mood = p.mood ? String(p.mood).trim() : \"\";")
);
check(
  "笔记卡片模板保留洗牌/跳转/标签/章节页码/insight 行为",
  templateSource.includes("Math.random()")
    && templateSource.includes("openLinkText(p.file.path")
    && templateSource.includes("x-tag")
    && templateSource.includes("x-meta")
    && templateSource.includes("x-insight")
    && templateSource.includes("✦ ${p.insight}")
);

class TemplateFakeElement {
  tag: string;
  cls: string;
  text: string;
  attrs: Record<string, string>;
  children: TemplateFakeElement[] = [];
  listeners: Array<{ type: string; handler: () => void }> = [];

  constructor(tag: string, options: Record<string, unknown> = {}) {
    this.tag = tag;
    this.cls = typeof options.cls === "string" ? options.cls : "";
    this.text = typeof options.text === "string" ? options.text : "";
    this.attrs = options.attr && typeof options.attr === "object"
      ? { ...(options.attr as Record<string, string>) }
      : {};
  }

  createEl(tag: string, options: Record<string, unknown> = {}): TemplateFakeElement {
    const child = new TemplateFakeElement(tag, options);
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, handler: () => void): void {
    this.listeners.push({ type, handler });
  }
}

function runBookCardsTemplate(pages: Array<Record<string, unknown>>): TemplateFakeElement {
  const container = new TemplateFakeElement("div", { cls: "x-card-grid" });
  const dv = {
    current: () => ({ book_key: "BOOK_KEY" }),
    pages: () => ({
      where() {
        return this;
      },
      array: () => pages
    }),
    paragraph: () => undefined,
    el: () => container
  };
  const app = { workspace: { openLinkText: () => undefined } };
  const code = templateSource.split("{{EXCERPTS_FOLDER}}").join("读书卡片");
  const originalRandom = Math.random;
  Math.random = () => 0.999999999;
  try {
    new Function("dv", "app", code)(dv, app);
  } finally {
    Math.random = originalRandom;
  }
  return container;
}

const templateContainer = runBookCardsTemplate([
  {
    quote: "正常心情。",
    mood: "冷静",
    tags: "认知",
    chapter: 1,
    page: 2,
    insight: "感悟",
    book: "[[《认知觉醒》]]"
  },
  { quote: "空心情。", mood: "" },
  { quote: "缺失心情。" },
  { quote: "空白心情。", mood: "   " },
  { quote: "带空格心情。", mood: "夜 读" }
]);
const templateCards = templateContainer.children;
check(
  "模板对 p.mood 为空/缺失安全且不产生心情钩子",
  templateCards.length === 5
    && templateCards[1].cls === "x-card x-card-clickable"
    && templateCards[2].cls === "x-card x-card-clickable"
    && templateCards[3].cls === "x-card x-card-clickable"
    && !("data-zz-mood" in templateCards[1].attrs)
    && !("data-zz-mood" in templateCards[2].attrs)
    && !("data-zz-mood" in templateCards[3].attrs),
  templateCards.map((card) => JSON.stringify({ cls: card.cls, attrs: card.attrs })).join("\n")
);
check(
  "模板卡片同时写入稳定钩子与 x-mood 兼容类",
  templateCards[0].cls === "x-card x-card-clickable zz-mood x-mood-冷静"
    && templateCards[0].attrs["data-zz-mood"] === "冷静"
    && templateCards[4].cls.startsWith("x-card x-card-clickable zz-mood")
    && templateCards[4].attrs["data-zz-mood"] === "夜 读",
  JSON.stringify(templateCards.map((card) => ({ cls: card.cls, attrs: card.attrs })))
);
check(
  "模板仍渲染标签/来源/章节页码与 ✦ 感悟",
  (() => {
    const normalCard = templateCards[0];
    const head = normalCard.children.find((child) => child.cls === "x-card-head");
    const body = normalCard.children.find((child) => child.cls === "x-card-body");
    const foot = normalCard.children.find((child) => child.cls === "x-card-foot");
    const tag = head?.children.find((child) => child.cls === "x-tag");
    const quote = body?.children.find((child) => child.cls === "x-quote");
    const source = foot?.children.find((child) => child.cls === "x-source");
    const meta = foot?.children.find((child) => child.cls === "x-meta");
    const insight = foot?.children.find((child) => child.cls === "x-insight");
    return tag?.text === "# 认知"
      && quote?.text.includes("正常心情")
      && source?.text.includes("认知觉醒")
      && meta?.text === "第1章，第2页"
      && insight?.text === "✦ 感悟";
  })()
);

console.log("卡片心情配色应用、观察器与生命周期");
class FakeCardStyle {
  readonly values = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.values.set(name, String(value));
  }

  removeProperty(name: string): void {
    this.values.delete(name);
  }

  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }
}

class FakeCardClassList {
  private tokens = new Set<string>();

  add(...tokens: string[]): void {
    for (const token of tokens) this.tokens.add(token);
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) this.tokens.delete(token);
  }

  contains(token: string): boolean {
    return this.tokens.has(token);
  }

  addInitial(all: string): void {
    for (const piece of all.split(/\s+/).filter(Boolean)) this.tokens.add(piece);
  }
}

class FakeCardElement {
  nodeType = 1;
  readonly style = new FakeCardStyle();
  readonly classList = new FakeCardClassList();
  private attrs = new Map<string, string>();

  constructor(init: { cls?: string; mood?: string } = {}) {
    const cls = init.cls ?? "x-card";
    this.classList.addInitial(cls);
    this.attrs.set("class", cls);
    if (init.mood !== undefined) this.attrs.set("data-zz-mood", init.mood);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  matches(selector: string): boolean {
    return selector === ".x-card" ? this.classList.contains("x-card") : false;
  }

  querySelectorAll(): FakeCardElement[] {
    return [];
  }
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  target: unknown = null;
  options: MutationObserverInit | null = null;
  disconnected = false;

  constructor(private callback: (records: MutationRecord[]) => void) {
    FakeMutationObserver.instances.push(this);
  }

  observe(target: Node, options?: MutationObserverInit): void {
    this.target = target;
    this.options = options ?? null;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emit(records: Array<Record<string, unknown>>): void {
    this.callback(records as unknown as MutationRecord[]);
  }
}

class FakeMoodDocument {
  cards: FakeCardElement[] = [];
  body = { nodeType: 1 };
  documentElement = { nodeType: 1 };
  defaultView = { MutationObserver: FakeMutationObserver };

  querySelectorAll(selector: string): FakeCardElement[] {
    return selector === ".x-card" ? this.cards : [];
  }

  addCard(init: { cls?: string; mood?: string } = {}): FakeCardElement {
    const card = new FakeCardElement(init);
    this.cards.push(card);
    return card;
  }
}

FakeMutationObserver.instances.length = 0;
const moodDoc = new FakeMoodDocument();
const coolCard = moodDoc.addCard({ mood: "冷静", cls: "x-card x-card-clickable zz-mood x-mood-冷静" });
const focusCard = moodDoc.addCard({ cls: "x-card x-card-clickable x-mood-专注" });
const noMoodCard = moodDoc.addCard({ cls: "x-card x-card-clickable" });
let trackedDocs: FakeMoodDocument[] = [moodDoc];
const moodStyleController = new MoodThemeStyleController(
  createMoodThemeDocumentHost(() => trackedDocs as unknown as Document[])
);
moodStyleController.update(["冷静", "专注"], [], { "冷静": "#112233", "专注": "#ff8800" });
const coolExpected = deriveMoodCardThemeTokens(getMoodPalettePair("冷静", "#112233"));
check(
  "update 直接把内联 CSS 变量与标记类写到 data-zz-mood / x-mood-* 卡片",
  coolCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && coolCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#112233"
    && coolCard.style.getPropertyValue("--zz-mood-card-dark-bg") === coolExpected.dark.bg
    && focusCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && focusCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#ff8800"
    && !noMoodCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && noMoodCard.style.getPropertyValue("--zz-mood-card-light-dot") === ""
);
check(
  "写入属性仅限卡片自定义属性且挂载到文档 body 的 MutationObserver",
  [...coolCard.style.values.keys()].every((name) => name.startsWith("--zz-mood-card-"))
    && coolCard.style.values.size === MOOD_CARD_THEME_VAR_NAMES.length
    && FakeMutationObserver.instances.length === 1
    && FakeMutationObserver.instances[0].target === moodDoc.body
    && FakeMutationObserver.instances[0].options?.childList === true
    && FakeMutationObserver.instances[0].options?.subtree === true
    && FakeMutationObserver.instances[0].options?.attributeFilter?.includes("data-zz-mood") === true
);
const lateCard = moodDoc.addCard({ mood: "专注" });
FakeMutationObserver.instances[0].emit([{ type: "childList", addedNodes: [lateCard] }]);
check(
  "MutationObserver 捕获后渲染卡片并应用配色",
  lateCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && lateCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#ff8800"
);
lateCard.setAttribute("data-zz-mood", "冷静");
FakeMutationObserver.instances[0].emit([{ type: "attributes", target: lateCard }]);
check(
  "data-zz-mood 变化后即时更新变量",
  lateCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#112233"
);
moodStyleController.update(["冷静", "专注"], [], { "冷静": "#112233", "专注": "#ff8800" });
check(
  "重复 update 幂等：复用同一观察器且变量保持正确",
  FakeMutationObserver.instances.length === 1
    && coolCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#112233"
    && focusCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#ff8800"
);

const popoutDoc = new FakeMoodDocument();
const popoutCard = popoutDoc.addCard({ mood: "专注" });
trackedDocs = [moodDoc, popoutDoc];
moodStyleController.sync();
check(
  "popout 文档加入后自动观察并应用配色",
  FakeMutationObserver.instances.length === 2
    && popoutCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && popoutCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#ff8800"
);
const popoutObserver = FakeMutationObserver.instances[1];
trackedDocs = [moodDoc];
moodStyleController.sync();
check(
  "popout 关闭后断开观察器并清理其卡片变量与类",
  popoutObserver.disconnected
    && !popoutCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && popoutCard.style.values.size === 0
);

moodStyleController.update(["冷静"], [], { "冷静": "#ffffff" });
check(
  "设置变化后更新已有卡片并清理失配心情卡片",
  coolCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#ffffff"
    && lateCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#ffffff"
    && !focusCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && focusCard.style.values.size === 0
);
moodStyleController.remove();
check(
  "卸载 remove 断开全部观察器并清理所有卡片类与内联变量",
  FakeMutationObserver.instances.every((observer) => observer.disconnected)
    && moodDoc.cards.every((card) => !card.classList.contains(MOOD_CARD_THEME_CLASS))
    && moodDoc.cards.every((card) => card.style.values.size === 0)
);
let secondMoodRemoveThrew = false;
try {
  moodStyleController.remove();
} catch {
  secondMoodRemoveThrew = true;
}
check(
  "卸载后再次 remove 不抛错且保持清理",
  !secondMoodRemoveThrew
    && FakeMutationObserver.instances.every((observer) => observer.disconnected)
    && moodDoc.cards.every((card) => card.style.values.size === 0)
);
moodStyleController.update(["冷静"], [], { "冷静": "#112233" });
check(
  "移除后再次 update 可重新观察并应用配色",
  FakeMutationObserver.instances.length === 3
    && coolCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && coolCard.style.getPropertyValue("--zz-mood-card-light-dot") === "#112233"
);
moodStyleController.remove();

FakeMutationObserver.instances.length = 0;
const extraDoc = new FakeMoodDocument();
const existingCustomCard = extraDoc.addCard({ cls: "x-card x-card-clickable x-mood-新心情" });
let extraDocs: FakeMoodDocument[] = [extraDoc];
const extraController = new MoodThemeStyleController(
  createMoodThemeDocumentHost(() => extraDocs as unknown as Document[])
);
extraController.update(["冷静", "新心情"], [], { "新心情": "#0b7285" });
const newMoodTokens = deriveMoodCardThemeTokens(getMoodPalettePair("新心情", "#0b7285"));
const newMoodVars = moodCardThemeStyleVars(newMoodTokens);
check(
  "新增自定义心情通过旧 x-mood-* 类获得完整浅/深色变量",
  existingCustomCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && existingCustomCard.style.values.size === MOOD_CARD_THEME_VAR_NAMES.length
    && existingCustomCard.style.getPropertyValue("--zz-mood-card-light-dot") === newMoodTokens.light.dot
    && existingCustomCard.style.getPropertyValue("--zz-mood-card-dark-bg") === newMoodTokens.dark.bg
    && existingCustomCard.style.getPropertyValue("--zz-mood-card-dark-stripe-to") === newMoodTokens.dark.stripeTo
);
check(
  "moodCardThemeStyleVars 键集合固定且浅/深色背景不同",
  Object.keys(newMoodVars).every((name) => MOOD_CARD_THEME_VAR_NAMES.includes(name))
    && Object.keys(newMoodVars).length === MOOD_CARD_THEME_VAR_NAMES.length
    && newMoodVars["--zz-mood-card-light-bg"] !== newMoodVars["--zz-mood-card-dark-bg"]
    && newMoodVars["--zz-mood-card-light-tag-bg"] === newMoodTokens.light.tagBg
    && newMoodVars["--zz-mood-card-dark-tag-text"] === newMoodTokens.dark.tagText
);
check(
  "createMoodThemeDocumentHost 原样返回宿主文档集合",
  createMoodThemeDocumentHost(() => [extraDoc as unknown as Document]).getDocuments().length === 1
    && createMoodThemeDocumentHost(() => [extraDoc as unknown as Document]).getDocuments()[0] === extraDoc as unknown as Document
);
check(
  "旧模板类名含引号等特殊字符时仍可按完整心情名匹配",
  resolveMoodCardMood(cardElement({ class: "x-card x-mood-a\"b" }), ["a\"b"]) === "a\"b"
    && resolveMoodCardMood(cardElement({ class: "x-card x-mood-a'b" }), ["a'b"]) === "a'b"
);
class FakeNestedContainer {
  nodeType = 1;

  constructor(private nestedCards: FakeCardElement[]) {}

  matches(): boolean {
    return false;
  }

  querySelectorAll(selector: string): FakeCardElement[] {
    return selector === ".x-card" ? this.nestedCards : [];
  }
}
const nestedCool = new FakeCardElement({ mood: "冷静" });
const nestedCustom = new FakeCardElement({ cls: "x-card x-mood-新心情" });
FakeMutationObserver.instances[0].emit([
  { type: "childList", addedNodes: [new FakeNestedContainer([nestedCool, nestedCustom])] }
]);
check(
  "MutationObserver 捕获容器节点内嵌套的 x-card",
  nestedCool.classList.contains(MOOD_CARD_THEME_CLASS)
    && nestedCustom.classList.contains(MOOD_CARD_THEME_CLASS)
    && nestedCustom.style.getPropertyValue("--zz-mood-card-light-dot") === newMoodTokens.light.dot
);
nestedCool.setAttribute("data-zz-mood", "");
FakeMutationObserver.instances[0].emit([{ type: "attributes", target: nestedCool }]);
check(
  "data-zz-mood 清空后清理该卡片变量与标记类",
  !nestedCool.classList.contains(MOOD_CARD_THEME_CLASS)
    && nestedCool.style.values.size === 0
);
const directCard = new FakeCardElement({ cls: "x-card x-mood-新心情" });
applyMoodCardTheme(directCard, newMoodTokens);
applyMoodCardTheme(directCard, newMoodTokens);
check(
  "applyMoodCardTheme 幂等写入全部变量并添加标记类",
  directCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && directCard.style.values.size === MOOD_CARD_THEME_VAR_NAMES.length
    && directCard.style.getPropertyValue("--zz-mood-card-light-dot") === newMoodTokens.light.dot
);
applyMoodCardTheme(directCard, null);
check(
  "applyMoodCardTheme(null) 清理全部变量与标记类",
  !directCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && directCard.style.values.size === 0
);
extraController.update([], [], {});
check(
  "update 空心情集合清除已有卡片配色且观察器保持有效",
  existingCustomCard.style.values.size === 0
    && !existingCustomCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && FakeMutationObserver.instances.length === 1
);
const legacyOnlyCard = extraDoc.addCard({ cls: "x-card x-mood-顿悟" });
const legacyOnlyMap = buildMoodCardThemeMap(
  ["冷静"],
  [excerpt({ path: "legacy/new.md", mood: "顿悟" })],
  {}
);
const legacyOnlyTokens = legacyOnlyMap.get("顿悟");
extraController.update(
  ["冷静"],
  [excerpt({ path: "legacy/new.md", mood: "顿悟" })],
  {}
);
check(
  "摘抄遗留自定义心情在 update 后重新映射并应用到卡片",
  Boolean(legacyOnlyTokens)
    && legacyOnlyCard.classList.contains(MOOD_CARD_THEME_CLASS)
    && legacyOnlyCard.style.getPropertyValue("--zz-mood-card-light-dot") === legacyOnlyTokens?.light.dot
);
extraController.remove();

const mainLifecycleSource = await readFile("src/main.ts", "utf8");
check(
  "main.ts onunload 不再调用 detachLeavesOfType",
  !mainLifecycleSource.includes("detachLeavesOfType")
);
check(
  "main.ts 收集主文档、popout 与工作区 leaf 文档用于 x-card 配色",
  mainLifecycleSource.includes("private collectMoodThemeDocuments(): Document[]")
    && mainLifecycleSource.includes("iterateAllLeaves")
    && mainLifecycleSource.includes("moodThemePopoutDocuments")
    && mainLifecycleSource.includes('on("layout-change"')
);
check(
  "main.ts 在 onload 观察文档、设置/摘抄刷新时更新、onunload 移除并覆盖 popout",
  (() => {
    const source = mainLifecycleSource;
    return source.includes("new MoodThemeStyleController(")
      && source.includes("createMoodThemeDocumentHost(() => this.collectMoodThemeDocuments())")
      && source.includes("this.refreshMoodTheme();")
      && source.includes("this.moodThemeStyle?.remove();")
      && source.includes("this.moodThemeStyle = null;")
      && source.includes("this.moodThemePopoutDocuments.clear();")
      && source.includes('on("window-open"')
      && source.includes('on("window-close"')
      && source.includes('on("layout-change"')
      && !source.includes("createMoodThemeStyleHost")
      && /refreshViews\(path\?: string\): void \{\s*if \(path !== undefined && !this\.isRelevantPath\(path\)\) return;\s*this\.refreshMoodTheme\(\);/.test(source)
      && /refreshMoodTheme\(\): void \{[\s\S]*?this\.moodThemeStyle\.update\(this\.settings\.moods, excerpts, this\.settings\.moodColors\);/.test(source)
      && /async saveSettings\(\): Promise<void> \{\s*await this\.saveData\(this\.settings\);\s*this\.refreshViews\(\);/.test(source);
  })()
);

const moodThemeSource = await readFile("src/utils/mood-theme.ts", "utf8");
check(
  "mood-theme 不再生成或注入 style/link，改为卡片变量应用",
  !moodThemeSource.includes("buildMoodThemeCss")
    && !moodThemeSource.includes("MOOD_THEME_STYLE_ID")
    && !moodThemeSource.includes("createMoodThemeStyleHost")
    && !moodThemeSource.includes('createEl("style")')
    && !moodThemeSource.includes('createElement("style")')
    && !moodThemeSource.includes("appendChild(")
    && moodThemeSource.includes("buildMoodCardThemeMap")
    && moodThemeSource.includes("applyMoodCardTheme")
    && moodThemeSource.includes("MOOD_CARD_THEME_CLASS = \"zz-mood-xcard-themed\"")
);
const sourceEntries = await readdir("src", { recursive: true });
const forbiddenElementHits: string[] = [];
for (const entry of sourceEntries) {
  if (typeof entry !== "string" || !entry.endsWith(".ts")) continue;
  const content = await readFile(`src/${entry}`, "utf8");
  if (/createEl\(\s*["'](?:style|link|script)["']/.test(content)
    || /createElement\(\s*["'](?:style|link|script)["']/.test(content)
    || /createElementNS\([^;\n]*["'](?:style|link|script)["']/.test(content)) {
    forbiddenElementHits.push(entry);
  }
}
check(
  "src 全量不自建 style/link/script 元素（no-forbidden-elements 回归防护）",
  forbiddenElementHits.length === 0,
  forbiddenElementHits.join(",")
);
const moodStylesSource = await readFile("styles.css", "utf8");
check(
  "styles.css 提供静态 x-card 卡片心情规则并消费浅/深色内联变量",
  moodStylesSource.includes("body .x-card.zz-mood-xcard-themed {")
    && moodStylesSource.includes("body.theme-dark .x-card.zz-mood-xcard-themed {")
    && moodStylesSource.includes("body .x-card.zz-mood-xcard-themed::after {")
    && moodStylesSource.includes("body .x-card.zz-mood-xcard-themed .x-tag {")
    && moodStylesSource.includes("--zz-mood-card-dot: var(--zz-mood-card-light-dot);")
    && moodStylesSource.includes("--zz-mood-card-bg-end: var(--zz-mood-card-dark-bg-end);")
    && moodStylesSource.includes("--zz-mood-card-tag-text: var(--zz-mood-card-dark-tag-text);")
);
const cardMappingSuffixes = [
  "dot", "bg", "bg-end", "border", "text", "stripe-from", "stripe-to", "tag-bg", "tag-text"
];
check(
  "styles.css 浅色卡片变量映射完整（9 个 token）",
  cardMappingSuffixes.every((suffix) =>
    moodStylesSource.includes(`--zz-mood-card-${suffix}: var(--zz-mood-card-light-${suffix});`)
  )
);
check(
  "styles.css 深色卡片变量映射完整（9 个 token）",
  cardMappingSuffixes.every((suffix) =>
    moodStylesSource.includes(`--zz-mood-card-${suffix}: var(--zz-mood-card-dark-${suffix});`)
  )
);
const dataviewTemplateSource = await readFile("src/assets/book-cards.dataview.txt", "utf8");
check(
  "旧 dataviewjs 模板自身不创建 style/link/script 元素",
  !/createEl\(\s*["'](?:style|link|script)["']/.test(dataviewTemplateSource)
    && !/createElement\(\s*["'](?:style|link|script)["']/.test(dataviewTemplateSource)
    && !dataviewTemplateSource.includes("appendChild(")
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
    && settingsSource.includes("恢复默认")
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
  "设置页新版紧凑心情编辑器与单实例色板样式存在，旧卡片/平铺样式已移除",
  stylesSource.includes(".zz-mood-list")
    && stylesSource.includes(".zz-mood-row")
    && stylesSource.includes(".zz-mood-dot-btn")
    && stylesSource.includes(".zz-mood-name-input")
    && stylesSource.includes(".zz-mood-color-btn")
    && stylesSource.includes(".zz-mood-delete-btn")
    && stylesSource.includes(".zz-mood-error")
    && stylesSource.includes(".zz-mood-preview-box")
    && stylesSource.includes(".zz-color-popover")
    && stylesSource.includes(".zz-color-popover-swatches")
    && stylesSource.includes(".zz-settings-collapsible")
    && stylesSource.includes(".zz-collapsible-summary")
    && stylesSource.includes(".zz-secret-wrap")
    && stylesSource.includes(".zz-ai-field-row.is-disabled")
    && !stylesSource.includes(".zz-mood-settings-row")
    && !stylesSource.includes(".zz-mood-settings-preview")
    && !stylesSource.includes(".zz-mood-settings-swatches")
    && !stylesSource.includes(".zz-settings-section")
    && !stylesSource.includes(".zz-settings-intro")
);
check(
  "设置页独立 token 复用主工作区 --zz-accent（不使用原型强调色）",
  stylesSource.includes(".zhaizhai-settings {\n  --zz-accent: #3e7f34;")
    && stylesSource.includes(".theme-dark .zhaizhai-settings {\n  --zz-accent: #8bc681;")
    && stylesSource.includes(".zhaizhai-modal {\n  --zz-accent: #3e7f34;\n  --zz-border: #c8dcc4;")
    && !stylesSource.includes("#2e7d5b")
    && !stylesSource.includes("#49a57c")
    && stylesSource.includes("z-index: var(--layer-popover, 1000);")
    && stylesSource.includes("grid-template-columns: repeat(7, 1fr);")
);
check(
  "设置页窄屏 560px 仅非 Toggle/Heading 设置行堆叠，Toggle 与心情行保持横向",
  stylesSource.includes("@media (max-width: 560px) {")
    && stylesSource.includes(".setting-item:not(.setting-item-heading):not(.zz-toggle-setting):not(.zz-mood-setting-head)")
    && stylesSource.includes("width: 90px;")
    && stylesSource.includes(".zhaizhai-settings .zz-secret-wrap {\n    max-width: none;\n    width: 100%;")
);

console.log("");
console.log(`共 ${assertions} 条断言`);
if (failures > 0) {
  console.error(`${failures} mood-colors test(s) failed`);
  process.exit(1);
}
console.log("all mood-colors tests passed");
