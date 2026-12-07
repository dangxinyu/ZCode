import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RotateCw, ShieldAlert } from "lucide-react";
import type { IPluginManagementService } from "@zcode/services";
import {
  type ExtensionUiPermission,
  type IPlatformService,
  type PluginPanelThemeSnapshot,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { resolveTheme, useTheme } from "@/useTheme.js";
import { ExtensionPanelBridge, buildDesktopPanelSrc } from "./extensionPanelBridge.js";
import {
  closePluginFloatingInstance,
  extensionFloatingOwnerKey,
  extensionFloatingScopeKey,
  movePluginFloatingInstance,
  focusPluginFloatingInstance,
  openPluginFloatingInstance,
  resizePluginFloatingInstance,
} from "./extensionFloatingInstanceStore.js";

// ============================================================
// 扩展插件 · 区块 3：沙箱面板容器（spec U3-1 ~ U3-3 / U3-9 / U3-16）。
// 桌面：授权协议 zcode-ext-panel:// 加载（站点隔离，独立 renderer 进程）；
// Web / 手机 Web：plugins/panelAsset/get 取资产装 Blob URL（属性级 sandbox）。
// 加载超时 / 失败只影响本容器占位，绝不阻塞宿主任何路径（区块 2 教训对冲）。
// ============================================================

const log = logger;

function collectThemeSnapshot(): PluginPanelThemeSnapshot {
  const computed = getComputedStyle(document.documentElement);
  const snapshot: PluginPanelThemeSnapshot = {};
  for (let index = 0; index < computed.length; index += 1) {
    const property = computed.item(index);
    if (property.startsWith("--")) {
      snapshot[property] = computed.getPropertyValue(property).trim();
    }
  }
  return snapshot;
}

interface ExtensionPanelContainerProps {
  pluginId: string;
  pluginName: string;
  panelId: string;
  title: string;
  /** 插件根内相对路径（清单 entry）。 */
  entry: string;
  permissions: readonly ExtensionUiPermission[];
  rootPath: string;
  workspacePath: string;
  workspaceIdentity?: string;
  pluginService: IPluginManagementService;
  sessionId?: string;
  /** side-pane 等槽位的关闭回调；提供时才下发 panel-control 能力的 close。 */
  onClose?: () => void;
  onResize?: (width: number) => void;
  /** 无边框悬浮实例文档：本实例 id，随 host-info 下发（spec 第 21 条）。 */
  instanceId?: string;
  /**
   * 悬浮实例的归属：传入会话 id = 会话级（会话内的入口必须传），不传 = 全局（新建任务页）。
   * 只影响 host/floating-* 四个方法落到哪一份实例列表。
   */
  floatingSessionId?: string | null;
  /**
   * 调用来源上下文（会话右键菜单等入口）：原样并入 host-info 的 context
   * （source / taskId / taskTitle），面板据此定位自己被哪个会话唤起。
   */
  invocationContext?: Record<string, string>;
  className?: string;
}

type PanelFailure = "timeout" | "source" | "asset";

export function ExtensionPanelContainer(props: ExtensionPanelContainerProps) {
  const { intl, locale } = useZCodeIntl();
  const platform: IPlatformService = usePlatform();
  const { theme } = useTheme();
  const resolvedTheme = resolveTheme(theme);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeRef = useRef<ExtensionPanelBridge | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [failure, setFailure] = useState<PanelFailure | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const {
    pluginId,
    pluginName,
    panelId,
    title,
    entry,
    permissions,
    rootPath,
    workspacePath,
    workspaceIdentity,
    pluginService,
    sessionId,
    invocationContext,
    onClose,
    onResize,
    instanceId,
    floatingSessionId,
  } = props;

  // 内容源解析：桌面走授权协议；无该能力的端（Web）走 panelAsset RPC + Blob。
  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    setFailure(null);
    setSrc(null);
    void (async () => {
      try {
        if (platform.authorizeExtensionPanelSource) {
          const authorized = await platform.authorizeExtensionPanelSource(pluginName, rootPath);
          if (cancelled) return;
          if (!authorized) {
            setFailure("source");
            setStatus("failed");
            return;
          }
          setSrc(buildDesktopPanelSrc(pluginName, entry));
          return;
        }
        const asset = await pluginService.getPluginPanelAsset({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          pluginId,
          path: entry,
        });
        if (cancelled) return;
        const bytes = Uint8Array.from(atob(asset.contentBase64), (character) =>
          character.charCodeAt(0),
        );
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: asset.mime }));
        blobUrlRef.current = blobUrl;
        setSrc(blobUrl);
      } catch (error) {
        if (cancelled) return;
        log.warn("[extension-panel] failed to resolve panel source", {
          pluginId,
          panelId,
          message: error instanceof Error ? error.message : String(error),
        });
        setFailure("asset");
        setStatus("failed");
      }
    })();
    return () => {
      cancelled = true;
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [entry, pluginId, pluginName, pluginService, rootPath, workspaceIdentity, workspacePath]);

  // 能力面 = 声明权限 ∩ 运行时可用（U3-13）。v1 tool/invoke 的会话链路未接入，
  // 不在 capabilities 下发；面板按 host-info 自适应隐藏入口。
  const capabilities = useMemo<ExtensionUiPermission[]>(() => {
    const runtimeAvailable = new Set<ExtensionUiPermission>([
      "plugin-data",
      "open-external",
      "workspace-context",
    ]);
    // 无边框悬浮实例的三个方法始终在运行时可用（裁决在实例仓库：只能作用于本插件已挂载的 bare 部件）。
    runtimeAvailable.add("panel-control");
    return permissions.filter((permission) => runtimeAvailable.has(permission));
  }, [onClose, onResize, permissions]);

  const destroyBridge = useCallback(() => {
    bridgeRef.current?.close();
    bridgeRef.current = null;
  }, []);

  const handleIframeLoad = useCallback(() => {
    const frame = frameRef.current;
    if (!frame?.contentWindow || !src) return;
    destroyBridge();
    const channel = new MessageChannel();
    // 结构性防伪（U3-9）：port 只发给宿主自己创建的、src 为该面板 URL 的 iframe。
    // 修复依据：沙箱 iframe 未授予 allow-same-origin，桌面（zcode-ext-panel://）与 Web（Blob URL）
    // 两条路径加载后的文档 origin 都是 opaque，按 URL origin 定向（如 "zcode-ext-panel://panel"）
    // 的 postMessage 会被 Chromium 静默丢弃，面板因此永远收不到 port、10s 超时。
    // 目标窗口已由 contentWindow 精确限定，targetOrigin 只能也只需 '*'。
    frame.contentWindow.postMessage({ source: "zcode-host", kind: "panel-port" }, "*", [
      channel.port1,
    ]);
    bridgeRef.current = new ExtensionPanelBridge(channel.port2, {
      pluginId,
      panelId,
      capabilities,
      ...(instanceId !== undefined ? { instanceId } : {}),
      context: {
        workspaceRoot: workspacePath,
        sessionId,
        ...invocationContext,
      },
      theme: resolvedTheme,
      themeSnapshot: collectThemeSnapshot(),
      locale,
      handlers: {
        // v1 会话运行时链路未接入：扩展工具的逐调用权限确认走 interaction broker，
        // 面板侧路由归入下一批（spec U3-11 表格 tool/invoke 行）。能力面已排除 tools。
        invokeTool: async () => {
          throw new Error("tool/invoke requires the session runtime route (not wired in v1)");
        },
        getPluginData: async (key) =>
          await pluginService.getPluginPanelData({
            workspacePath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            pluginId,
            key,
          }),
        setPluginData: async (key, value) => {
          await pluginService.setPluginPanelData({
            workspacePath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            pluginId,
            key,
            value,
          });
        },
        openExternal: (url) => platform.openExternal(url),
        closePanel: () => onClose?.(),
        resizePanel: (width) => onResize?.(width),
        floatingOpen: async (params) =>
          openPluginFloatingInstance(
            extensionFloatingOwnerKey(
              extensionFloatingScopeKey(workspacePath, workspaceIdentity),
              floatingSessionId,
            ),
            pluginId,
            params,
          ),
        floatingClose: async (id) =>
          closePluginFloatingInstance(
            extensionFloatingOwnerKey(
              extensionFloatingScopeKey(workspacePath, workspaceIdentity),
              floatingSessionId,
            ),
            pluginId,
            id,
          ),
        floatingResize: async (id, deltaWidth, deltaHeight, anchor) =>
          resizePluginFloatingInstance(
            extensionFloatingOwnerKey(
              extensionFloatingScopeKey(workspacePath, workspaceIdentity),
              floatingSessionId,
            ),
            pluginId,
            id,
            deltaWidth,
            deltaHeight,
            anchor,
          ),
        floatingFocus: async (id) =>
          focusPluginFloatingInstance(
            extensionFloatingOwnerKey(
              extensionFloatingScopeKey(workspacePath, workspaceIdentity),
              floatingSessionId,
            ),
            pluginId,
            id,
          ),
        floatingMove: async (id, deltaX, deltaY) =>
          movePluginFloatingInstance(
            extensionFloatingOwnerKey(
              extensionFloatingScopeKey(workspacePath, workspaceIdentity),
              floatingSessionId,
            ),
            pluginId,
            id,
            deltaX,
            deltaY,
          ),
      },
      onReady: () => setStatus("ready"),
      onLoadTimeout: () => {
        setFailure("timeout");
        setStatus("failed");
      },
    });
  }, [
    capabilities,
    destroyBridge,
    entry,
    floatingSessionId,
    instanceId,
    invocationContext,
    locale,
    onClose,
    onResize,
    panelId,
    pluginId,
    pluginService,
    resolvedTheme,
    sessionId,
    src,
    workspaceIdentity,
    workspacePath,
  ]);

  // iframe 卸载 / src 变化：关闭桥，在途请求全部 reject、残留消息丢弃（U3-12）。
  useEffect(() => destroyBridge, [destroyBridge]);

  // 主题 / 语言变化推送（U3-16）。快照随事件整体重发，面板侧整帧替换变量。
  useEffect(() => {
    bridgeRef.current?.pushEvent("theme-changed", {
      theme: resolvedTheme,
      snapshot: collectThemeSnapshot(),
    });
  }, [resolvedTheme]);
  useEffect(() => {
    bridgeRef.current?.pushEvent("locale-changed", { locale });
  }, [locale]);

  const handleRetry = useCallback(() => {
    setReloadNonce((nonce) => nonce + 1);
  }, []);

  return (
    <div
      className={`relative flex h-full min-h-0 w-full flex-col overflow-hidden ${props.className ?? ""}`}
      data-testid={`extension-panel-${pluginName}-${panelId}`}
    >
      {src !== null ? (
        <iframe
          key={reloadNonce}
          ref={frameRef}
          src={src}
          title={title}
          // U3-1：不给 allow-same-origin / allow-top-navigation / allow-popups——
          // 面板是 opaque origin，读不到宿主 DOM / 存储；外链必须走 open-external 能力。
          sandbox="allow-scripts allow-forms"
          className="min-h-0 w-full flex-1 border-0 bg-transparent"
          onLoad={handleIframeLoad}
        />
      ) : null}
      {status === "loading" ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-foreground-subtle">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span className="text-ui-caption">
            {intl.formatMessage({ id: "extensionPanels.loading" })}
          </span>
        </div>
      ) : null}
      {status === "failed" ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
          <ShieldAlert className="size-4 text-foreground-subtle" aria-hidden="true" />
          <p className="text-ui-caption text-foreground-subtle">
            {failure === "timeout"
              ? intl.formatMessage({ id: "extensionPanels.loadTimeout" }, { plugin: pluginName })
              : intl.formatMessage({ id: "extensionPanels.loadFailed" }, { plugin: pluginName })}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={handleRetry}>
            <RotateCw className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "extensionPanels.retry" })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
