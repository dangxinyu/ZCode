import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DownloadIcon,
  FileCodeIcon,
  HistoryIcon,
  PenLineIcon,
  PlusIcon,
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
  browserContextMenu,
  onRequestNewTab,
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
      browserContextMenu={browserContextMenu}
      onRequestNewTab={onRequestNewTab}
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
            browserContextMenu={browserContextMenu}
            onRequestNewTab={handleBrowserOpenInNewTab}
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
    </div>
  );
}
