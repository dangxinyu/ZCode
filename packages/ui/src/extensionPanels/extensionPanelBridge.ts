import { logger } from "@/logger.js";
import {
  PLUGIN_PANEL_LOAD_TIMEOUT_MS,
  PLUGIN_PANEL_MAX_INFLIGHT_REQUESTS,
  PLUGIN_PANEL_METHOD_PERMISSIONS,
  PLUGIN_PANEL_METHODS,
  PLUGIN_PANEL_PROTOCOL_VERSION,
  PLUGIN_PANEL_REQUEST_TIMEOUT_MS,
  pluginPanelPluginDataGetParamsSchema,
  pluginPanelPluginDataSetParamsSchema,
  pluginPanelOpenExternalParamsSchema,
  pluginPanelReadyFrameSchema,
  pluginPanelRequestFrameSchema,
  pluginPanelResizePanelParamsSchema,
  pluginPanelToolInvokeParamsSchema,
  type ExtensionUiPermission,
  type PluginPanelErrorCode,
  type PluginPanelRequestFrame,
  type PluginPanelThemeSnapshot,
} from "@zcode/shared";

// ============================================================
// 扩展插件 · 区块 3：面板消息桥宿主侧（spec U3-9 ~ U3-15）。
//
// 通道 = 定向 MessagePort：宿主在挂载时刻把 port1 转交给目标 iframe，port2 留在本侧。
// 身份绑定发放时刻（按 pluginId/panelId 注册），消息体自报身份一律不信任——
// 伪造者拿不到端口，就没有通道（sandbox iframe 的 event.origin 是 "null"，源
// 白名单在沙箱形态下不可靠，见 spec U3-9）。
// ============================================================

const log = logger;

interface ExtensionPanelBridgeRequestHandlers {
  /** tool/invoke（需 tools 权限）。v1 会话链路接入前宿主回 not-available（见容器注释）。 */
  invokeTool(params: { toolName: string; input?: unknown }): Promise<unknown>;
  getPluginData(key: string): Promise<{ found: boolean; value?: unknown }>;
  setPluginData(key: string, value: unknown): Promise<void>;
  openExternal(url: string): void;
  closePanel(): void;
  resizePanel?(width: number): void;
}

interface ExtensionPanelBridgeOptions {
  pluginId: string;
  panelId: string;
  capabilities: readonly ExtensionUiPermission[];
  /** workspace-context 权限授予时才携带路径字段（U3-11）。 */
  context: {
    workspaceRoot?: string;
    workingDirectory?: string;
    sessionId?: string;
  };
  theme: "light" | "dark";
  themeSnapshot: PluginPanelThemeSnapshot;
  locale: string;
  handlers: ExtensionPanelBridgeRequestHandlers;
  onReady?: () => void;
  onLoadTimeout?: () => void;
  /** 加载计时起点由容器控制：容器在 iframe 挂载后调用 startLoadTimeout()。 */
}

export class ExtensionPanelBridge {
  private readonly options: ExtensionPanelBridgeOptions;
  private readonly port: MessagePort;
  private inflightFromPanel = 0;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private ready = false;

  constructor(port: MessagePort, options: ExtensionPanelBridgeOptions) {
    this.options = options;
    this.port = port;
    this.port.onmessage = (event: MessageEvent) => this.handleFrame(event.data);
    this.port.start();
    this.startLoadTimeout();
  }

  /** 容器在 iframe 完成挂载后调用；`ready` 未按时到达即失败（U3-2，不阻塞宿主）。 */
  startLoadTimeout(): void {
    if (this.loadTimer !== null || this.ready) return;
    this.loadTimer = setTimeout(() => {
      if (this.closed || this.ready) return;
      log.warn("[extension-panel] panel load timed out", {
        pluginId: this.options.pluginId,
        panelId: this.options.panelId,
      });
      this.options.onLoadTimeout?.();
      this.close();
    }, PLUGIN_PANEL_LOAD_TIMEOUT_MS);
  }

  private handleFrame(raw: unknown): void {
    if (this.closed) return;
    if (!this.ready) {
      const readyFrame = pluginPanelReadyFrameSchema.safeParse(raw);
      if (!readyFrame.success) {
        // ready 之前只接受握手帧；其余丢弃（无会话上下文，无法路由）。
        return;
      }
      if (readyFrame.data.protocolVersion !== PLUGIN_PANEL_PROTOCOL_VERSION) {
        this.send({
          kind: "response",
          id: "handshake",
          ok: false,
          error: {
            code: "version-mismatch",
            message: `Panel protocol ${readyFrame.data.protocolVersion} != host ${PLUGIN_PANEL_PROTOCOL_VERSION}`,
          },
        });
        this.close();
        return;
      }
      this.ready = true;
      if (this.loadTimer !== null) {
        clearTimeout(this.loadTimer);
        this.loadTimer = null;
      }
      this.sendHostInfo();
      this.options.onReady?.();
      return;
    }
    const frame = pluginPanelRequestFrameSchema.safeParse(raw);
    if (!frame.success) {
      // 非法 schema 消息：拒绝 + 日志（U3-12），不中断桥。
      log.warn("[extension-panel] dropped malformed panel frame", {
        pluginId: this.options.pluginId,
      });
      return;
    }
    void this.handleRequest(frame.data);
  }

