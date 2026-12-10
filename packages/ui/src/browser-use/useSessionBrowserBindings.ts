import { useMemo } from "react";
import {
  useBrowserPanelBindingStore,
  type BrowserBindingEntry,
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

const EMPTY: SessionBrowserBinding[] = [];

// U3-19 绑定回流读取端（面板级绑定，2026-12-10）：会话绑定的是浏览器面板——绑定命中
// 时该会话名下页签 = 面板全部存活页签（surface store，内存）；未绑定或绑定给别的会话
// 则为空。重启后面板页签集合已重置，交集天然过滤；面板未挂载期间没有存活页签，同样
// 兜底为空，会话侧徽标 / 气泡不出现点不动的幽灵入口。
export function useSessionBrowserBindings(
  workspaceKey: string | null,
  sessionId: string | null | undefined,
): SessionBrowserBinding[] {
  const binding = useBrowserPanelBindingStore((state) =>
    workspaceKey ? state.byWorkspace[workspaceKey] : undefined,
  );
  const tabs = useExtensionBrowserSurfaceStore((state) => state.tabs);
  return useMemo(() => {
    if (!sessionId || !binding || binding.sessionId !== sessionId || tabs.length === 0) {
      return EMPTY;
    }
    return tabs.map((tab) => ({
      tabId: tab.id,
      gen: binding.gen,
      boundAt: binding.boundAt,
      title: tab.title || null,
      lastUrl: tab.lastUrl,
    }));
  }, [binding, sessionId, tabs]);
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

export type { BrowserBindingEntry };
