import { useMemo } from "react";
import {
  selectSessionBoundTabs,
  useBrowserTabBindingStore,
} from "@/browser-use/browserTabBindingStore.js";
import { useExtensionBrowserSurfaceStore } from "@/extensionPanels/extensionBrowserSurfaceStore.js";
import { useZCodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";

export interface SessionBrowserBinding {
  tabId: string;
  gen: number;
  boundAt: number;
  /** 承载页签当前标题（空 = 未命名）。 */
  title: string | null;
  lastUrl: string | null;
}

const EMPTY: { tabId: string; gen: number; boundAt: number }[] = [];

type BindingSelection = { tabId: string; gen: number; boundAt: number }[];

// 反向查询选择器的结果缓存：useSyncExternalStore 要求 getSnapshot 引用稳定，
// 而反向查询每次构造新数组——直接喂给 selector 会无限重渲染（Maximum update depth
// exceeded，2026-12-09 实测炸过 chat 子树）。byWorkspace 引用不变期间复用同一结果。
const selectionCache = new Map<string, { source: unknown; result: BindingSelection }>();

function cachedSelectSessionBoundTabs(
  state: Parameters<typeof selectSessionBoundTabs>[0],
  workspaceKey: string,
  sessionId: string,
): BindingSelection {
  const cacheKey = `${workspaceKey}\u0000${sessionId}`;
  const cached = selectionCache.get(cacheKey);
  if (cached && cached.source === state.byWorkspace) return cached.result;
  // 引用换代：旧条目全部过期，整表清掉重开，缓存上限收敛为当前挂载的 hook 数。
  for (const entry of selectionCache.values()) {
    if (entry.source !== state.byWorkspace) {
      selectionCache.clear();
      break;
    }
  }
  const result = selectSessionBoundTabs(state, workspaceKey, sessionId);
  selectionCache.set(cacheKey, { source: state.byWorkspace, result });
  return result;
}

// U3-19 绑定回流读取端：绑定 store（落盘）∩ 存活页签（surface store，内存）。
// 重启后绑定条目还在但页签集合已重置——靠交集过滤掉陈旧绑定，会话侧
// 徽标 / 气泡不出现点不动的幽灵入口。页签关闭时浮层的 pruneTabs 会清条目，
// 但浮层未挂载期间（如插件停用）没有 prune，这里仍然兜底。
export function useSessionBrowserBindings(
  workspaceKey: string | null,
  sessionId: string | null | undefined,
): SessionBrowserBinding[] {
  const bindings = useBrowserTabBindingStore((state) =>
    workspaceKey && sessionId
      ? cachedSelectSessionBoundTabs(state, workspaceKey, sessionId)
      : EMPTY,
  );
  const tabs = useExtensionBrowserSurfaceStore((state) => state.tabs);
  return useMemo(() => {
    if (bindings.length === 0) return [];
    const result: SessionBrowserBinding[] = [];
    for (const binding of bindings) {
      const tab = tabs.find((item) => item.id === binding.tabId);
      if (!tab) continue;
      result.push({
        tabId: binding.tabId,
        gen: binding.gen,
        boundAt: binding.boundAt,
        title: tab.title || null,
        lastUrl: tab.lastUrl,
      });
    }
    return result;
  }, [bindings, tabs]);
}

// 徽标 / 气泡的提示文案（两处共用，勿在组件里复制）：单页签带页签标题，多页签报数量。
export function formatSessionBindingTooltip(
  bindings: SessionBrowserBinding[],
  intl: IntlInstance,
): string {
  if (bindings.length === 1) {
    const title = bindings[0]?.title;
    return intl.formatMessage(
      { id: "browser.boundBadgeOne" },
      { title: title || intl.formatMessage({ id: "browser.bindingUntitledTab" }) },
    );
  }
  return intl.formatMessage({ id: "browser.boundBadgeMany" }, { count: bindings.length });
}
