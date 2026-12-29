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
import {
  MOOD_THEME_STYLE_ID,
  MoodThemeStyleController,
  buildMoodThemeCss,
  createMoodThemeStyleHost,
  deriveMoodCardThemeTokens,
  escapeCssIdentifier,
  escapeCssString,
  type MoodThemeStyleElement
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

interface ParsedCssRule {
  selector: string;
  body: string;
}

/** 轻量 CSS 规则切分（跳过转义字符与字符串，供注入 / 作用域断言）。 */
function parseCssRules(css: string): ParsedCssRule[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: ParsedCssRule[] = [];
  let selector = "";
  let body = "";
  let inBody = false;
  let quote = "";
  for (let index = 0; index < withoutComments.length; index += 1) {
    const char = withoutComments[index];
    if (char === "\\") {
      const pair = `${char}${withoutComments[index + 1] ?? ""}`;
      if (inBody) body += pair;
      else selector += pair;
      index += 1;
      continue;
    }
    if (quote) {
      if (inBody) body += char;
      else selector += char;
      if (char === quote) quote = "";
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      if (inBody) body += char;
      else selector += char;
      continue;
    }
    if (!inBody && char === "{") {
      inBody = true;
      body = "";
      continue;
    }
    if (inBody && char === "}") {
      rules.push({ selector: selector.trim(), body });
      selector = "";
      body = "";
      inBody = false;
      continue;
    }
    if (inBody) body += char;
    else selector += char;
  }
  return rules;
}

function selectorList(selector: string): string[] {
  return selector.split(",\n").map((item) => item.trim()).filter(Boolean);
}

/** 从动态 CSS 中按心情读取新模板钩子规则里的卡片 CSS 变量。 */
function extractMoodTokens(css: string, mood: string, dark: boolean): Record<string, string> {
  const hook = `.x-card.zz-mood[data-zz-mood="${escapeCssString(mood)}"]`;
  const target = dark ? `body.theme-dark ${hook}` : hook;
  const rule = parseCssRules(css).find((item) => selectorList(item.selector).includes(target));
  if (!rule) return {};
  const tokens: Record<string, string> = {};
  const tokenRegex = /(--zz-mood-card-[a-z-]+)\s*:\s*(#[0-9a-f]{6})\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(rule.body))) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}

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

console.log("笔记卡片动态 CSS 生成（Item 69）");
const cardTokenSamples = [
  ...DEFAULT_MOOD_NAMES.map((name) => ({ name, palette: getMoodPalettePair(name, DEFAULT_MOOD_COLORS[name]) })),
  { name: "专注", palette: getMoodPalettePair("专注", "#ff8800") },
  { name: "夜读", palette: getMoodPalettePair("夜读", "#0b7285") },
  { name: "灵感", palette: getMoodPalettePair("灵感", "#c94f8a") }
];
for (const { name, palette } of cardTokenSamples) {
  const tokens = deriveMoodCardThemeTokens(palette);
  check(
    `卡片 token「${name}」浅/深色全部为合法 hex 且两套不同`,
    [tokens.light, tokens.dark].every((item) =>
      [item.dot, item.bg, item.bgEnd, item.border, item.text, item.stripeFrom, item.stripeTo, item.tagBg, item.tagText]
        .every(isHex)
    )
      && tokens.light.bg !== tokens.dark.bg
      && tokens.light.text !== tokens.dark.text,
    JSON.stringify(tokens)
  );
  check(
    `卡片 token「${name}」文字在卡片渐变底与标签底达 WCAG AA`,
    contrastRatio(tokens.light.text, tokens.light.bg) >= 4.5
      && contrastRatio(tokens.light.text, tokens.light.bgEnd) >= 4.5
      && contrastRatio(tokens.light.text, tokens.light.tagBg) >= 4.5
      && contrastRatio(tokens.dark.text, tokens.dark.bg) >= 4.5
      && contrastRatio(tokens.dark.text, tokens.dark.bgEnd) >= 4.5
      && contrastRatio(tokens.dark.text, tokens.dark.tagBg) >= 4.5,
    JSON.stringify(tokens)
  );
}

const defaultThemeCss = buildMoodThemeCss(DEFAULT_MOOD_NAMES, [], DEFAULT_MOOD_COLORS);
check(
  "动态 CSS 含来源注释并覆盖默认 5 色全部心情",
  defaultThemeCss.startsWith("/* 拾墨 Glean")
    && DEFAULT_MOOD_NAMES.every((name) => defaultThemeCss.includes(`data-zz-mood="${name}"`)),
  defaultThemeCss.slice(0, 200)
);
for (const name of DEFAULT_MOOD_NAMES) {
  const expectedPair = getMoodPalettePair(name, DEFAULT_MOOD_COLORS[name]);
  const lightTokens = extractMoodTokens(defaultThemeCss, name, false);
  const darkTokens = extractMoodTokens(defaultThemeCss, name, true);
  check(
    `默认心情「${name}」动态 CSS 浅色 token 与方案 A 定稿一致`,
    Object.keys(lightTokens).length === 9
      && lightTokens["--zz-mood-card-dot"] === DEFAULT_MOOD_COLORS[name]
      && lightTokens["--zz-mood-card-dot"] === expectedPair.light.dot
      && lightTokens["--zz-mood-card-bg"] === expectedPair.light.bg
      && lightTokens["--zz-mood-card-border"] === expectedPair.light.border
      && lightTokens["--zz-mood-card-text"] === expectedPair.light.text,
    JSON.stringify(lightTokens)
  );
  check(
    `默认心情「${name}」动态 CSS 深色 token 与统一配色一致`,
    Object.keys(darkTokens).length === 9
      && darkTokens["--zz-mood-card-dot"] === expectedPair.dark.dot
      && darkTokens["--zz-mood-card-dot"] === expectedDarkDots[name]
      && darkTokens["--zz-mood-card-bg"] === expectedPair.dark.bg
      && darkTokens["--zz-mood-card-border"] === expectedPair.dark.border
      && darkTokens["--zz-mood-card-text"] === expectedPair.dark.text,
    JSON.stringify(darkTokens)
  );
}

const customThemeCss = buildMoodThemeCss(
  ["冷静", "专注"],
  [],
  { "冷静": "#112233", "专注": "#ff8800" }
);
const focusPair = getMoodPalettePair("专注", "#ff8800");
const focusLightTokens = extractMoodTokens(customThemeCss, "专注", false);
const focusDarkTokens = extractMoodTokens(customThemeCss, "专注", true);
check(
  "自定义配置色优先于默认/自动色并写入浅深色 token",
  focusLightTokens["--zz-mood-card-dot"] === "#ff8800"
    && focusLightTokens["--zz-mood-card-bg"] === focusPair.light.bg
    && focusLightTokens["--zz-mood-card-border"] === focusPair.light.border
    && focusLightTokens["--zz-mood-card-text"] === focusPair.light.text
    && focusDarkTokens["--zz-mood-card-dot"] === focusPair.dark.dot
    && focusDarkTokens["--zz-mood-card-bg"] === focusPair.dark.bg,
  JSON.stringify({ focusLightTokens, focusDarkTokens })
);
check(
  "默认心情被配置色覆盖时以配置色为准",
  extractMoodTokens(customThemeCss, "冷静", false)["--zz-mood-card-dot"] === "#112233"
    && extractMoodTokens(customThemeCss, "冷静", false)["--zz-mood-card-bg"]
      === getMoodPalettePair("冷静", "#112233").light.bg
);

const legacyThemeCss = buildMoodThemeCss(legacyConfiguredMoods, legacyExcerpts, legacyMoodColors);
const themeMoodNames = [...legacyConfiguredMoods, ...legacyMoodNames];
check(
  "动态 CSS 覆盖设置心情与全部遗留自定义心情",
  themeMoodNames.every((mood) => {
    const light = extractMoodTokens(legacyThemeCss, mood, false);
    const dark = extractMoodTokens(legacyThemeCss, mood, true);
    return Object.keys(light).length === 9 && Object.keys(dark).length === 9;
  })
);
const legacyThemeLightDots = legacyMoodNames.map(
  (mood) => extractMoodTokens(legacyThemeCss, mood, false)["--zz-mood-card-dot"]
);
const legacyThemeDarkDots = legacyMoodNames.map(
  (mood) => extractMoodTokens(legacyThemeCss, mood, true)["--zz-mood-card-dot"]
);
check(
  "多个遗留自定义心情动态 CSS 色互不撞色且避开默认/已配置色",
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
  "动态 CSS 卡片色点与统一映射/聚合统计跨消费点一致",
  legacyMoodNames.every((mood) => {
    const mapPalette = lookupMoodPalette(unifiedMap, mood)!;
    const statRow = statRowsForward.find((row) => row.label === mood)!;
    const light = extractMoodTokens(legacyThemeCss, mood, false);
    const dark = extractMoodTokens(legacyThemeCss, mood, true);
    return light["--zz-mood-card-dot"] === mapPalette.light.dot
      && dark["--zz-mood-card-dot"] === mapPalette.dark.dot
      && light["--zz-mood-card-dot"] === statRow.dotColor
      && dark["--zz-mood-card-dot"] === statRow.darkDotColor
      && light["--zz-mood-card-bg"] === mapPalette.light.bg
      && dark["--zz-mood-card-bg"] === mapPalette.dark.bg;
  })
);
const legacyThemeCssReversed = buildMoodThemeCss(
  [...legacyConfiguredMoods].reverse(),
  [...legacyExcerpts].reverse(),
  legacyMoodColors
);
check(
  "动态 CSS 遗留心情配色对设置/摘抄顺序变化稳定",
  legacyMoodNames.every((mood) =>
    extractMoodTokens(legacyThemeCssReversed, mood, false)["--zz-mood-card-dot"]
      === extractMoodTokens(legacyThemeCss, mood, false)["--zz-mood-card-dot"]
    && extractMoodTokens(legacyThemeCssReversed, mood, true)["--zz-mood-card-dot"]
      === extractMoodTokens(legacyThemeCss, mood, true)["--zz-mood-card-dot"]
  )
);
const initialThemeCss = buildMoodThemeCss(["冷静", "专注"], [], { "专注": "#ff8800" });
check(
  "摘抄为空时初始注入覆盖全部设置心情",
  Boolean(extractMoodTokens(initialThemeCss, "冷静", false)["--zz-mood-card-dot"])
    && Boolean(extractMoodTokens(initialThemeCss, "专注", false)["--zz-mood-card-dot"])
    && !initialThemeCss.includes('data-zz-mood="顿悟"')
);
const refreshedThemeCss = buildMoodThemeCss(
  ["冷静", "专注"],
  [excerpt({ path: "legacy/new.md", mood: "顿悟" })],
  { "专注": "#ff8800" }
);
check(
  "摘抄新增遗留自定义心情后重建样式包含该心情",
  refreshedThemeCss.includes('data-zz-mood="顿悟"')
    && Boolean(extractMoodTokens(refreshedThemeCss, "顿悟", false)["--zz-mood-card-dot"])
    && Boolean(extractMoodTokens(refreshedThemeCss, "顿悟", true)["--zz-mood-card-dot"])
);

console.log("心情名 CSS 转义与注入防护");
check(
  "escapeCssIdentifier 按 CSS.escape 口径转义空白/引号/反斜杠/首数字并保留中文",
  escapeCssIdentifier("冷静") === "冷静"
    && escapeCssIdentifier("夜 读") === "夜\\ 读"
    && escapeCssIdentifier("a\"b") === "a\\\"b"
    && escapeCssIdentifier("a'b") === "a\\'b"
    && escapeCssIdentifier("a\\b") === "a\\\\b"
    && escapeCssIdentifier("1abc") === "\\31 abc"
    && escapeCssIdentifier("-") === "\\-"
    && escapeCssIdentifier("</style>") === "\\3c \\/style\\3e "
);
check(
  "escapeCssString 转义双引号/反斜杠/空白/控制字符与 </style>",
  escapeCssString("冷静") === "冷静"
    && escapeCssString("夜 读") === "夜\\ 读"
    && escapeCssString("a\"b") === "a\\\"b"
    && escapeCssString("a'b") === "a\\'b"
    && escapeCssString("a\\b") === "a\\\\b"
    && escapeCssString("a\nb") === "a\\a b"
    && escapeCssString("</style>") === "\\3c \\/style\\3e "
);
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
const maliciousCss = buildMoodThemeCss(
  ["冷静", ...maliciousMoods],
  [excerpt({ path: "malicious/legacy.md", mood: legacyMaliciousMood })],
  { "冷静": "#3e84e6" }
);
const maliciousRules = parseCssRules(maliciousCss);
const expectedMaliciousMoodCount = 1 + maliciousMoods.length + 1;
check(
  "恶意/特殊心情名生成 CSS 不抛错且不出现原始 </style> 或脚本标签",
  !/<\/style/i.test(maliciousCss)
    && !/<script/i.test(maliciousCss)
    && !maliciousCss.includes("background: red")
    && !maliciousCss.includes("} body {")
);
check(
  "恶意/特殊心情名生成规则数量稳定（每个心情 6 条规则）",
  maliciousRules.length === expectedMaliciousMoodCount * 6,
  `got ${maliciousRules.length}, expected ${expectedMaliciousMoodCount * 6}`
);
check(
  "恶意/特殊心情名所有规则选择器均限定在 .x-card 作用域",
  maliciousRules.every((rule) =>
    selectorList(rule.selector).every((selector) =>
      selector.startsWith(".x-card") || selector.startsWith("body.theme-dark .x-card")
    )
  )
);
check(
  "恶意/特殊心情名规则体只包含预期声明与合法 hex 颜色",
  maliciousRules.every((rule) => {
    const declarations = rule.body.split(";").map((item) => item.trim()).filter(Boolean);
    return declarations.length > 0 && declarations.every((declaration) => {
      const colonIndex = declaration.indexOf(":");
      if (colonIndex <= 0) return false;
      const property = declaration.slice(0, colonIndex).trim();
      const value = declaration.slice(colonIndex + 1).trim();
      if (property.startsWith("--zz-mood-card-")) return isHex(value);
      if (property === "border-color" || property === "color" || property === "background") {
        return value.length > 0 && !/red|script|<\/?style/i.test(value);
      }
      return false;
    });
  })
);
check(
  "特殊心情名属性值转义后写入 data-zz-mood 选择器",
  maliciousMoods.every((mood) =>
    maliciousCss.includes(`data-zz-mood="${escapeCssString(mood)}"`)
      && maliciousCss.includes(`.x-card.x-mood-${escapeCssIdentifier(mood)}`)
  )
    && maliciousCss.includes(`data-zz-mood="${escapeCssString(legacyMaliciousMood)}"`)
);

console.log("旧模板兼容与新钩子作用域");
const defaultThemeRules = parseCssRules(defaultThemeCss);
check(
  "动态 CSS 同时生成新稳定钩子与旧模板兼容类规则（卡片/::after/.x-tag）",
  DEFAULT_MOOD_NAMES.every((name) =>
    defaultThemeCss.includes(`.x-card.zz-mood[data-zz-mood="${name}"]`)
      && defaultThemeCss.includes(`.x-card.zz-mood[data-zz-mood="${name}"]::after`)
      && defaultThemeCss.includes(`.x-card.zz-mood[data-zz-mood="${name}"] .x-tag`)
      && defaultThemeCss.includes(`.x-card.x-mood-${name}`)
      && defaultThemeCss.includes(`.x-card.x-mood-${name}::after`)
      && defaultThemeCss.includes(`.x-card.x-mood-${name} .x-tag`)
  )
);
check(
  "动态 CSS 包含 body.theme-dark 深浅色覆盖规则",
  DEFAULT_MOOD_NAMES.every((name) =>
    defaultThemeCss.includes(`body.theme-dark .x-card.zz-mood[data-zz-mood="${name}"]`)
      && defaultThemeCss.includes(`body.theme-dark .x-card.zz-mood[data-zz-mood="${name}"]::after`)
      && defaultThemeCss.includes(`body.theme-dark .x-card.zz-mood[data-zz-mood="${name}"] .x-tag`)
      && defaultThemeCss.includes(`body.theme-dark .x-card.x-mood-${name}`)
      && defaultThemeCss.includes(`body.theme-dark .x-card.x-mood-${name}::after`)
      && defaultThemeCss.includes(`body.theme-dark .x-card.x-mood-${name} .x-tag`)
  )
);
check(
  "动态 CSS 无裸全局/非 x-card 规则（不污染工作台与全站）",
  defaultThemeRules.every((rule) =>
    selectorList(rule.selector).every((selector) =>
      selector.startsWith(".x-card") || selector.startsWith("body.theme-dark .x-card")
    )
  )
    && !defaultThemeCss.includes(".markdown-preview-view")
    && !defaultThemeCss.includes(".zhaizhai-view")
    && !/^\s*:root\b/m.test(defaultThemeCss)
    && !/^\s*body\s*\{/m.test(defaultThemeCss)
    && !/^\s*\*\s*\{/m.test(defaultThemeCss)
    && !/^\s*\.x-tag\s*\{/m.test(defaultThemeCss)
);
check(
  "旧模板覆盖规则优先级高于 KnowledgeOS 单类与深色卡规则",
  defaultThemeCss.includes(".x-card.zz-mood[data-zz-mood=\"冷静\"],\n.x-card.x-mood-冷静 {")
    && defaultThemeCss.includes("body.theme-dark .x-card.x-mood-冷静 {")
    && defaultThemeCss.includes("body.theme-dark .x-card.zz-mood[data-zz-mood=\"冷静\"],\nbody.theme-dark .x-card.x-mood-冷静 {")
    && defaultThemeRules.every((rule) => {
      const selectors = selectorList(rule.selector);
      return selectors.every((selector) => {
        const baseSelector = selector.replace("body.theme-dark ", "");
        return baseSelector.startsWith(".x-card.zz-mood[data-zz-mood=")
          || baseSelector.startsWith(".x-card.x-mood-");
      });
    })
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

console.log("动态样式注入生命周期与幂等");
class FakeMoodStyleElement implements MoodThemeStyleElement {
  id = "";
  textContent: string | null = null;
  attributes = new Map<string, string>();
  removed = false;

  constructor(private doc: FakeMoodDocument) {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  remove(): void {
    if (this.removed) return;
    this.removed = true;
    this.doc.removeStyle(this);
  }
}

class FakeMoodDocument {
  styles: FakeMoodStyleElement[] = [];
  head = {
    appendChild: (element: FakeMoodStyleElement): void => {
      this.styles.push(element);
    },
    createEl: (tag: string): FakeMoodStyleElement => {
      if (tag !== "style") throw new Error(`Unexpected tag: ${tag}`);
      return new FakeMoodStyleElement(this);
    }
  };

  createElement(tag: string): FakeMoodStyleElement {
    if (tag !== "style") throw new Error(`Unexpected tag: ${tag}`);
    return new FakeMoodStyleElement(this);
  }

  getElementById(id: string): FakeMoodStyleElement | null {
    return this.styles.find((style) => style.id === id) ?? null;
  }

  querySelectorAll(selector: string): FakeMoodStyleElement[] {
    if (!selector.startsWith("#")) return [];
    const id = selector.slice(1);
    return this.styles.filter((style) => style.id === id);
  }

  removeStyle(element: FakeMoodStyleElement): void {
    const index = this.styles.indexOf(element);
    if (index >= 0) this.styles.splice(index, 1);
  }
}

const fakeMoodDocument = new FakeMoodDocument();
const moodStyleController = new MoodThemeStyleController(
  createMoodThemeStyleHost(fakeMoodDocument as unknown as Document)
);
moodStyleController.update(DEFAULT_MOOD_NAMES, [], DEFAULT_MOOD_COLORS);
const firstStyle = fakeMoodDocument.styles[0];
check(
  "注入创建唯一 #zz-mood-theme style 并写入默认配色",
  fakeMoodDocument.styles.length === 1
    && firstStyle.id === MOOD_THEME_STYLE_ID
    && firstStyle.attributes.get("data-zz-mood-theme") === "true"
    && firstStyle.textContent === buildMoodThemeCss(DEFAULT_MOOD_NAMES, [], DEFAULT_MOOD_COLORS)
    && Boolean(firstStyle.textContent?.includes("--zz-mood-card-dot: #3e84e6;"))
);
moodStyleController.update(DEFAULT_MOOD_NAMES, [], DEFAULT_MOOD_COLORS);
check(
  "重复注入幂等：仅保留一份 style 且复用同一元素",
  fakeMoodDocument.styles.length === 1 && fakeMoodDocument.styles[0] === firstStyle
);
moodStyleController.update(
  ["专注"],
  [excerpt({ path: "legacy/theme.md", mood: "顿悟" })],
  { "专注": "#ff8800" }
);
check(
  "设置/摘抄变化后更新同一 style 内容",
  fakeMoodDocument.styles.length === 1
    && fakeMoodDocument.styles[0] === firstStyle
    && Boolean(firstStyle.textContent?.includes('data-zz-mood="专注"'))
    && Boolean(firstStyle.textContent?.includes("--zz-mood-card-dot: #ff8800;"))
    && Boolean(firstStyle.textContent?.includes('data-zz-mood="顿悟"'))
    && !firstStyle.textContent?.includes('data-zz-mood="冷静"')
);
const duplicateStyle = fakeMoodDocument.createElement("style");
duplicateStyle.id = MOOD_THEME_STYLE_ID;
fakeMoodDocument.head.appendChild(duplicateStyle);
moodStyleController.update(["冷静"], [], { "冷静": "#112233" });
check(
  "预设重复 style 时仅保留一份并更新内容",
  fakeMoodDocument.styles.length === 1
    && fakeMoodDocument.styles[0] === firstStyle
    && duplicateStyle.removed
    && Boolean(fakeMoodDocument.styles[0].textContent?.includes("--zz-mood-card-dot: #112233;"))
);
moodStyleController.remove();
check(
  "卸载 remove 移除样式",
  fakeMoodDocument.styles.length === 0 && firstStyle.removed
);
moodStyleController.remove();
check("卸载后再次 remove 不抛错且保持为空", fakeMoodDocument.styles.length === 0);
moodStyleController.update(["冷静"], [], { "冷静": "#112233" });
check(
  "移除后再次注入重新创建样式",
  fakeMoodDocument.styles.length === 1
    && fakeMoodDocument.styles[0] !== firstStyle
    && fakeMoodDocument.styles[0].id === MOOD_THEME_STYLE_ID
    && Boolean(fakeMoodDocument.styles[0].textContent?.includes('data-zz-mood="冷静"'))
);
const mainLifecycleSource = await readFile("src/main.ts", "utf8");
check(
  "main.ts onunload 不再调用 detachLeavesOfType",
  !mainLifecycleSource.includes("detachLeavesOfType")
);
check(
  "main.ts 在 onload 注入、设置/摘抄刷新时重建、onunload 移除",
  (() => {
    const source = mainLifecycleSource;
    return source.includes("new MoodThemeStyleController(createMoodThemeStyleHost(document))")
      && source.includes("this.refreshMoodTheme();")
      && source.includes("this.moodThemeStyle?.remove();")
      && source.includes("this.moodThemeStyle = null;")
      && /refreshViews\(path\?: string\): void \{\s*if \(path !== undefined && !this\.isRelevantPath\(path\)\) return;\s*this\.refreshMoodTheme\(\);/.test(source)
      && /refreshMoodTheme\(\): void \{[\s\S]*?this\.moodThemeStyle\.update\(this\.settings\.moods, excerpts, this\.settings\.moodColors\);/.test(source)
      && /async saveSettings\(\): Promise<void> \{\s*await this\.saveData\(this\.settings\);\s*this\.refreshViews\(\);/.test(source);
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
