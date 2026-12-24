/**
 * 摘抄笔记文末的「教练点评」callout：解析、序列化、替换。
 *
 *   > [!quote] 教练点评
 *   > ★★★★☆
 *
 *   > **亮点**
 *   > …
 *
 *   > **可再深挖**
 *   > …
 *
 *   > **可以想想**
 *   > - 问题
 */
export interface CoachReview {
  /** 0.5–5，步进 0.5。 */
  score: number;
  praise: string;
  gaps: string;
  questions: string[];
}

const TITLE_RE = /^>\s*\[!\w+\]\s*教练点评(?:\s*[·•].*)?$/;
const LEGACY_SCORE_RE = /(\d+(?:\.\d+)?)\s*\/\s*(10|5)\s*$/;
const STAR_LINE_RE = /^[★☆½◐\s]+$/;
const HEADING_RE = /^\*\*(亮点|可再深挖|可以想想)\*\*\s*$/;

export function clampReviewScore(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.min(5, Math.max(0.5, n));
  return Math.round(clamped * 2) / 2;
}

/** 把分数编成五档星号，半星用 ½。 */
export function scoreToStars(score: number): string {
  const halves = Math.round(clampReviewScore(score) * 2);
  let out = "";
  for (let i = 0; i < 5; i += 1) {
    const left = halves - i * 2;
    if (left >= 2) out += "★";
    else if (left === 1) out += "½";
    else out += "☆";
  }
  return out;
}

export function starsToScore(line: string): number {
  let halves = 0;
  for (const ch of line.replace(/\s/g, "")) {
    if (ch === "★") halves += 2;
    else if (ch === "½" || ch === "◐") halves += 1;
  }
  return clampReviewScore(halves / 2);
}

/** 教练点评 callout 的起始下标；没有则 -1。 */
export function findCoachReviewIndex(content: string): number {
  const lines = content.split("\n");
  let offset = 0;
  for (const line of lines) {
    if (TITLE_RE.test(line.replace(/\r$/, ""))) return offset;
    offset += line.length + 1;
  }
  return -1;
}

export function parseCoachReview(content: string): CoachReview | null {
  const start = findCoachReviewIndex(content);
  if (start === -1) return null;
  const lines = content.slice(start).split(/\r?\n/);
  const title = lines[0] ?? "";
  if (!TITLE_RE.test(title)) return null;

  const body: string[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (!isReviewBodyLine(lines[i])) break;
    const quoteMatch = /^>\s?(.*)$/.exec(lines[i]);
    if (!quoteMatch) break;
    body.push(quoteMatch[1]);
  }

  let score = 0;
  const legacy = LEGACY_SCORE_RE.exec(title);
  if (legacy) {
    const raw = Number(legacy[1]);
    const denom = Number(legacy[2]);
    score = denom === 10 ? clampReviewScore(raw / 2) : clampReviewScore(raw);
  }

  let index = 0;
  while (index < body.length && body[index].trim() === "") index += 1;
  if (index < body.length && STAR_LINE_RE.test(body[index].trim())) {
    score = starsToScore(body[index]);
    index += 1;
  }

  const sections: Record<"亮点" | "可再深挖" | "可以想想", string[]> = {
    亮点: [],
    可再深挖: [],
    可以想想: []
  };
  let current: keyof typeof sections | null = null;
  const leftover: string[] = [];
  for (; index < body.length; index += 1) {
    const heading = HEADING_RE.exec(body[index].trim());
    if (heading) {
      current = heading[1] as keyof typeof sections;
      continue;
    }
    if (current) sections[current].push(body[index]);
    else leftover.push(body[index]);
  }

  const praise = trimBlock(sections.亮点) || trimBlock(leftover);
  const gaps = trimBlock(sections.可再深挖);
  const questions = trimBlock(sections.可以想想)
    .split("\n")
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .filter(Boolean);

  if (!praise && !gaps && questions.length === 0) return null;
  return { score, praise, gaps, questions };
}

export function serializeCoachReview(review: CoachReview): string {
  const score = clampReviewScore(review.score) || 0.5;
  const chunks = [`> [!quote] 教练点评`, `> ${scoreToStars(score)}`, `>`];
  if (review.praise.trim()) {
    chunks.push(`> **亮点**`, ...toQuoteLines(review.praise.trim()), `>`);
  }
  if (review.gaps.trim()) {
    chunks.push(`> **可再深挖**`, ...toQuoteLines(review.gaps.trim()), `>`);
  }
  if (review.questions.length > 0) {
    chunks.push(`> **可以想想**`);
    for (const question of review.questions) {
      const q = question.trim();
      if (q) chunks.push(`> - ${q}`);
    }
  }
  while (chunks.length > 0 && chunks[chunks.length - 1] === ">") chunks.pop();
  return chunks.join("\n");
}

/** 替换已有点评 callout；没有则追加到文末。 */
export function replaceCoachReview(content: string, review: CoachReview): string {
  const eol = content.match(/\r?\n/)?.[0] ?? "\n";
  const block = serializeCoachReview(review).replace(/\n/g, eol);
  const range = coachReviewRange(content);
  if (!range) {
    return content.replace(/\s*$/, "") + eol + eol + block + eol;
  }
  const before = content.slice(0, range.start);
  let after = content.slice(range.end);
  // 旧版本可能把紧随点评的独立 callout 拼在同一个引用块中，恢复分隔空行。
  if (/^\r?\n>\s*\[!\w+\]/.test(after)) {
    after = eol + after;
  }
  return before + block + after;
}

function toQuoteLines(value: string): string[] {
  return value.split("\n").map((line) => (line.trim() ? `> ${line}` : ">"));
}

/** 遇到下一个独立 callout 时停止，不能将其误当成点评正文。 */
function isReviewBodyLine(line: string): boolean {
  return /^>/.test(line) && !/^>\s*\[!\w+\]/.test(line);
}

function coachReviewRange(content: string): { start: number; end: number } | null {
  const start = findCoachReviewIndex(content);
  if (start === -1) return null;
  const lines = content.slice(start).split("\n");
  let consumed = lines[0]?.length ?? 0;
  for (let i = 1; i < lines.length; i += 1) {
    if (!isReviewBodyLine(lines[i])) break;
    consumed += 1 + lines[i].length;
  }
  // 保留点评最后一行的换行及之后的所有字节（包括空行和缩进）。
  let end = start + consumed;
  if (content[end - 1] === "\r" && content[end] === "\n") end -= 1;
  return { start, end };
}

function trimBlock(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}
