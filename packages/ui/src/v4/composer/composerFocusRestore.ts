import { TID_V4_COMPOSER } from "@zcode/shared";

// 多 composer 并存（主聊天区 + 浏览器面板会话坞）时，恢复焦点的目标 testid 是全局
// 扁平值，document.querySelector 恒命中 DOM 顺序在前的主区输入框。焦点落进主区会触发
// pane 壳的 onFocusCapture → handleFocusRequest("workspace-main") → 壳层把会话切回聊天
// 主视图并关闭浏览器浮层（用户反馈：坞内点按钮再点别处就跳出浏览器）。因此恢复焦点必须
// 锚定触发器所属的 composer 实例；锚点不在任何 composer 里（Automations 等复用场景）
// 才回退全局查询，保持既有行为。
export function resolveComposerScopedInput(
  selector: string,
  anchor: Element | null | undefined,
): HTMLElement | null {
  const root = anchor?.closest(`[data-testid="${TID_V4_COMPOSER}"]`);
  return root
    ? root.querySelector<HTMLElement>(selector)
    : document.querySelector<HTMLElement>(selector);
}
