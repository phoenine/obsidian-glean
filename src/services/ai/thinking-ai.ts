import type { AiModelConfig } from "../../types";
import type { CoachReview } from "../../utils/coach-review";
import { clampReviewScore } from "../../utils/coach-review";
import { THINKING_FIELDS, type ThinkingCard } from "../../utils/thinking-card";
import { t } from "../../i18n";
import { AiTransport } from "./ai-transport";

interface AnalogyResponse {
  analogies: unknown[];
}

interface ReviewResponse {
  score: unknown;
  praise: unknown;
  gaps: unknown;
  questions: unknown;
}

/**
 * 思考卡片的 AI 教练：苏格拉底式引导，不代写。
 * - recommendAnalogies：给候选类比（唯一允许「给答案」的环节，因为类比最难凭空想，用户从中选）。
 * - review：教练式点评，用提问指出盲区，不替读者改。
 */
export class ThinkingAi {
  private transport = new AiTransport();

  async recommendAnalogies(config: AiModelConfig, bookTitle: string, quote: string, card: ThinkingCard): Promise<string[]> {
    const payload = await this.transport.requestJson<AnalogyResponse>(config, [
      {
        role: "system",
        content: [
          "你是一位读书思考教练。读者正在为一段摘抄寻找「类比」（打比方），帮助自己把抽象的概念和熟悉的事物连接起来。",
          "基于书名、摘抄原文，以及读者已经写下的思考，给出 3 个候选类比。",
          "要求：每个类比一句话，具体、生活化、贴近读者熟悉的场景；三个类比彼此角度不同；不要抽象、不要说教、不要直接复述摘抄。",
          "只输出 JSON，不要输出 Markdown 或解释。"
        ].join("\n")
      },
      {
        role: "user",
        content: JSON.stringify({
          bookTitle,
          quote,
          thinking: buildThinkingContext(card),
          requiredJsonShape: { analogies: ["类比 1", "类比 2", "类比 3"] }
        })
      }
    ]);
    const list = payload.analogies
      .filter((item): item is string => typeof item === "string" && item.trim() !== "")
      .map((item) => item.trim());
    if (list.length === 0) {
      throw new Error(t("center.ai.error.analogiesEmpty"));
    }
    return list.slice(0, 3);
  }

  async review(config: AiModelConfig, bookTitle: string, quote: string, card: ThinkingCard): Promise<CoachReview> {
    const payload = await this.transport.requestJson<ReviewResponse>(config, [
      {
        role: "system",
        content: [
          "你是一位苏格拉底式的读书思考教练。读者针对一段摘抄写下了六个思考（主题、初理解、讲给孩子、知识缺口、类比、最终解释）。",
          "你的任务是给结构化的「教练式点评」：肯定清晰处，指出可深挖处，用提问引导，不要替读者改写。",
          "分数用 0.5 到 5、步进 0.5：看思考是否具体、六步是否走完、类比是否落地、最终解释是否比初理解更深。4 分以上表示已经比较扎实。",
          "praise、gaps 各写 1–2 句，短而具体，点名读者写过的内容。questions 给 2–3 个针对这篇思考的问题，不要空泛。",
          "只输出 JSON，不要输出 Markdown。"
        ].join("\n")
      },
      {
        role: "user",
        content: JSON.stringify({
          bookTitle,
          quote,
          thinking: buildThinkingContext(card),
          requiredJsonShape: {
            score: 4,
            praise: "一两句肯定",
            gaps: "一两句指出模糊处",
            questions: ["问题 1", "问题 2"]
          }
        })
      }
    ]);
    const praise = String(payload.praise ?? "").trim();
    const gaps = String(payload.gaps ?? "").trim();
    const questions = Array.isArray(payload.questions)
      ? payload.questions
        .filter((item): item is string => typeof item === "string" && item.trim() !== "")
        .map((item) => item.trim())
        .slice(0, 3)
      : [];
    const score = clampReviewScore(payload.score);
    if (!praise && !gaps && questions.length === 0) {
      throw new Error(t("center.ai.error.reviewEmpty"));
    }
    if (!score) {
      throw new Error(t("center.ai.error.scoreInvalid"));
    }
    return { score, praise, gaps, questions };
  }
}

function buildThinkingContext(card: ThinkingCard): string {
  const lines = THINKING_FIELDS
    .filter((field) => card[field.key].trim() !== "")
    .map((field) => `${field.label}（${field.title}）：${card[field.key].trim()}`);
  return lines.length > 0 ? lines.join("\n") : "（读者还没有写下任何思考）";
}
