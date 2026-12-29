import { requestUrl } from "obsidian";
import type { AiModelConfig } from "../../types";
import { formatAiBaseUrlForDisplay, validateAiBaseUrl } from "../../utils/ai-config";
import { t } from "../../i18n";
import { cancelTimeout, scheduleTimeout, type TimerHandle } from "../../utils/timers";

const REQUEST_TIMEOUT_MS = 120000;
export const CONNECTION_TEST_TIMEOUT_MS = 10000;
const REDACTED = "[REDACTED]";
const MAX_ENCODING_DECODE_PASSES = 10;
const MAX_ERROR_BODY_SCAN_CHARS = 16384;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiConnectionTestResult {
  ok: boolean;
  status?: number;
  message: string;
  elapsedMs: number;
}

export interface AiConnectionTestOptions {
  /** 覆盖默认 10s 超时（测试或特殊场景使用）。 */
  timeoutMs?: number;
}

export interface AiRequestOptions {
  /** Some providers echo submitted reading material in error bodies. */
  omitErrorBody?: boolean;
  /** 覆盖默认请求超时（测试使用）。 */
  timeoutMs?: number;
}

/** 轻量 AI transport：非流式 OpenAI-compatible `/chat/completions` 调用与连接测试。 */
export class AiTransport {
  async requestJson<T>(config: AiModelConfig, messages: ChatMessage[], options: AiRequestOptions = {}): Promise<T> {
    try {
      const text = await this.requestText(config, messages, true, options);
      return parseJsonResponse<T>(text);
    } catch (error) {
      throw sanitizeAiError(error, config);
    }
  }

  async requestText(
    config: AiModelConfig,
    messages: ChatMessage[],
    json = false,
    options: AiRequestOptions = {}
  ): Promise<string> {
    try {
      return await this.requestTextInner(config, messages, json, options);
    } catch (error) {
      throw sanitizeAiError(error, config);
    }
  }

  private async requestTextInner(
    config: AiModelConfig,
    messages: ChatMessage[],
    json: boolean,
    options: AiRequestOptions
  ): Promise<string> {
    const baseUrl = assertModelConfig(config);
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

    const safeBaseUrl = formatAiBaseUrlForDisplay(baseUrl);
    const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : REQUEST_TIMEOUT_MS;
    const timeoutMessage = t("ai.transport.timeout", {
      timeout: formatTimeoutLabel(timeoutMs),
      url: safeBaseUrl
    });
    let response;
    try {
      response = await withTimeout(
        requestUrl({
          url: `${baseUrl}/chat/completions`,
          method: "POST",
          headers,
          body: JSON.stringify(body),
          throw: false
        }),
        timeoutMs,
        timeoutMessage
      );
    } catch (error) {
      if (error instanceof AiTimeoutError) throw error;
      // 网络层错误可能携带请求地址或请求头，统一替换为不泄露任何凭据的简明原因。
      throw new Error(t("ai.transport.networkError", { url: safeBaseUrl }));
    }

    if (response.status < 200 || response.status >= 300) {
      // 先对足够长的响应体前缀脱敏再截断，避免 Key 跨越 220 字符截断边界时只泄露半截，
      // 同时限制扫描长度，避免超大错误响应拖慢脱敏。
      const rawDetail = options.omitErrorBody ? "" : (response.text ?? "").slice(0, MAX_ERROR_BODY_SCAN_CHARS);
      const redactedDetail = redactSensitiveText(rawDetail, config.apiKey);
      const detail = redactedDetail.slice(0, 220).trim() || `HTTP ${response.status}`;
      throw new Error(t("ai.transport.httpFailed", { detail }));
    }
    const content = response.json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error(t("ai.transport.emptyContent"));
    }
    return content.trim();
  }
}

/**
 * 校验模型配置并返回规范化后的 API 地址（去除尾部斜杠）。
 * 设置页与 transport 共用同一套 Base URL 规则；错误保持白话可读。
 */
export function assertModelConfig(config: AiModelConfig): string {
  if (config.runtime === "disabled") {
    throw new Error(t("ai.transport.disabledAssert"));
  }
  const urlValidation = validateAiBaseUrl(config.apiBaseUrl);
  if (!urlValidation.ok) {
    throw new Error(t("ai.transport.invalidUrlAssert", { error: urlValidation.error }));
  }
  if (!config.model.trim()) {
    throw new Error(t("ai.transport.emptyModel"));
  }
  if (config.runtime === "openai-compatible" && !config.apiKey.trim()) {
    throw new Error(t("ai.transport.emptyKey"));
  }
  return urlValidation.value.replace(/\/+$/g, "");
}

/**
 * 轻量连接测试：GET {baseUrl}/models，带 Authorization 头，约 10s 超时。
 * - 只探测服务可用性，不发送摘抄原文或思考内容；
 * - OpenAI 兼容服务必须已填写 API Key 才发起探测，本地 Ollama / LM Studio 可留空；
 * - 任何返回文案都经过 API Key / Bearer 脱敏，绝不回显 Key。
 */