  private async handleRequest(frame: PluginPanelRequestFrame): Promise<void> {
    const respondError = (code: PluginPanelErrorCode, message: string) => {
      this.send({
        kind: "response",
        id: frame.id,
        ok: false,
        error: { code, message },
      });
    };
    if (this.inflightFromPanel >= PLUGIN_PANEL_MAX_INFLIGHT_REQUESTS) {
      respondError("timeout", "too many in-flight panel requests");
      return;
    }
    const requiredPermission =
      PLUGIN_PANEL_METHOD_PERMISSIONS[frame.method as keyof typeof PLUGIN_PANEL_METHOD_PERMISSIONS];
    if (!requiredPermission || !this.options.capabilities.includes(requiredPermission)) {
      // 越权：拒绝 + 日志，不卸载面板（U3-15，可推翻决策 7）。
      log.warn("[extension-panel] capability denied", {
        pluginId: this.options.pluginId,
        method: frame.method,
      });
      respondError("capability-denied", `method requires permission: ${String(frame.method)}`);
      return;
    }
    // 修复依据：此前这里的 60s 定时器永不触发（finally 必 clearTimeout），卡死的 handler 会永久
    // 占用并发名额。改为真实生效的竞速超时：到点回 timeout 并释放名额；迟到的结果丢弃。
    this.inflightFromPanel += 1;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(
        () => reject(new Error("panel request timed out")),
        PLUGIN_PANEL_REQUEST_TIMEOUT_MS,
      );
    });
    try {
      const result = await Promise.race([this.dispatch(frame), timeout]);
      this.send({ kind: "response", id: frame.id, ok: true, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      respondError(message === "panel request timed out" ? "timeout" : "internal", message);
    } finally {
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      this.inflightFromPanel -= 1;
    }
  }

  private async dispatch(frame: PluginPanelRequestFrame): Promise<unknown> {
    const handlers = this.options.handlers;
    switch (frame.method) {
      case PLUGIN_PANEL_METHODS.toolInvoke: {
        const params = pluginPanelToolInvokeParamsSchema.parse(frame.params);
        return await handlers.invokeTool(params);
      }
      case PLUGIN_PANEL_METHODS.pluginDataGet: {
        const params = pluginPanelPluginDataGetParamsSchema.parse(frame.params);
        return await handlers.getPluginData(params.key);
      }
      case PLUGIN_PANEL_METHODS.pluginDataSet: {
        const params = pluginPanelPluginDataSetParamsSchema.parse(frame.params);
        await handlers.setPluginData(params.key, params.value);
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.hostContext: {
        return {
          ...this.options.context,
          locale: this.options.locale,
          theme: this.options.theme,
          capabilities: [...this.options.capabilities],
        };
      }
      case PLUGIN_PANEL_METHODS.closePanel: {
        handlers.closePanel();
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.resizePanel: {
        const params = pluginPanelResizePanelParamsSchema.parse(frame.params);
        handlers.resizePanel?.(params.width);
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.openExternal: {
        const params = pluginPanelOpenExternalParamsSchema.parse(frame.params);
        // 仅 http/https：file:/javascript: 等一律拒绝（U3-11）。
        const parsedUrl = new URL(params.url);
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          throw new Error(`open-external protocol not allowed: ${parsedUrl.protocol}`);
        }
        handlers.openExternal(params.url);
        return { ok: true };
      }
      default:
        throw new Error(`unknown panel method: ${frame.method}`);
    }
  }

  private sendHostInfo(): void {
    this.send({
      kind: "host-info",
      protocolVersion: PLUGIN_PANEL_PROTOCOL_VERSION,
      capabilities: [...this.options.capabilities],
      theme: this.options.theme,
      locale: this.options.locale,
      context: this.options.capabilities.includes("workspace-context")
        ? Object.fromEntries(
            Object.entries(this.options.context).filter(([, value]) => value !== undefined),
          )
        : undefined,
    });
  }

  private send(frame: Record<string, unknown>): void {
    if (this.closed) return;
    this.port.postMessage(frame);
  }

  /** 主题 / 语言 / 能力变化推送（U3-11 / U3-16）。 */
  pushEvent(
    event: "theme-changed" | "locale-changed" | "capabilities-changed",
    payload: unknown,
  ): void {
    if (!this.ready || this.closed) return;
    this.send({ kind: "event", event, payload });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.loadTimer !== null) {
      clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
    try {
      this.port.close();
    } catch {
      // port 可能已随 iframe 销毁；静默即可。
    }
  }
}

/** 组装面板 HTML 文档加载源（容器专用）：桌面授权协议 / Web Blob。 */
export function buildDesktopPanelSrc(pluginName: string, entry: string): string {
  const encodedSegments = entry
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment));
  return `zcode-ext-panel://panel/${encodeURIComponent(pluginName)}/${encodedSegments.join("/")}`;
}
