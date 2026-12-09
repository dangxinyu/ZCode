import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkIcon,
  DownloadIcon,
  FileCodeIcon,
  FolderIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  PenLineIcon,
  PlusIcon,
  StarIcon,
  TrashIcon,
  XIcon,
} from "lucide-react";
import type { IPluginManagementService } from "@zcode/services";
import {
  type PluginPanelBrowserCommand,
  type PluginPanelBrowserMenuItem,
  type PluginPanelBrowserState,
} from "@zcode/shared";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { parseNetscapeBookmarksHtml } from "@/browser-use/browserBookmarkImport.js";
import {
  useBrowserBookmarkStore,
  type BrowserBookmarkNode,
} from "@/browser-use/browserBookmarkStore.js";
import { HumanBrowserView } from "@/browser-use/HumanBrowserView.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { useExtensionPanelPageStore } from "@/extensionPanels/extensionPanelPageStore.js";
import {
  addBrowserSurfaceTab,
  BROWSER_SURFACE_MAX_TABS,
  closeBrowserSurfaceTab,
  dropResidentBrowserPanel,
  setActiveBrowserSurfaceTab,
  setBrowserSurfaceHomepage,
  setBrowserSurfaceTabPageState,
  setResidentBrowserPanel,
  useExtensionBrowserSurfaceStore,
} from "@/extensionPanels/extensionBrowserSurfaceStore.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { useBrowserNavHistoryStore } from "@/browser-use/browserNavHistoryStore.js";
import {
  parseUserscriptHeader,
  useBrowserUserscriptStore,
  type BrowserUserscriptEntry,
} from "@/browser-use/browserUserscriptStore.js";
import { Switch } from "@/components/ui/switch.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";

/** 书签栏溢出折叠：末尾「⋯」按钮占位宽度（量宽时预留）。 */
const BOOKMARK_OVERFLOW_BTN_RESERVE = 30;

/** 新建脚本的骨架：@name + @match 头，编辑器里继续补。 */
const USERSCRIPT_TEMPLATE = `// ==UserScript==
// @name 新脚本
// @match https://*/*
// ==/UserScript==

`;

/** 历史条目时间戳展示：当天只显时分，跨天带上月/日。 */
function formatHistoryTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const hhmm = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return date.toDateString() === now.toDateString()
    ? hhmm
    : `${date.getMonth() + 1}/${date.getDate()} ${hhmm}`;
}

/** 书签文件夹子层（Chrome 语义）：url → 跳转项，folder → 嵌套子菜单；递归渲染任意深度。 */
function BookmarkFolderChildren({
  nodes,
  onNavigate,
}: {
  nodes: BrowserBookmarkNode[];
  onNavigate: (url: string) => void;
}) {
  return (
    <>
      {nodes.map((child) =>
        child.kind === "url" ? (
          <DropdownMenuItem key={child.id} onSelect={() => onNavigate(child.url ?? "")}>
            <BookmarkFavicon node={child} />
            <span className="min-w-0 max-w-64 truncate">{child.title || child.url}</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuSub key={child.id}>
            <DropdownMenuSubTrigger>
              <BookmarkFavicon node={child} />
              <span className="min-w-0 max-w-56 truncate">{child.title || "文件夹"}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <BookmarkFolderChildren nodes={child.children ?? []} onNavigate={onNavigate} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ),
      )}
    </>
  );
}

const FAVICON_FALLBACK_COLORS = [
  "#4f6ef7",
  "#16a34a",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
];

function bookmarkFaviconDomain(node: BrowserBookmarkNode): string | null {
  if (node.kind !== "url" || !node.url) return null;
  try {
    return new URL(node.url).hostname;
  } catch {
    return null;
  }
}

