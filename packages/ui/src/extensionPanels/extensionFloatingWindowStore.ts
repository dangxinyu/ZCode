import { create } from "zustand";
import { persist } from "zustand/middleware";

// 区块 3：带外壳悬浮窗（floating 槽位）的位置 / 尺寸记忆。存储键沿用旧名（已记忆的值不丢）。
// 按「插件::部件」分键，全局记忆（不按工作区——便签的位置是用户的桌面习惯，不是工作区事实）。

export interface ExtensionFloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 折叠 = 只剩标题栏。 */
  collapsed?: boolean;
}

interface ExtensionFloatingState {
  rects: Record<string, ExtensionFloatingRect>;
  setRect: (key: string, rect: ExtensionFloatingRect) => void;
}

export const useExtensionFloatingWindowStore = create<ExtensionFloatingState>()(
  persist(
    (set) => ({
      rects: {},
      setRect: (key, rect) => set((state) => ({ rects: { ...state.rects, [key]: rect } })),
    }),
    { name: "zcode-extension-panel-draft-floating" },
  ),
);

export const FLOATING_WINDOW_MIN_WIDTH = 200;
export const FLOATING_WINDOW_MIN_HEIGHT = 140;
export const FLOATING_WINDOW_TITLE_HEIGHT = 28;

export function isCompleteFloatingRect(value: unknown): value is ExtensionFloatingRect {
  if (typeof value !== "object" || value === null) return false;
  const rect = value as Record<string, unknown>;
  return (
    typeof rect.x === "number" &&
    Number.isFinite(rect.x) &&
    typeof rect.y === "number" &&
    Number.isFinite(rect.y) &&
    typeof rect.width === "number" &&
    Number.isFinite(rect.width) &&
    typeof rect.height === "number" &&
    Number.isFinite(rect.height)
  );
}

/** 把矩形夹回 `0..bound` 内（容器比窗口还小时贴 0，保证标题栏可见、还能拖回来）。 */
export function clampOrigin(value: number, size: number, bound: number): number {
  return Math.min(Math.max(0, value), Math.max(0, bound - size));
}

/** 拖动 / 拉伸后的矩形：先套最小尺寸，再限制不超出容器右 / 下边界。 */
export function resolveFloatingWindowRect(
  start: ExtensionFloatingRect,
  kind: "move" | "resize-e" | "resize-s" | "resize-se",
  deltaX: number,
  deltaY: number,
  bounds: { width: number; height: number },
  visibleHeight: number,
): ExtensionFloatingRect {
  let { x, y, width, height } = start;
  if (kind === "move") {
    x = clampOrigin(start.x + deltaX, width, bounds.width);
    y = clampOrigin(start.y + deltaY, visibleHeight, bounds.height);
    return { ...start, x, y };
  }
  if (kind === "resize-e" || kind === "resize-se") {
    width = Math.max(
      FLOATING_WINDOW_MIN_WIDTH,
      Math.min(start.width + deltaX, Math.max(FLOATING_WINDOW_MIN_WIDTH, bounds.width - start.x)),
    );
  }
  if (kind === "resize-s" || kind === "resize-se") {
    height = Math.max(
      FLOATING_WINDOW_MIN_HEIGHT,
      Math.min(
        start.height + deltaY,
        Math.max(FLOATING_WINDOW_MIN_HEIGHT, bounds.height - start.y),
      ),
    );
  }
  return { ...start, width, height };
}