export async function testConnection(
  config: AiModelConfig,
  options: AiConnectionTestOptions = {}
): Promise<AiConnectionTestResult> {
  const startedAt = Date.now();
  const elapsed = (): number => Math.max(0, Date.now() - startedAt);
  const safe = (message: string): string => redactSensitiveText(message, config.apiKey);
  const fail = (message: string, status?: number): AiConnectionTestResult => ({
    ok: false,
    message: safe(message),
    elapsedMs: elapsed(),
    ...(status !== undefined ? { status } : {})
  });

  if (config.runtime === "disabled") {
    return fail(t("ai.transport.testDisabled"));
  }
  const validation = validateAiBaseUrl(config.apiBaseUrl);
  if (!validation.ok) {
    return fail(t("ai.transport.testInvalidUrl", { error: validation.error }));
  }
  if (config.runtime === "openai-compatible" && !config.apiKey.trim()) {
    return fail(t("ai.transport.testMissingKey"));
  }
  const baseUrl = validation.value.replace(/\/+$/g, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : CONNECTION_TEST_TIMEOUT_MS;

  try {
    const response = await withTimeout(
      requestUrl({
        url: `${baseUrl}/models`,
        method: "GET",
        headers,
        throw: false
      }),
      timeoutMs,
      "timeout"
    );
    const status = typeof response?.status === "number" ? response.status : 0;
    if (status >= 200 && status < 300) {
      const elapsedMs = elapsed();
      return {
        ok: true,
        status,
        message: safe(t("ai.transport.testSuccess", { status, elapsed: elapsedMs })),
        elapsedMs
      };
    }
    if (status === 401 || status === 403) {
      return fail(t("ai.transport.testAuthFailed", { status }), status);
    }
    return fail(
      status > 0
        ? t("ai.transport.testHttpFailed", { status })
        : t("ai.transport.testNoResponse"),
      status > 0 ? status : undefined
    );
  } catch (error) {
    if (error instanceof AiTimeoutError) {
      return fail(t("ai.transport.testTimeout", { timeout: formatTimeoutLabel(timeoutMs) }));
    }
    return fail(t("ai.transport.testNetworkFailed"));
  }
}

/** 把异常统一包装为不含 API Key / Bearer 值 / 凭据地址的错误（transport 出口兜底）。 */
export function sanitizeAiError(error: unknown, config: Pick<AiModelConfig, "apiKey"> | string): Error {
  const apiKey = typeof config === "string" ? config : config.apiKey;
  const raw = error instanceof Error ? error.message : String(error);
  return new Error(redactSensitiveText(raw, apiKey));
}

/**
 * 统一脱敏：
 * 1. 先把文案中的 http(s) 地址清洗为仅协议+主机+端口的安全展示值；
 * 2. 替换配置的 API Key（含任意层数百分号编码、混合层数、大小写 hex 与逐字符编码）；
 * 3. 替换任意 Authorization Bearer 值。
 */
export function redactSensitiveText(message: string, apiKey?: string | null): string {
  let text = String(message ?? "");
  text = text.replace(/https?:\/\/[^\s"'<>()[\]{}，。；]+/gi, (url) => formatAiBaseUrlForDisplay(url));
  const secrets = new Set<string>();
  if (typeof apiKey === "string") {
    if (apiKey.trim()) secrets.add(apiKey.trim());
    if (apiKey) secrets.add(apiKey);
  }
  for (const secret of secrets) {
    if (!secret) continue;
    text = redactSecretOccurrences(text, secret);
  }
  text = text.replace(/Bearer\s+[^\s"'<>，。；]+/gi, `Bearer ${REDACTED}`);
  return text;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 以“有限次逐层百分号解码 + 原始区间映射”的方式查找并替换任意层数/混合层数的编码 Key：
 * - 每轮解码所有连续 %XX 片段并保留每个字符对应的原文区间；
 * - 每轮在当前文本中按字面量（大小写不敏感）查找 Key，命中后映射回原文区间；
 * - 最多解码 MAX_ENCODING_DECODE_PASSES 层（覆盖 1–10 层及逐字符混合层数）；
 * - 全程线性扫描，避免复杂嵌套正则带来的回溯/ReDoS 风险；
 * - 非法 UTF-8 百分号片段保持原样，不破坏正常文本。
 */
function redactSecretOccurrences(text: string, secret: string): string {
  if (!text || !secret) return text;
  let searchRegex: RegExp;
  try {
    searchRegex = new RegExp(escapeRegExp(secret), "gi");
  } catch {
    return text.split(secret).join(REDACTED);
  }

  let chars = text.split("");
  let starts = chars.map((_, index) => index);
  let ends = chars.map((_, index) => index + 1);
  const intervals: Array<[number, number]> = [];

  for (let pass = 0; pass <= MAX_ENCODING_DECODE_PASSES; pass += 1) {
    const current = chars.join("");
    searchRegex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = searchRegex.exec(current)) !== null) {
      if (match[0].length === 0) {
        searchRegex.lastIndex += 1;
        continue;
      }
      const matchStart = match.index;
      const matchEnd = matchStart + match[0].length;
      let originalStart = starts[matchStart];
      let originalEnd = ends[matchEnd - 1];
      for (let i = matchStart + 1; i < matchEnd; i += 1) {
        if (starts[i] < originalStart) originalStart = starts[i];
        if (ends[i] > originalEnd) originalEnd = ends[i];
      }
      intervals.push([originalStart, originalEnd]);
    }
    if (pass === MAX_ENCODING_DECODE_PASSES) break;
    const decoded = decodeOnePercentLayer(chars, starts, ends);
    if (!decoded.changed) break;
    chars = decoded.chars;
    starts = decoded.starts;
    ends = decoded.ends;
  }

  if (intervals.length === 0) return text;
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1]) {
      if (interval[1] > last[1]) last[1] = interval[1];
    } else {
      merged.push([interval[0], interval[1]]);
    }
  }
  let result = "";
  let cursor = 0;
  for (const [start, end] of merged) {
    const clampedStart = Math.max(cursor, Math.min(text.length, start));
    const clampedEnd = Math.max(clampedStart, Math.min(text.length, end));
    result += text.slice(cursor, clampedStart) + REDACTED;
    cursor = clampedEnd;
  }
  result += text.slice(cursor);
  return result;
}

interface DecodedPercentLayer {
  chars: string[];
  starts: number[];
  ends: number[];
  changed: boolean;
}

function decodeOnePercentLayer(chars: string[], starts: number[], ends: number[]): DecodedPercentLayer {
  const nextChars: string[] = [];
  const nextStarts: number[] = [];
  const nextEnds: number[] = [];
  let changed = false;
  let index = 0;
  while (index < chars.length) {
    if (chars[index] === "%" && isHexPairAt(chars, index + 1)) {
      let runEnd = index;
      while (runEnd < chars.length && chars[runEnd] === "%" && isHexPairAt(chars, runEnd + 1)) {
        runEnd += 3;
      }
      const runText = chars.slice(index, runEnd).join("");
      let decoded: string | null = null;
      try {
        decoded = decodeURIComponent(runText);
      } catch {
        decoded = null;
      }
      if (decoded === null) {
        for (let i = index; i < runEnd; i += 1) {
          nextChars.push(chars[i]);
          nextStarts.push(starts[i]);
          nextEnds.push(ends[i]);
        }
        index = runEnd;
        continue;
      }
      let originalStart = starts[index];
      let originalEnd = ends[runEnd - 1];
      for (let i = index + 1; i < runEnd; i += 1) {
        if (starts[i] < originalStart) originalStart = starts[i];
        if (ends[i] > originalEnd) originalEnd = ends[i];
      }
      changed = true;
      for (const unit of decoded.split("")) {
        nextChars.push(unit);
        nextStarts.push(originalStart);
        nextEnds.push(originalEnd);
      }
      index = runEnd;
      continue;
    }
    nextChars.push(chars[index]);
    nextStarts.push(starts[index]);
    nextEnds.push(ends[index]);
    index += 1;
  }
  return { chars: nextChars, starts: nextStarts, ends: nextEnds, changed };
}

function isHexPairAt(chars: string[], start: number): boolean {
  if (start < 0 || start + 1 >= chars.length) return false;
  return /^[0-9a-fA-F]$/.test(chars[start]) && /^[0-9a-fA-F]$/.test(chars[start + 1]);
}

function formatTimeoutLabel(timeoutMs: number): string {
  if (timeoutMs >= 1000) return `${Math.round(timeoutMs / 1000)}s`;
  return `${timeoutMs}ms`;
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
    throw new Error(t("ai.transport.invalidJson"));
  }
}

class AiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiTimeoutError";
  }
}

/**
 * 等待 Promise 并超时。
 * Obsidian 的 requestUrl 不提供 AbortSignal/取消能力（见 obsidian.d.ts），因此无法真正中止底层请求；
 * 这里保证：
 * - 超时后 Promise 只 settle 一次，晚到的成功/失败结果被安全吞掉，不会二次回调或触发写入；
 * - 底层 Promise 同时挂上 resolve/reject 处理器，避免超时后的晚到拒绝成为未处理拒绝；
 * - 无论正常返回、异常还是超时都会清理计时器，不遗留定时器泄漏。
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: TimerHandle | null = null;
    const settle = (run: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        cancelTimeout(timer);
        timer = null;
      }
      run();
    };
    timer = scheduleTimeout(() => settle(() => reject(new AiTimeoutError(message))), timeoutMs);
    promise.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error instanceof Error ? error : new Error(String(error))))
    );
  });
}