/** 书签 logo：iconUrl（收藏时页面 favicon）优先 → Google favicon 服务（按域名）→ 字母色块。 */
function BookmarkFavicon({ node }: { node: BrowserBookmarkNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [node.iconUrl, node.url]);
  if (node.kind === "folder") {
    return <FolderIcon className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />;
  }
  const domain = bookmarkFaviconDomain(node);
  const src =
    node.iconUrl ?? (domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=32` : null);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        className="size-3.5 shrink-0 rounded-[3px] object-contain"
        onError={() => setFailed(true)}
      />
    );
  }
  const label = (node.title || node.url || "?").trim().charAt(0).toUpperCase() || "?";
  const hash = [...(domain ?? node.url ?? "")].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return (
    <span
      className="flex size-3.5 shrink-0 items-center justify-center rounded-[3px] text-[9px] font-semibold leading-none text-white"
      style={{ backgroundColor: FAVICON_FALLBACK_COLORS[hash % FAVICON_FALLBACK_COLORS.length] }}
    >
      {label}
    </span>
  );
}

// 区块 3 · U3-19：浏览器面板（kind:"browser"）复合浮层宿主。
// 分工 = 宿主承接、插件主导：chrome 区（上方 56px）挂插件面板 iframe（地址栏 / 按钮等
// UI 由插件绘制），网页承载区（下方）挂宿主 HumanBrowserView（chrome:"none"），
// 双向经桥协作——面板发 host/browser-* 指令（需 browser-control 权限），宿主把承载区
// chrome 状态经 browser-state-changed 整帧推回。
// keep-alive：首开后登记常驻面板（extensionBrowserSurfaceStore），浮层关闭只 hidden
// 不卸载，iframe 与 webview 都保持存活；切换到别的 browser 面板或插件停用才销毁。
// 渲染位置与 ExtensionPanelPageOverlay 同款（conversation frame 内 absolute inset 覆盖层）。

const log = logger;

const EMPTY_BROWSER_SURFACE_STATE: PluginPanelBrowserState = {
  url: "",
  title: "",
  isLoading: false,
  canGoBack: false,
  canGoForward: false,
};

/** 已编号的承载区指令（UnifiedBrowserView 按 id 去重消费）。 */
type DispatchedBrowserCommand = PluginPanelBrowserCommand & { id: string };

/**
 * 网页承载区：initialUrl 在挂载瞬间冻结（store 的 lastUrl 回写绝不反灌成新的恢复导航），
 * 按 panelKey 重挂载——切换 browser 面板 = 全新承载区，旧 guest 随卸载销毁。
 */
function BrowserSurfaceViewport({
  panelKey,
  tabId,
  lastUrl,
  isVisible,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  commandRequest,
  onChromeStateChange,
  onPageMetadataChange,
  browserContextMenu,
  onRequestNewTab,
  onBookmarkCurrentPage,
  devtoolsSuppressed,
}: {
  panelKey: string;
  /** 标签 id：browserKey / viewport key 均含它——main 侧 attach 按 key 绑定，多标签必须互异。 */
  tabId: string;
  lastUrl: string | null;
  isVisible: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  commandRequest: DispatchedBrowserCommand | null;
  onChromeStateChange: (state: PluginPanelBrowserState) => void;
  /** 承载区右键菜单配置（U3-19）：宿主内置调试工具 + 插件注册项，透传给 UnifiedBrowserView。 */
  browserContextMenu: {
    pluginItems: PluginPanelBrowserMenuItem[];
    onPluginMenuItemClick: (itemId: string) => void;
  } | null;
  /** 右键「在新页签打开链接」：上浮到浮层（新开浏览器页签并导航）。 */
  onRequestNewTab?: (url: string) => void;
  /** 右键「收藏此页」：上浮到浮层（书签记账 + 抽屉反馈）。 */
  onBookmarkCurrentPage?: () => void;
  /** 页面 title/favicon 上报（书签栏 logo 取 favicon）。 */
  onPageMetadataChange?: (metadata: { title?: string; faviconUrl?: string | null }) => void;
  /** 历史抽屉等宿主浮层打开时置 true：原生停靠 DevTools 视图临时让位（原生层盖住 DOM）。 */
  devtoolsSuppressed: boolean;
}) {
  const [initialUrl] = useState(() => lastUrl ?? undefined);
  return (
    <HumanBrowserView
      key={tabId}
      browserKey={`browser-plugin:${panelKey}::${tabId}`}
      deferEmptyGuest
      isVisible={isVisible}
      isSelected={isVisible}
      initialUrl={initialUrl}
      workspacePath={workspacePath}
      workspaceIdentity={workspaceIdentity}
      remoteSessionId={remoteSessionId}
      // 不绑定对话：浏览器面板的承载区与具体会话无关（同侧栏 human tab 缺省语义）。
      sessionId="unscoped"
      // 不在 side-pane tab 体系里：跳过 residency 上报（main 按 renderer scope 找不到会报错）。
      reportResidency={false}
      chrome="none"
      commandRequest={commandRequest}
      onChromeStateChange={onChromeStateChange}
      onPageMetadataChange={(metadata) => onPageMetadataChange?.(metadata)}
      browserContextMenu={browserContextMenu}
      onRequestNewTab={onRequestNewTab}
      onBookmarkCurrentPage={onBookmarkCurrentPage}
      devtoolsSuppressed={devtoolsSuppressed}
    />
  );
}

export function ExtensionBrowserPageOverlay({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  browserSurfaceSupported = true,
}: {
  workspacePath?: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  /** 壳层是否支持内嵌 webview（Web / 手机端不支持）：不支持时浏览器页自动关闭且不渲染。 */
  browserSurfaceSupported?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const active = useExtensionPanelPageStore((state) => state.active);
  const close = useExtensionPanelPageStore((state) => state.close);
  const residentPanel = useExtensionBrowserSurfaceStore((state) => state.residentPanel);
  const tabs = useExtensionBrowserSurfaceStore((state) => state.tabs);
  const activeTabId = useExtensionBrowserSurfaceStore((state) => state.activeTabId);
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const plugins = usePluginManagementStore((state) => state.plugins);

  // 首开登记 keep-alive 常驻面板；切换到另一个 browser 面板时替换（旧实例随卸载销毁）。
  useEffect(() => {
    if (active?.kind === "browser") {
      setResidentBrowserPanel(active);
    }
  }, [active]);

  // 插件停用 / 卸载：常驻面板整份清理（active 的关闭由普通浮层的同款盯守负责）。
  useEffect(() => {
    if (!residentPanel) return;
    const stillMounted = plugins.some(
      (plugin) =>
        plugin.id === residentPanel.pluginId &&
        plugin.source === "extension" &&
        plugin.enabled &&
        plugin.ui?.panels.some((panel) => panel.id === residentPanel.panelId),
    );
    if (!stillMounted) {
      log.info(
        `[extension-panel] drop resident browser page (plugin ${residentPanel.pluginName} disabled or removed) panel=${residentPanel.panelId}`,
      );
      dropResidentBrowserPanel(residentPanel.key);
    }
  }, [plugins, residentPanel]);

  const [commandRequest, setCommandRequest] = useState<DispatchedBrowserCommand | null>(null);
  const [surfaceState, setSurfaceState] = useState<PluginPanelBrowserState>(
    EMPTY_BROWSER_SURFACE_STATE,
  );
  const commandSeqRef = useRef(0);
  const handleBrowserCommand = useCallback((command: PluginPanelBrowserCommand) => {
    commandSeqRef.current += 1;
    setCommandRequest({ id: `ext-browser-${commandSeqRef.current}`, ...command });
  }, []);
  // 多标签（U3-19）：每个标签独立 `<webview>` guest，chrome 状态按标签记账；
  // 插件 chrome 与 Header 标题只跟随「激活标签」（隐藏标签不推送也不镜像）。
  const tabStateCacheRef = useRef<Map<string, PluginPanelBrowserState>>(new Map());
  const activeTabIdRef = useRef<string | null>(null);
  const handleChromeStateChange = useCallback(
    (tabId: string, state: PluginPanelBrowserState) => {
      tabStateCacheRef.current.set(tabId, state);
      if (activeTabIdRef.current !== tabId) return;
      setSurfaceState(state);
      setBrowserSurfaceTabPageState(tabId, {
        title: state.title,
        ...(state.url ? { url: state.url } : {}),
      });
    },
    [],
  );
  // 页面 favicon（书签栏 logo）：guest page-favicon-updated 经 UnifiedBrowserView
  // metadata 回调上报，按标签记账；收藏瞬间取激活标签的 favicon 落进书签节点。
  const tabFaviconRef = useRef<Map<string, string | null>>(new Map());
  const [activeTabFavicon, setActiveTabFavicon] = useState<string | null>(null);
  const handlePageMetadataChange = useCallback(
    (tabId: string, metadata: { title?: string; faviconUrl?: string | null }) => {
      tabFaviconRef.current.set(tabId, metadata.faviconUrl ?? null);
      if (activeTabIdRef.current === tabId) {
        setActiveTabFavicon(metadata.faviconUrl ?? null);
      }
    },
    [],
  );

  // 承载区右键菜单扩展点（U3-19）：面板注册项暂存在浮层，点击经 seq 信号回传面板。
  const [pluginMenuItems, setPluginMenuItems] = useState<PluginPanelBrowserMenuItem[]>([]);
  const [browserMenuAction, setBrowserMenuAction] = useState<{ id: string; seq: number } | null>(
    null,
  );
  const menuActionSeqRef = useRef(0);
  const handleBrowserMenuRegister = useCallback((items: PluginPanelBrowserMenuItem[]) => {
    setPluginMenuItems(items);
  }, []);
  const handlePluginMenuItemClick = useCallback((itemId: string) => {
    menuActionSeqRef.current += 1;
    setBrowserMenuAction({ id: itemId, seq: menuActionSeqRef.current });
  }, []);
  const browserContextMenu = useMemo(
    () => ({ pluginItems: pluginMenuItems, onPluginMenuItemClick: handlePluginMenuItemClick }),
    [pluginMenuItems, handlePluginMenuItemClick],
  );
  // 右键「在新页签打开链接」（U3-19）：复用新建页签流，显式 URL 直接落页（超上限静默忽略）。
  const handleBrowserOpenInNewTab = useCallback((url: string) => {
    addBrowserSurfaceTab(url);
  }, []);

  // 承载区右侧抽屉（U3-19）：history = 浏览历史，scripts = 用户脚本管理（一期宿主简版）。
  // 互斥；打开期间原生停靠 DevTools 让位（原生层盖住 DOM，见 devtoolsSuppressed）。
  const [browserDrawer, setBrowserDrawer] = useState<"history" | "scripts" | null>(null);
  // 抽屉外点击自动收起（U3-19）：guest 网页与插件地址栏的点击不产生宿主 DOM 事件，但都会
  // 抢焦点（实测 focusin 落在 webview / 面板 iframe 元素上）——宿主 DOM 内点击用 pointerdown
  // 捕获、guest / iframe 点击用 focusin 捕获，两类都放行抽屉内部与两个开关按钮（开关自管开合）。
  // Esc 同步收起。原生停靠 DevTools 是显式开关，不在此列。
  // 打开抽屉时把焦点交给抽屉容器：guest / iframe 本来就持有焦点时再点它们不产生 focusin，
  // 「抽屉外点击收起」会漏——先聚焦容器，之后任何外部点击都是「焦点被抢走」，监听必触发。
  useEffect(() => {
    if (!browserDrawer) return;
    const el = document.querySelector(
      `[data-testid="extension-browser-${browserDrawer}-drawer"]`,
    );
    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  }, [browserDrawer]);
  useEffect(() => {
    if (!browserDrawer) return;
    const isInside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return true;
      return (
        target.closest('[data-testid="extension-browser-history-drawer"]') !== null ||
        target.closest('[data-testid="extension-browser-scripts-drawer"]') !== null ||
        target.closest('[data-testid="extension-browser-history-toggle"]') !== null ||
        target.closest('[data-testid="extension-browser-bookmark-add"]') !== null ||
        target.closest('[data-testid="extension-browser-userscripts-toggle"]') !== null
      );
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (!isInside(event.target)) setBrowserDrawer(null);
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInside(event.target)) setBrowserDrawer(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBrowserDrawer(null);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    // webview 获焦只派发不冒泡的 focus（实测无 focusin）——两个都挂，capture 均可收到。
    document.addEventListener("focus", handleFocusIn, true);
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("focus", handleFocusIn, true);
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [browserDrawer]);
  const navHistoryEntries = useBrowserNavHistoryStore((state) => state.entries);
  const removeNavHistoryEntry = useBrowserNavHistoryStore((state) => state.removeEntry);
  const clearNavHistory = useBrowserNavHistoryStore((state) => state.clear);
  // 书签（U3-19 默认支持，Chrome 语义）：星标 = 收藏当前页到根层（按 URL 去重）；
  // 书签栏条 = 根层平铺（url + 文件夹）；数据树模型经 localStorage 持久化。
  const bookmarkNodes = useBrowserBookmarkStore((state) => state.nodes);
  const bookmarkBarVisible = useBrowserBookmarkStore((state) => state.barVisible);
  const addBookmarkUrl = useBrowserBookmarkStore((state) => state.addUrl);
  const addBookmarkFolder = useBrowserBookmarkStore((state) => state.addFolder);
  const importBookmarkTree = useBrowserBookmarkStore((state) => state.importTree);
  const removeBookmarkNode = useBrowserBookmarkStore((state) => state.removeNode);
  const moveBookmarkNode = useBrowserBookmarkStore((state) => state.moveNode);
  const renameBookmarkNode = useBrowserBookmarkStore((state) => state.renameNode);
  const toggleBookmarkBarVisible = useBrowserBookmarkStore((state) => state.toggleBarVisible);
  const surfaceUrl = surfaceState.url ?? "";
  const currentBookmark = useMemo(
    () => bookmarkNodes.find((node) => node.kind === "url" && node.url === surfaceUrl),
    [bookmarkNodes, surfaceUrl],
  );
  const isCurrentPageBookmarked = Boolean(currentBookmark);
  const handleBookmarkToggle = useCallback(() => {
    if (!surfaceUrl) return;
    // toggle：已收藏 → 移除；未收藏 → 记账（icon 取激活标签页面 favicon）。点星标不弹窗。
    if (currentBookmark) {
      removeBookmarkNode(currentBookmark.id);
      return;
    }
    addBookmarkUrl(surfaceUrl, surfaceState.title ?? "", activeTabFavicon);
  }, [
    activeTabFavicon,
    addBookmarkUrl,
    currentBookmark,
    removeBookmarkNode,
    surfaceState.title,
    surfaceUrl,
  ]);
  const userscriptEntries = useBrowserUserscriptStore((state) => state.entries);
  const addUserscript = useBrowserUserscriptStore((state) => state.add);
  const updateUserscript = useBrowserUserscriptStore((state) => state.update);
  const removeUserscript = useBrowserUserscriptStore((state) => state.remove);
  /**
   * 脚本编辑器为「草稿模式」：id=null 表示新建/导入草稿，保存时才落库（取消即丢弃）；
   * id 非 null 表示编辑已有脚本，保存前需二次确认覆盖。新增条目一律默认停用。
   */
  const [editingScript, setEditingScript] = useState<{ id: string | null; code: string } | null>(
    null,
  );
  // 从 URL 导入（U3-19）：渲染器 fetch 受 CSP/CORS 限制，正文经 main 代取（userscriptFetchUrl）。
  const platform = usePlatform();
  const requestConfirmation = useConfirmDialog();
  // ── 书签栏（U3-19 Chrome 语义）：左端入口菜单 + 根层平铺；文件夹下拉、条目右键、导入。
  const [bookmarkFolderDialog, setBookmarkFolderDialog] = useState<{
    mode: "new-folder" | "rename";
    nodeId?: string;
    value: string;
  } | null>(null);
  const [bookmarkImporting, setBookmarkImporting] = useState(false);
  const bookmarkFileInputRef = useRef<HTMLInputElement>(null);
  const navigateBookmark = useCallback(
    (url: string) => {
      if (!url) return;
      handleBrowserCommand({ kind: "navigate", url });
    },
    [handleBrowserCommand],
  );
  const handleRemoveBookmarkFolder = useCallback(
    async (node: BrowserBookmarkNode) => {
      const confirmed = await requestConfirmation({
        title: intl.formatMessage({ id: "browser.bookmarkFolderDeleteTitle" }),
        description: intl.formatMessage(
          { id: "browser.bookmarkFolderDeleteDescription" },
          { name: node.title },
        ),
        confirmLabel: intl.formatMessage({ id: "browser.bookmarksDelete" }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      removeBookmarkNode(node.id);
    },
    [intl, removeBookmarkNode, requestConfirmation],
  );
  // 同步本机 Chrome 收藏：main 读 Chrome 自己的 Bookmarks JSON（书签栏平铺并入，
  // 其他书签 + 同步书签落「其他书签」文件夹），只读不碰凭据。
  const handleImportChromeBookmarks = useCallback(async () => {
    if (bookmarkImporting) return;
    setBookmarkImporting(true);
    try {
      const result = await platform.getPluginBrowserChromeBookmarks?.();
      if (!result?.ok || !result.bar) {
        await requestConfirmation({
          title: intl.formatMessage({ id: "browser.bookmarkSyncFailedTitle" }),
          description: intl.formatMessage({
            id:
              result?.error === "chrome_profile_not_found"
                ? "browser.bookmarkSyncNoChrome"
                : "browser.bookmarkSyncUnreadable",
          }),
          confirmLabel: intl.formatMessage({ id: "browser.bookmarkSyncConfirm" }),
        });
        return;
      }
      const otherCount = result.other?.length ?? 0;
      const imported: BrowserBookmarkNode[] = [
        ...result.bar,
        ...(otherCount > 0
          ? [
              {
                id: `chrome-other-${Date.now()}`,
                kind: "folder" as const,
                title: intl.formatMessage({ id: "browser.bookmarkOtherFolder" }),
                ts: Date.now(),
                children: result.other ?? [],
              },
            ]
          : []),
      ];
      const count = importBookmarkTree(imported);
      if (count === 0) {
        await requestConfirmation({
          title: intl.formatMessage({ id: "browser.bookmarkSyncEmptyTitle" }),
          description: intl.formatMessage({ id: "browser.bookmarkSyncNoChrome" }),
          confirmLabel: intl.formatMessage({ id: "browser.bookmarkSyncConfirm" }),
        });
      }
    } finally {
      setBookmarkImporting(false);
    }
  }, [importBookmarkTree, intl, bookmarkImporting, platform, requestConfirmation]);
  // Netscape 书签文件导入（Chrome「导出书签」等）：整棵树落同名文件夹。
  const handleBookmarkFilePicked = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      try {
        const html = await file.text();
        const tree = parseNetscapeBookmarksHtml(html);
        if (tree.length === 0) {
          await requestConfirmation({
            title: intl.formatMessage({ id: "browser.bookmarkImportEmptyTitle" }),
            description: intl.formatMessage({ id: "browser.bookmarkImportUnrecognized" }),
            confirmLabel: intl.formatMessage({ id: "browser.bookmarkSyncConfirm" }),
          });
          return;
        }
        importBookmarkTree([
          {
            id: `import-${Date.now()}`,
            kind: "folder",
            title: file.name.replace(/\.html?$/i, "") || "导入的书签",
            ts: Date.now(),
            children: tree,
          },
        ]);
      } catch {
        await requestConfirmation({
          title: intl.formatMessage({ id: "browser.bookmarkImportEmptyTitle" }),
          description: intl.formatMessage({ id: "browser.bookmarkImportUnrecognized" }),
          confirmLabel: intl.formatMessage({ id: "browser.bookmarkSyncConfirm" }),
        });
      }
    },
    [importBookmarkTree, intl, requestConfirmation],
  );
  const handleBookmarkFolderDialogSubmit = useCallback(() => {
    if (!bookmarkFolderDialog) return;
    if (bookmarkFolderDialog.mode === "new-folder") {
      addBookmarkFolder(bookmarkFolderDialog.value);
    } else if (bookmarkFolderDialog.nodeId) {
      renameBookmarkNode(bookmarkFolderDialog.nodeId, bookmarkFolderDialog.value);
    }
    setBookmarkFolderDialog(null);
  }, [addBookmarkFolder, bookmarkFolderDialog, renameBookmarkNode]);
  // 拖拽排序（Chrome 语义）：dragId 存 ref（dataTransfer 在 dragover 不可读）；hint 双份
  // （ref 供 drop 读最新值、state 驱动插入指示线），dragend/drop 双清。跨层 before/after
  // 一期不支持——store 侧同层判定会静默忽略。
  const dragBookmarkIdRef = useRef<string | null>(null);
  const dragHintRef = useRef<{ id: string; position: "before" | "after" | "into" } | null>(null);
  const [dragHint, setDragHint] = useState<{ id: string; position: "before" | "after" | "into" } | null>(
    null,
  );
  const clearBookmarkDrag = useCallback(() => {
    dragBookmarkIdRef.current = null;
    dragHintRef.current = null;
    setDragHint(null);
  }, []);
  const handleBookmarkDragOver = useCallback(
    (event: React.DragEvent<HTMLElement>, node: BrowserBookmarkNode) => {
      const dragId = dragBookmarkIdRef.current;
      if (!dragId || dragId === node.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / Math.max(rect.width, 1);
      const position: "before" | "after" | "into" = node.kind === "folder"
        ? ratio < 0.35
          ? "before"
          : ratio > 0.65
            ? "after"
            : "into"
        : ratio < 0.5
          ? "before"
          : "after";
      const hint = { id: node.id, position };
      dragHintRef.current = hint;
      setDragHint((current) =>
        current?.id === hint.id && current.position === hint.position ? current : hint,
      );
    },
    [],
  );
  const handleBookmarkDrop = useCallback(
    (node: BrowserBookmarkNode) => {
      const dragId = dragBookmarkIdRef.current;
      const hint = dragHintRef.current;
      clearBookmarkDrag();
      if (!dragId || !hint || hint.id !== node.id || dragId === node.id) return;
      moveBookmarkNode(dragId, node.id, hint.position);
    },
    [clearBookmarkDrag, moveBookmarkNode],
  );
  // 溢出折叠「⋯」（Chrome 同款）：不滚动。两阶段测量防死锁——旧方案折叠到 0 条后
  // DOM 无条目可量、ref map 全 undefined、测量早退，overflowStart 永久卡 0（实测
  // Resize 重测也救不回来）。现在：measuring 帧渲染全部条目直接量 DOM offsetWidth，
  // 量完才裁剪渲染；任何时刻测量都基于真实 DOM，无状态闭环。
  const bookmarkBarRef = useRef<HTMLDivElement | null>(null);
  const [bookmarkOverflow, setBookmarkOverflow] = useState<{
    start: number;
    measuring: boolean;
  }>({ start: 0, measuring: true });
  useLayoutEffect(() => {
    // measuring=true：本帧渲染了全部条目（容器 overflow-hidden 不露馅），同步量宽。
    if (!bookmarkOverflow.measuring) return;
    const container = bookmarkBarRef.current;
    if (!container) return;
    const available = container.clientWidth - BOOKMARK_OVERFLOW_BTN_RESERVE;
    const items = Array.from(container.querySelectorAll<HTMLElement>("[data-bookmark-item]"));
    let start = bookmarkNodes.length;
    if (available > 0 && items.length === bookmarkNodes.length) {
      let acc = 0;
      for (const item of items) {
        acc += item.offsetWidth;
        if (acc > available) {
          start = items.indexOf(item);
          break;
        }
      }
    } else if (available <= 0) {
      start = 0;
    }
    setBookmarkOverflow({ start, measuring: false });
  }, [bookmarkOverflow.measuring, bookmarkNodes]);
  useEffect(() => {
    if (!bookmarkBarVisible) return;
    const container = bookmarkBarRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    // 容器宽变化（窗口 / 侧栏拖拽）→ 回到 measuring 帧重测。observer 必须跟随书签栏
    // 显隐重建：bar 不渲染期间挂载会拿不到节点，重建 DOM 后旧 observe 也指向已拆除
    // 的节点（实测窗口缩小后折叠不再更新）；window resize 作 Electron 拖拽的兜底。
    const requestRemeasure = () => {
      setBookmarkOverflow((current) =>
        current.measuring ? current : { start: current.start, measuring: true },
      );
    };
    const observer = new ResizeObserver(requestRemeasure);
    observer.observe(container);
    window.addEventListener("resize", requestRemeasure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", requestRemeasure);
    };
  }, [bookmarkBarVisible]);
  const [userscriptImportRowOpen, setUserscriptImportRowOpen] = useState(false);
  const [userscriptImportUrl, setUserscriptImportUrl] = useState("");
  const [userscriptImportLoading, setUserscriptImportLoading] = useState(false);
  const [userscriptImportError, setUserscriptImportError] = useState("");
  const handleUserscriptImport = useCallback(async () => {
    const url = userscriptImportUrl.trim();
    if (!url || userscriptImportLoading) return;
    setUserscriptImportLoading(true);
    setUserscriptImportError("");
    try {
      const result = await platform.userscriptFetchUrl?.({ url });
      if (!result?.ok || !result.text) {
        setUserscriptImportError(
          result?.error ?? intl.formatMessage({ id: "browser.userscriptImportFailed" }),
        );
        return;
      }
      setUserscriptImportRowOpen(false);
      setUserscriptImportUrl("");
      setUserscriptImportError("");
      setEditingScript({ id: null, code: result.text });
    } finally {
      setUserscriptImportLoading(false);
    }
  }, [addUserscript, intl, platform, userscriptImportLoading, userscriptImportUrl]);

  // 保存：新建/导入草稿直接落库（默认停用）；编辑已有脚本需二次确认覆盖（destructive）。
  const handleUserscriptSave = useCallback(async () => {
    if (!editingScript) return;
    if (editingScript.id === null) {
      addUserscript(editingScript.code);
      setEditingScript(null);
      return;
    }
    const confirmed = await requestConfirmation({
      title: intl.formatMessage({ id: "browser.userscriptOverwriteTitle" }),
      description: intl.formatMessage({ id: "browser.userscriptOverwriteDescription" }),
      confirmLabel: intl.formatMessage({ id: "browser.userscriptOverwriteConfirm" }),
      confirmVariant: "destructive",
    });
    if (!confirmed) return;
    updateUserscript(editingScript.id, { code: editingScript.code });
    setEditingScript(null);
  }, [addUserscript, editingScript, intl, requestConfirmation, updateUserscript]);
  // 删除：二次确认（destructive），不可撤销。
  const handleUserscriptDelete = useCallback(
    async (entry: BrowserUserscriptEntry) => {
      const confirmed = await requestConfirmation({
        title: intl.formatMessage({ id: "browser.userscriptDeleteTitle" }),
        description: intl.formatMessage(
          { id: "browser.userscriptDeleteDescription" },
          { name: parseUserscriptHeader(entry.code).name },
        ),
        confirmLabel: intl.formatMessage({ id: "browser.userscriptDeleteConfirm" }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      removeUserscript(entry.id);
    },
    [intl, removeUserscript, requestConfirmation],
  );

  // kind:"browser" 的 active 由本浮层承接；没有 active 时按常驻面板 hidden 保活。
  const shown = active?.kind === "browser" ? active : null;
  const mountedPanel = shown ?? residentPanel;
  // 标签切换：插件 chrome 显示目标标签最近一次上报的状态（隐藏中的标签不会主动推送）。
  activeTabIdRef.current = activeTabId;
  useEffect(() => {
    if (!activeTabId) return;
    setSurfaceState(tabStateCacheRef.current.get(activeTabId) ?? EMPTY_BROWSER_SURFACE_STATE);
    setActiveTabFavicon(tabFaviconRef.current.get(activeTabId) ?? null);
  }, [activeTabId]);
  // 最后一个标签关闭 = 关闭整个浏览器页（与真实浏览器一致）。
  useEffect(() => {
    if (residentPanel && tabs.length === 0) {
      log.info("[extension-panel] last browser tab closed, closing browser page");
      dropResidentBrowserPanel(residentPanel.key);
      close();
    }
  }, [close, residentPanel, tabs.length]);

  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  // 插件浏览器 guest 的 popup（target=_blank / window.open，U3-19）：main 按
  // browser-plugin 前缀识别 guest 后推送到这里，落回本浮层开新页签（上限满静默忽略）。
  // 订阅挂在常驻浮层上——浮层 hidden 也接收，链接目标与当前显示页签无关。
  // 命令导航兜底：新页签的 initialUrl 直载可能被 guest 恢复/重挂机制替换成别的 URL
  // （实测 Bing 搜索结果点击落回了首页），dom-ready 后的命令 loadURL 保证最终落真实目标；
  // 若直载已是该 URL，openUrl 按 lastRequestedUrlRef 去重不会二次导航。
  useEffect(() => {
    if (!platform.onPluginBrowserOpenUrl) return;
    return platform.onPluginBrowserOpenUrl((request) => {
      if (!request?.url) return;
      log.info(`[extension-panel] plugin browser guest popup -> new tab url=${request.url}`);
      const tabId = addBrowserSurfaceTab(request.url);
      if (!tabId) return;
      handleBrowserCommand({ kind: "navigate", url: request.url });
    });
  }, [handleBrowserCommand, platform]);

  // 首页（U3-19 设置页）：浏览器页打开 / 切换显示时读设置页写入的插件数据（key=homepage）。
  // 未配置 = 空白页（缺省行为不变）。
  const homepageUrl = useExtensionBrowserSurfaceStore((state) => state.homepageUrl);
  const shownOpen = Boolean(shown);
  useEffect(() => {
    if (!mountedPanel || !workspacePath) return;
    let cancelled = false;
    void pluginService
      .getPluginPanelData({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        pluginId: mountedPanel.pluginId,
        key: "homepage",
      })
      .then((result) => {
        if (cancelled) return;
        const value =
          result?.found && typeof result.value === "string" ? result.value.trim() : "";
        setBrowserSurfaceHomepage(value || null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mountedPanel, pluginService, shownOpen, workspaceIdentity, workspacePath]);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  // 首页应用：激活标签从未真正导航（lastUrl 为空 / 仅 about:blank 占位）时加载首页；
  // 新标签在创建时已带首页（store）。about:blank 双保险：首开时 chrome 状态回推可能
  // 早于 homepage 异步读回抵达（store 已过滤，此处防御旧值），不放过导航窗口。
  useEffect(() => {
    if (!homepageUrl || !activeTab) return;
    if (activeTab.lastUrl && activeTab.lastUrl !== "about:blank") return;
    handleBrowserCommand({ kind: "navigate", url: homepageUrl });
  }, [activeTab, handleBrowserCommand, homepageUrl]);
  // 换面板：上一个面板注册的菜单项与在途回传一并清掉，避免串台。
  useEffect(() => {
    setPluginMenuItems([]);
    setBrowserMenuAction(null);
  }, [mountedPanel?.key]);
  // 壳层不支持 webview（Web / 手机端）：浏览器页立即可感知地关闭，避免入口按钮卡在 active。
  useEffect(() => {
    if (!browserSurfaceSupported && shown) close();
  }, [browserSurfaceSupported, close, shown]);
  if (!browserSurfaceSupported || !mountedPanel || !workspacePath) return null;
  return (
    <div
      className={cn(
        "absolute inset-0 z-30 flex min-h-0 flex-col bg-background [app-region:no-drag]",
        !shown && "hidden",
      )}
      data-testid="extension-browser-page"
    >
      {/* 标签条（U3-19 多标签）：宿主持有标签体系；插件 chrome 只操作激活标签。 */}
      <div
        className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-border bg-background [app-region:no-drag]"
        data-testid="extension-browser-tab-strip"
      >
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeTabId}
            title={tab.title || tab.lastUrl || undefined}
            data-testid={`extension-browser-tab-${tab.id}`}
            className={cn(
              "group flex min-w-36 max-w-52 shrink-0 cursor-pointer items-center gap-1.5 border-r border-border px-3",
              tab.id === activeTabId ? "bg-surface-hover" : "hover:bg-surface-hover/60",
            )}
            onClick={() => setActiveBrowserSurfaceTab(tab.id)}
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-ui-caption",
                tab.id !== activeTabId && "text-foreground-subtle",
              )}
            >
              {tab.title || tab.lastUrl || intl.formatMessage({ id: "browser.tabUntitled" })}
            </span>
            <button
              type="button"
              aria-label={intl.formatMessage({ id: "browser.tabClose" })}
              className="shrink-0 rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-surface-hover"
              onClick={(event) => {
                event.stopPropagation();
                closeBrowserSurfaceTab(tab.id);
              }}
            >
              <XIcon className="size-3" aria-hidden="true" />
            </button>
          </div>
        ))}
        <button
          type="button"
          aria-label={intl.formatMessage({ id: "browser.newTab" })}
          data-testid="extension-browser-tab-new"
          disabled={tabs.length >= BROWSER_SURFACE_MAX_TABS}
          className="flex w-9 shrink-0 items-center justify-center hover:bg-surface-hover disabled:opacity-30"
          onClick={() => addBrowserSurfaceTab()}
        >
          <PlusIcon className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex h-14 shrink-0 items-stretch border-b border-border [app-region:no-drag]">
        <div className="min-h-0 min-w-0 flex-1">
          <ExtensionPanelContainer
            pluginId={mountedPanel.pluginId}
            pluginName={mountedPanel.pluginName}
            panelId={mountedPanel.panelId}
            title={mountedPanel.title}
            entry={mountedPanel.entry}
            permissions={mountedPanel.permissions}
            rootPath={mountedPanel.rootPath}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            pluginService={pluginService}
            invocationContext={mountedPanel.invocationContext}
            onBrowserCommand={handleBrowserCommand}
            onBrowserMenuRegister={handleBrowserMenuRegister}
            browserMenuAction={browserMenuAction}
            browserSurfaceState={surfaceState}
            autoFocusFrame
            onClose={close}
          />
        </div>
        {/* 收藏当前页（U3-19 默认支持）：星标 toggle；收藏后顺手打开书签抽屉确认结果。 */}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({
            id: isCurrentPageBookmarked ? "browser.bookmarkRemove" : "browser.bookmarkAdd",
          })}
          data-testid="extension-browser-bookmark-add"
          className={cn(
            "m-auto mr-1 shrink-0 hover:bg-surface-hover [app-region:no-drag]",
            !surfaceUrl && "hidden",
            isCurrentPageBookmarked && "text-amber-400",
          )}
          disabled={!surfaceUrl}
          onClick={handleBookmarkToggle}
        >
          <StarIcon className="size-4" fill={isCurrentPageBookmarked ? "currentColor" : "none"} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "browser.bookmarks" })}
          data-testid="extension-browser-bookmarks-toggle"
          className={cn(
            "m-auto mr-1 shrink-0 hover:bg-surface-hover [app-region:no-drag]",
            bookmarkBarVisible && "bg-surface-hover",
          )}
          onClick={toggleBookmarkBarVisible}
        >
          <BookmarkIcon className="size-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "browser.userscripts" })}
          data-testid="extension-browser-userscripts-toggle"
          className={cn(
            "m-auto mr-1 shrink-0 hover:bg-surface-hover [app-region:no-drag]",
            browserDrawer === "scripts" && "bg-surface-hover",
          )}
          onClick={() => setBrowserDrawer((drawer) => (drawer === "scripts" ? null : "scripts"))}
        >
          <FileCodeIcon className="size-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "browser.history" })}
          data-testid="extension-browser-history-toggle"
          className={cn(
            "m-auto mr-1 shrink-0 hover:bg-surface-hover [app-region:no-drag]",
            browserDrawer === "history" && "bg-surface-hover",
          )}
          onClick={() => setBrowserDrawer((drawer) => (drawer === "history" ? null : "history"))}
        >
          <HistoryIcon className="size-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "extensionPanels.closePage" })}
          data-testid="extension-browser-page-close"
          className="m-auto mr-2 shrink-0 hover:bg-surface-hover [app-region:no-drag]"
          onClick={() => {
            log.info(
              `[extension-panel] close browser page plugin=${mountedPanel.pluginName} panel=${mountedPanel.panelId}`,
            );
            close();
          }}
        >
          <XIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>
      {/* 书签栏（U3-19 Chrome 语义）：可显隐（chrome 行开关记忆）；不滚动——放不下的条目
          收进末尾「⋯」下拉。左端固定入口菜单（新建文件夹 / 同步 Chrome / 导入文件），
          右侧平铺根层：favicon + 标题，HTML5 dnd 拖拽排序（条目间插入线 / 拖入文件夹），
          url 右键管理，文件夹点击下拉（递归子菜单，尾含重命名/删除）。 */}
      {bookmarkBarVisible ? (
        <div
          ref={bookmarkBarRef}
          className="flex h-8 shrink-0 items-stretch overflow-hidden border-b border-border bg-background [app-region:no-drag]"
          data-testid="extension-browser-bookmark-bar"
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={intl.formatMessage({ id: "browser.bookmarks" })}
                data-testid="extension-browser-bookmark-bar-menu"
                className="flex w-8 shrink-0 items-center justify-center border-r border-border/60 text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
              >
                <BookmarkIcon className="size-3.5" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              <DropdownMenuItem
                onSelect={() => setBookmarkFolderDialog({ mode: "new-folder", value: "" })}
              >
                {intl.formatMessage({ id: "browser.bookmarkNewFolder" })}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => void handleImportChromeBookmarks()}
                disabled={bookmarkImporting}
                data-testid="extension-browser-bookmark-sync-chrome"
              >
                {intl.formatMessage({ id: "browser.bookmarkSyncChrome" })}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => bookmarkFileInputRef.current?.click()}
              >
                {intl.formatMessage({ id: "browser.bookmarkImportFile" })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {(bookmarkOverflow.measuring ? bookmarkNodes : bookmarkNodes.slice(0, bookmarkOverflow.start)).map((node) =>
                node.kind === "url" ? (
                  <ContextMenu key={node.id}>
                    <ContextMenuTrigger asChild>
                      <button
                        type="button"
                        title={node.url ?? ""}
                        draggable
                        onDragStart={(event) => {
                          dragBookmarkIdRef.current = node.id;
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", node.url ?? "");
                        }}
                        onDragEnd={clearBookmarkDrag}
                        onDragOver={(event) => handleBookmarkDragOver(event, node)}
                        onDrop={(event) => {
                          event.preventDefault();
                          handleBookmarkDrop(node);
                        }}
                        data-bookmark-item=""
                        className={cn(
                          "flex h-full max-w-44 shrink-0 items-center gap-1.5 px-2.5 text-ui-caption hover:bg-surface-hover",
                          dragHint?.id === node.id && dragHint.position === "before" &&
                            "[box-shadow:inset_2px_0_0_0_#3b82f6]",
                          dragHint?.id === node.id && dragHint.position === "after" &&
                            "[box-shadow:inset_-2px_0_0_0_#3b82f6]",
                        )}
                        onClick={() => navigateBookmark(node.url ?? "")}
                      >
                        <BookmarkFavicon node={node} />
                        <span className="truncate">{node.title || node.url}</span>
                      </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem onSelect={() => navigateBookmark(node.url ?? "")}>
                        {intl.formatMessage({ id: "browser.bookmarkOpen" })}
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => handleBrowserOpenInNewTab(node.url ?? "")}>
                        {intl.formatMessage({ id: "browser.bookmarkOpenInNewTab" })}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() => removeBookmarkNode(node.id)}
                        className="text-destructive data-[highlighted]:text-destructive"
                      >
                        {intl.formatMessage({ id: "browser.bookmarksDelete" })}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                ) : (
                  <DropdownMenu key={node.id}>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        draggable
                        onDragStart={(event) => {
                          dragBookmarkIdRef.current = node.id;
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", node.title);
                        }}
                        onDragEnd={clearBookmarkDrag}
                        onDragOver={(event) => handleBookmarkDragOver(event, node)}
                        onDrop={(event) => {
                          event.preventDefault();
                          handleBookmarkDrop(node);
                        }}
                        data-bookmark-item=""
                        className={cn(
                          "flex h-full max-w-44 shrink-0 items-center gap-1.5 px-2.5 text-ui-caption hover:bg-surface-hover",
                          dragHint?.id === node.id && dragHint.position === "before" &&
                            "[box-shadow:inset_2px_0_0_0_#3b82f6]",
                          dragHint?.id === node.id && dragHint.position === "after" &&
                            "[box-shadow:inset_-2px_0_0_0_#3b82f6]",
                          dragHint?.id === node.id && dragHint.position === "into" &&
                            "bg-surface-hover [box-shadow:inset_0_0_0_1px_#3b82f6]",
                        )}
                      >
                        <BookmarkFavicon node={node} />
                        <span className="truncate">{node.title}</span>
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="min-w-44 max-w-72">
                      {(node.children ?? []).length > 0 ? (
                        <BookmarkFolderChildren
                          nodes={node.children ?? []}
                          onNavigate={navigateBookmark}
                        />
                      ) : (
                        <div className="px-2 py-1.5 text-ui-caption text-foreground-subtle">
                          {intl.formatMessage({ id: "browser.bookmarkFolderEmpty" })}
                        </div>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() =>
                          setBookmarkFolderDialog({ mode: "rename", nodeId: node.id, value: node.title })
                        }
                      >
                        {intl.formatMessage({ id: "browser.bookmarkRenameFolder" })}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => void handleRemoveBookmarkFolder(node)}
                        className="text-destructive data-[highlighted]:text-destructive"
                      >
                        {intl.formatMessage({ id: "browser.bookmarksDelete" })}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ),
              )}
          {!bookmarkOverflow.measuring && bookmarkOverflow.start < bookmarkNodes.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={intl.formatMessage({ id: "browser.bookmarkOverflow" })}
                  data-testid="extension-browser-bookmark-overflow"
                  className="flex w-7 shrink-0 items-center justify-center text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
                >
                  <MoreHorizontalIcon className="size-4" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-72 w-56 overflow-y-auto">
                <BookmarkFolderChildren
                  nodes={bookmarkNodes.slice(bookmarkOverflow.start)}
                  onNavigate={navigateBookmark}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {!bookmarkOverflow.measuring && bookmarkNodes.length === 0 ? (
            <span className="flex items-center px-2.5 text-ui-caption text-foreground-subtle">
              {intl.formatMessage({ id: "browser.bookmarksBarEmpty" })}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {tabs.map((tab) => (
          <BrowserSurfaceViewport
            key={`${mountedPanel.key}::${tab.id}`}
            panelKey={`${mountedPanel.pluginId}::${mountedPanel.panelId}`}
            tabId={tab.id}
            lastUrl={tab.lastUrl}
            isVisible={tab.id === activeTabId}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            remoteSessionId={remoteSessionId}
            commandRequest={tab.id === activeTabId ? commandRequest : null}
            onChromeStateChange={(state) => handleChromeStateChange(tab.id, state)}
            onPageMetadataChange={(metadata) => handlePageMetadataChange(tab.id, metadata)}
            browserContextMenu={browserContextMenu}
            onRequestNewTab={handleBrowserOpenInNewTab}
            onBookmarkCurrentPage={handleBookmarkToggle}
            devtoolsSuppressed={browserDrawer !== null}
          />
        ))}
        {/* 浏览历史抽屉：从右侧滑出（translate 过渡）；打开期间停靠 DevTools 让位。 */}
        <div
          className={cn(
            "absolute inset-y-0 right-0 z-20 flex w-80 flex-col border-l border-border bg-background shadow-xl outline-none transition-transform duration-200 ease-out",
            browserDrawer === "history" ? "translate-x-0" : "translate-x-full",
          )}
          data-testid="extension-browser-history-drawer"
          tabIndex={-1}
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
            <span className="text-ui-base font-medium">
              {intl.formatMessage({ id: "browser.history" })}
            </span>
            <div className="flex items-center gap-1">
              {navHistoryEntries.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => clearNavHistory()}
                >
                  {intl.formatMessage({ id: "browser.historyClear" })}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={intl.formatMessage({ id: "browser.historyClose" })}
                onClick={() => setBrowserDrawer(null)}
              >
                <XIcon className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {navHistoryEntries.length === 0 ? (
              <div className="p-4 text-ui-base text-foreground-subtle">
                {intl.formatMessage({ id: "browser.historyEmpty" })}
              </div>
            ) : (
              navHistoryEntries.map((entry) => (
                <div
                  key={`${entry.ts}-${entry.url}`}
                  className="group flex items-start gap-2 border-b border-border/50 px-3 py-2"
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => {
                      handleBrowserCommand({ kind: "navigate", url: entry.url });
                      setBrowserDrawer(null);
                    }}
                  >
                    <div className="truncate text-ui-base">
                      {entry.title || entry.url}
                    </div>
                    <div className="truncate text-ui-caption text-foreground-subtle">
                      {entry.url}
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1 pt-0.5">
                    <span className="text-ui-caption text-foreground-subtle">
                      {formatHistoryTime(entry.ts)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={intl.formatMessage({ id: "browser.historyDelete" })}
                      onClick={() => removeNavHistoryEntry(entry.url, entry.ts)}
                    >
                      <XIcon className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
        {/* 用户脚本抽屉（U3-19 一期）：列表/开关/删除 + 简版代码编辑器；数据宿主持有。 */}
        <div
          className={cn(
            "absolute inset-y-0 right-0 z-20 flex w-80 flex-col border-l border-border bg-background shadow-xl outline-none transition-transform duration-200 ease-out",
            browserDrawer === "scripts" ? "translate-x-0" : "translate-x-full",
          )}
          data-testid="extension-browser-scripts-drawer"
          tabIndex={-1}
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
            <span className="text-ui-base font-medium">
              {intl.formatMessage({ id: "browser.userscripts" })}
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={intl.formatMessage({ id: "browser.userscriptImport" })}
                data-testid="extension-browser-userscript-import"
                className={
                  userscriptImportRowOpen ? "bg-surface-hover" : undefined
                }
                onClick={() => setUserscriptImportRowOpen((open) => !open)}
              >
                <DownloadIcon className="size-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setEditingScript({ id: null, code: USERSCRIPT_TEMPLATE })}
              >
                {intl.formatMessage({ id: "browser.userscriptsAdd" })}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={intl.formatMessage({ id: "browser.historyClose" })}
                onClick={() => setBrowserDrawer(null)}
              >
                <XIcon className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
          {userscriptImportRowOpen && editingScript === null ? (
            <div className="shrink-0 border-b border-border px-3 py-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={userscriptImportUrl}
                  onChange={(event) => setUserscriptImportUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !userscriptImportLoading) {
                      void handleUserscriptImport();
                    }
                  }}
                  placeholder={intl.formatMessage({ id: "browser.userscriptImportUrlPlaceholder" })}
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 py-1.5 text-ui-caption outline-none focus:border-primary"
                />
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={userscriptImportLoading || !userscriptImportUrl.trim()}
                  onClick={() => void handleUserscriptImport()}
                >
                  {intl.formatMessage({ id: "browser.userscriptImportConfirm" })}
                </Button>
              </div>
              {userscriptImportError ? (
                <div className="pt-1 text-ui-caption text-warning">{userscriptImportError}</div>
              ) : null}
            </div>
          ) : null}
          {editingScript !== null ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <textarea
                value={editingScript.code}
                onChange={(event) =>
                  setEditingScript({ id: editingScript.id, code: event.target.value })
                }
                spellCheck={false}
                data-testid="extension-browser-userscript-editor"
                className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-ui-caption leading-relaxed outline-none"
              />
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border p-2">
                <span className="text-ui-caption text-foreground-subtle">
                  {editingScript.id === null
                    ? intl.formatMessage({ id: "browser.userscriptDraftHint" })
                    : null}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditingScript(null)}
                  >
                    {intl.formatMessage({ id: "browser.userscriptCancel" })}
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => void handleUserscriptSave()}
                  >
                    {intl.formatMessage({ id: "browser.userscriptSave" })}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              {userscriptEntries.length === 0 ? (
                <div className="p-4 text-ui-base text-foreground-subtle">
                  {intl.formatMessage({ id: "browser.userscriptsEmpty" })}
                </div>
              ) : (
                userscriptEntries.map((entry) => {
                  const header = parseUserscriptHeader(entry.code);
                  return (
                    <div
                      key={entry.id}
                      className="flex items-center gap-2 border-b border-border/50 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            "truncate text-ui-base",
                            !entry.enabled && "text-foreground-subtle",
                          )}
                        >
                          {header.name}
                        </div>
                        <div className="truncate text-ui-caption text-foreground-subtle">
                          {header.matches.join("  ") || "—"}
                        </div>
                      </div>
                      <Switch
                        checked={entry.enabled}
                        onCheckedChange={(checked) => updateUserscript(entry.id, { enabled: checked })}
                        aria-label={intl.formatMessage({ id: "browser.userscriptToggle" })}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={intl.formatMessage({ id: "browser.userscriptEdit" })}
                        onClick={() => setEditingScript({ id: entry.id, code: entry.code })}
                      >
                        <PenLineIcon className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={intl.formatMessage({ id: "browser.userscriptDelete" })}
                        onClick={() => void handleUserscriptDelete(entry)}
                      >
                        <TrashIcon className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
      {/* 书签文件夹命名（新建 / 重命名共用一个轻量对话框）；hidden file input 承载导入。 */}
      <Dialog
        open={bookmarkFolderDialog !== null}
        onOpenChange={(open) => {
          if (!open) setBookmarkFolderDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-80">
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage({
                id:
                  bookmarkFolderDialog?.mode === "rename"
                    ? "browser.bookmarkRenameFolder"
                    : "browser.bookmarkNewFolder",
              })}
            </DialogTitle>
          </DialogHeader>
          <Input
            value={bookmarkFolderDialog?.value ?? ""}
            placeholder={intl.formatMessage({ id: "browser.bookmarkFolderPlaceholder" })}
            autoFocus
            onChange={(event) =>
              setBookmarkFolderDialog((current) =>
                current ? { ...current, value: event.target.value } : current,
              )
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") handleBookmarkFolderDialogSubmit();
            }}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setBookmarkFolderDialog(null)}
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button type="button" onClick={handleBookmarkFolderDialogSubmit}>
              {intl.formatMessage({ id: "common.confirm" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <input
        ref={bookmarkFileInputRef}
        type="file"
        accept=".html,.htm"
        className="hidden"
        onChange={(event) => void handleBookmarkFilePicked(event)}
      />
    </div>
  );
}
