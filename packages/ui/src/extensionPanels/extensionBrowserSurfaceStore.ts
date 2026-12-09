import { create } from "zustand";
import type { ExtensionPanelPageRequest } from "@/extensionPanels/extensionPanelPageStore.js";

// 区块 3 · U3-19：浏览器面板（kind:"browser"）复合浮层的承载状态（多标签版）。
// 分工：插件面板 iframe 只出 chrome（地址栏 / 按钮等 UI，只操作「当前激活标签」），
// 网页像素由宿主网页承载区渲染（每个标签一个独立 `<webview>` guest）。
// keep-alive：browser 面板首开后登记常驻面板；浮层关闭（active 清空）只 hidden 不卸载
// ——所有标签的 iframe 与 webview 都保持存活。切换 browser 面板 / 插件停用整份清理。
// 标签上限 10（软上限）：webview guest = 独立进程，防失控膨胀；不做驻留淘汰（二期）。

export interface BrowserSurfaceTab {
  id: string;
  title: string;
  lastUrl: string | null;
  createdAt: number;
}

export const BROWSER_SURFACE_MAX_TABS = 10;

interface ExtensionBrowserSurfaceState {
  /** 首开登记的常驻面板；null = 从未打开过（浮层不渲染）。 */
  residentPanel: ExtensionPanelPageRequest | null;
  /** 标签页集合（顺序 = 标签条顺序）。 */
  tabs: BrowserSurfaceTab[];
  /** 当前激活标签 id；null = 未打开。 */
  activeTabId: string | null;
  /** 激活标签的最近 URL / 标题镜像：WorkspaceHeader 标题区与恢复逻辑消费。 */
  lastUrl: string | null;
  lastTitle: string;
  /**
   * 首页（U3-19）：浏览器设置页（settings-nav-item 面板）经 plugin-data 写入、宿主浮层
   * 读取后镜像到这里；新开标签与仍空白的激活标签加载它。null = 空白页（缺省行为）。
   */
  homepageUrl: string | null;
}

function newTab(): BrowserSurfaceTab {
  return { id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, title: "", lastUrl: null, createdAt: Date.now() };
}

export const useExtensionBrowserSurfaceStore = create<ExtensionBrowserSurfaceState>(() => ({
  residentPanel: null,
  tabs: [],
  activeTabId: null,
  lastUrl: null,
  lastTitle: "",
  homepageUrl: null,
}));

/** 首开 / 切换 browser 面板时登记常驻面板（幂等；同面板重复调用无副作用），并重置为单标签。 */
export function setResidentBrowserPanel(panel: ExtensionPanelPageRequest): void {
  const { residentPanel } = useExtensionBrowserSurfaceStore.getState();
  if (residentPanel?.key === panel.key) return;
  const tab = newTab();
  useExtensionBrowserSurfaceStore.setState({
    residentPanel: panel,
    tabs: [tab],
    activeTabId: tab.id,
    lastUrl: null,
    lastTitle: "",
  });
}

/** 新开页签：url 传入 = 直接落到该页（右键「在新页签打开链接」），否则落首页/空白。 */
export function addBrowserSurfaceTab(url?: string): string | null {
  const { tabs, homepageUrl } = useExtensionBrowserSurfaceStore.getState();
  if (tabs.length >= BROWSER_SURFACE_MAX_TABS) return null;
  const tab = newTab();
  // 新标签落显式 URL > 首页（设置页配置）> 空白（deferEmptyGuest 下零成本）。
  const targetUrl = url ?? homepageUrl;
  if (targetUrl) tab.lastUrl = targetUrl;
  useExtensionBrowserSurfaceStore.setState({ tabs: [...tabs, tab], activeTabId: tab.id });
  return tab.id;
}

/** 设置页保存首页后由宿主浮层回写（newTab / 空白激活标签据此导航）。 */
export function setBrowserSurfaceHomepage(url: string | null): void {
  useExtensionBrowserSurfaceStore.setState({ homepageUrl: url });
}

/** 关闭标签：若关闭的是激活页则顺移激活位；最后一个标签由浮层负责整页关闭。 */
export function closeBrowserSurfaceTab(tabId: string): void {
  const { tabs, activeTabId } = useExtensionBrowserSurfaceStore.getState();
  const index = tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return;
  const next = tabs.filter((tab) => tab.id !== tabId);
  let nextActive = activeTabId;
  if (activeTabId === tabId) {
    nextActive = next[Math.min(index, next.length - 1)]?.id ?? null;
  }
  const activeEntry = next.find((tab) => tab.id === nextActive);
  useExtensionBrowserSurfaceStore.setState({
    tabs: next,
    activeTabId: nextActive,
    lastUrl: activeEntry?.lastUrl ?? null,
    lastTitle: activeEntry?.title ?? "",
  });
}

export function setActiveBrowserSurfaceTab(tabId: string): void {
  const { tabs } = useExtensionBrowserSurfaceStore.getState();
  const activeEntry = tabs.find((tab) => tab.id === tabId);
  if (!activeEntry) return;
  useExtensionBrowserSurfaceStore.setState({
    activeTabId: tabId,
    lastUrl: activeEntry.lastUrl,
    lastTitle: activeEntry.title,
  });
}

/** 承载区 chrome 状态变化：按标签记账；激活标签同步镜像到 lastUrl / lastTitle。 */
export function setBrowserSurfaceTabPageState(
  tabId: string,
  patch: { url?: string; title?: string },
): void {
  // about:blank 是 deferEmptyGuest 的占位首航，不是「访问过的页面」：写进 lastUrl 会让
  // 首页导航的「激活标签仍空白」判断失效（首开 homepage 异步读回时 tab 已被污染），
  // 恢复重挂时还会把空白页冻结成 initialUrl。title 照写（空白页为空，无影响）。
  const urlPatch = patch.url === "about:blank" ? {} : patch.url !== undefined
    ? { lastUrl: patch.url }
    : {};
  const { tabs, activeTabId } = useExtensionBrowserSurfaceStore.getState();
  const next = tabs.map((tab) =>
    tab.id === tabId
      ? {
          ...tab,
          ...urlPatch,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
        }
      : tab,
  );
  const activeEntry = next.find((tab) => tab.id === activeTabId);
  useExtensionBrowserSurfaceStore.setState({
    tabs: next,
    ...(activeTabId === tabId
      ? { lastUrl: activeEntry?.lastUrl ?? null, lastTitle: activeEntry?.title ?? "" }
      : {}),
  });
}

/** 常驻面板所属插件停用 / 卸载时清理（浮层的插件投影盯守 effect 调用）。 */
export function dropResidentBrowserPanel(panelKey: string): void {
  const { residentPanel } = useExtensionBrowserSurfaceStore.getState();
  if (residentPanel?.key !== panelKey) return;
  useExtensionBrowserSurfaceStore.setState({
    residentPanel: null,
    tabs: [],
    activeTabId: null,
    lastUrl: null,
    lastTitle: "",
  });
}
