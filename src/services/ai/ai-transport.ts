import { requestUrl } from "obsidian";
import type { AiModelConfig } from "../../types";

const REQUEST_TIMEOUT_MS = 120000;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** 轻量 AI transport：非流式 OpenAI-compatible `/chat/completions` 调用。 */
export class AiTransport {
  async requestJson<T>(config: AiModelConfig, messages: ChatMessage[]): Promise<T> {
    const text = await this.requestText(config, messages, true);
    try {
      return parseJsonResponse<T>(text);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async requestText(config: AiModelConfig, messages: ChatMessage[], json = false): Promise<string> {
    assertModelConfig(config);
    const baseUrl = config.apiBaseUrl.trim().replace(/\/+$/g, "");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json"
    };
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;

    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      temperature: 0.4
    };
    if (json) {
      body.response_format = { type: "json_object" };
    }

    const response = await withTimeout(
      requestUrl({
        url: `${baseUrl}/chat/completions`,
        method: "POST",
        headers,
        body: JSON.stringify(body),
        throw: false
      }),
      REQUEST_TIMEOUT_MS,
      `AI 请求超时（${REQUEST_TIMEOUT_MS / 1000}s）。请检查 ${baseUrl} 是否可达。`
    );

    if (response.status < 200 || response.status >= 300) {
      const detail = response.text?.slice(0, 220) || `HTTP ${response.status}`;
      throw new Error(`AI 请求失败：${detail}`);
    }
    const content = response.json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("AI 未返回有效内容。");
    }
    return content.trim();
  }
}

function assertModelConfig(config: AiModelConfig): void {
  if (config.runtime === "disabled") {
    throw new Error("AI 教练未启用，请在拾墨设置中配置 AI 模型。");
  }
  if (!config.apiBaseUrl.trim()) {
    throw new Error("AI Base URL 为空，请在拾墨设置中配置。");
  }
  if (!config.model.trim()) {
    throw new Error("AI 模型 ID 为空，请在拾墨设置中配置。");
  }
  if (config.runtime === "openai-compatible" && !config.apiKey.trim()) {
    throw new Error("API Key 为空，请在拾墨设置中配置。");
  }
}

export function parseJsonResponse<T>(text: string): T {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const raw = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(raw.slice(start, end + 1)) as T;
    }
    throw new Error("AI 返回内容不是有效 JSON。");
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
