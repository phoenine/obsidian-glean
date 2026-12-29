/**
 * Popout 兼容定时器：统一使用 window 的定时器，避免裸全局调用。
 * Node 测试环境由 scripts/mocks 注入最小 window 实现。
 */
export type TimerHandle = number;

export function scheduleTimeout(handler: () => void, timeoutMs: number): TimerHandle {
  return window.setTimeout(handler, timeoutMs);
}

export function cancelTimeout(handle: TimerHandle | null): void {
  if (handle === null) return;
  window.clearTimeout(handle);
}
