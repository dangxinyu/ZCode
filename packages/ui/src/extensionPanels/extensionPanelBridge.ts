import { logger } from "@/logger.js";
import { ExtensionFloatingUnmountedError } from "@/extensionPanels/extensionFloatingInstanceStore.js";
import {
  PLUGIN_PANEL_LOAD_TIMEOUT_MS,
  PLUGIN_PANEL_MAX_INFLIGHT_REQUESTS,
  PLUGIN_PANEL_METHOD_PERMISSIONS,
  PLUGIN_PANEL_METHODS,
  PLUGIN_PANEL_PROTOCOL_VERSION,
  PLUGIN_PANEL_REQUEST_TIMEOUT_MS,
  pluginPanelBrowserNavigateParamsSchema,
  pluginPanelBrowserMenuRegisterParamsSchema,
  pluginPanelPluginDataGetParamsSchema,
  pluginPanelPluginDataSetParamsSchema,
  pluginPanelFloatingCloseParamsSchema,
  pluginPanelFloatingMoveParamsSchema,
  pluginPanelFloatingFocusParamsSchema,
  pluginPanelFloatingOpenParamsSchema,
  pluginPanelFloatingResizeParamsSchema,
  pluginPanelOpenExternalParamsSchema,
  pluginPanelReadyFrameSchema,
  pluginPanelRequestFrameSchema,
  pluginPanelResizePanelParamsSchema,
  pluginPanelToolInvokeParamsSchema,
  type ExtensionUiPermission,
  type PluginPanelBridgeEvent,
  type PluginPanelBrowserMenuItem,
  type PluginPanelErrorCode,
  type PluginPanelFloatingOpenParams,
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
  /** 无边框悬浮实例（spec 第 21 条）：只能作用于本插件已挂载的 bare 悬浮部件。 */
  floatingOpen?(params: PluginPanelFloatingOpenParams): Promise<{ id: string }>;
  floatingClose?(id: string): Promise<void>;
  floatingMove?(id: string, deltaX: number, deltaY: number): Promise<void>;
  floatingResize?(
    id: string,
    deltaWidth: number,
    deltaHeight: number,
    anchor: "se" | "sw" | "ne" | "nw",
  ): Promise<void>;
  /** 置顶：把实例移到同部件堆叠的最上层（面板内的事件传不到宿主文档，只能走桥）。 */
  floatingFocus?(id: string): Promise<void>;
  /**
   * 浏览器面板（kind:"browser"，U3-19）的网页承载区指令：宿主复合浮层传入，
   * 把指令转交给承载区的 webview。未传入时（普通面板容器）方法按 not available 拒绝。
   */
  browserNavigate?(url: string): void;
  browserBack?(): void;
  browserForward?(): void;
  browserReload?(): void;
  browserStop?(): void;
  /**
   * 承载区右键菜单扩展点（U3-19）：面板整体替换式注册自定义菜单项；未传入时方法拒绝。
   * 用户点击已注册项后宿主经 browser-menu-action 事件回传 item id。
   */
  browserMenuRegister?(items: PluginPanelBrowserMenuItem[]): void;
}

interface ExtensionPanelBridgeOptions {
  pluginId: string;
  panelId: string;
  capabilities: readonly ExtensionUiPermission[];
  /** workspace-context 权限授予时才携带路径字段（U3-11）；调用来源附加键（taskId 等）同规则。 */
  context: {
    workspaceRoot?: string;
    workingDirectory?: string;
    sessionId?: string;
    [key: string]: string | undefined;
  };
  /** 无边框悬浮实例文档专有：随 host-info 下发，面板据此区分自己这个实例。 */
  instanceId?: string;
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
      respondError(
        message === "panel request timed out"
          ? "timeout"
          : error instanceof ExtensionPanelBridgeError
            ? error.code
            : "internal",
        message,
      );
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
      case PLUGIN_PANEL_METHODS.floatingOpen: {
        const params = pluginPanelFloatingOpenParamsSchema.parse(frame.params);
        if (!handlers.floatingOpen) throw new Error("floating instances not available");
        try {
          return await handlers.floatingOpen(params);
        } catch (error) {
          // 目标部件没挂载是可预期的用户态情况（开关关着），回专门错误码让面板给出明确提示。
          if (error instanceof ExtensionFloatingUnmountedError) {
            throw new ExtensionPanelBridgeError(
              "not-mounted",
              "floating panel is switched off or not available on the current view",
            );
          }
          throw error;
        }
      }
      case PLUGIN_PANEL_METHODS.floatingClose: {
        const params = pluginPanelFloatingCloseParamsSchema.parse(frame.params);
        if (!handlers.floatingClose) throw new Error("floating instances not available");
        await handlers.floatingClose(params.id);
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.floatingMove: {
        const params = pluginPanelFloatingMoveParamsSchema.parse(frame.params);
        if (!handlers.floatingMove) throw new Error("floating instances not available");
        await handlers.floatingMove(params.id, params.dx, params.dy);
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.floatingResize: {
        const params = pluginPanelFloatingResizeParamsSchema.parse(frame.params);
        if (!handlers.floatingResize) throw new Error("floating instances not available");
        await handlers.floatingResize(params.id, params.dw, params.dh, params.anchor ?? "se");
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.floatingFocus: {
        const params = pluginPanelFloatingFocusParamsSchema.parse(frame.params);
        if (!handlers.floatingFocus) throw new Error("floating instances not available");
        await handlers.floatingFocus(params.id);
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
      case PLUGIN_PANEL_METHODS.browserNavigate: {
        const params = pluginPanelBrowserNavigateParamsSchema.parse(frame.params);
        if (!handlers.browserNavigate) throw new Error("browser surface not available");
        // 仅 http/https：与 open-external 同界，file:/javascript: 等一律拒绝（U3-19）。
        const parsedUrl = new URL(params.url);
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          throw new ExtensionPanelBridgeError(
            "bad-request",
            `browser-navigate protocol not allowed: ${parsedUrl.protocol}`,
          );
        }
        handlers.browserNavigate(params.url);
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.browserBack: {
        if (!handlers.browserBack) throw new Error("browser surface not available");
        handlers.browserBack();
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.browserForward: {
        if (!handlers.browserForward) throw new Error("browser surface not available");
        handlers.browserForward();
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.browserReload: {
        if (!handlers.browserReload) throw new Error("browser surface not available");
        handlers.browserReload();
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.browserStop: {
        if (!handlers.browserStop) throw new Error("browser surface not available");
        handlers.browserStop();
        return { ok: true };
      }
      case PLUGIN_PANEL_METHODS.browserMenuRegister: {
        const params = pluginPanelBrowserMenuRegisterParamsSchema.parse(frame.params);
        if (!handlers.browserMenuRegister) throw new Error("browser surface not available");
        handlers.browserMenuRegister(params.items);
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
      ...(this.options.instanceId !== undefined ? { instanceId: this.options.instanceId } : {}),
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

  /** 主题 / 语言 / 能力 / 浏览器状态推送（U3-11 / U3-16 / U3-19）。 */
  pushEvent(event: PluginPanelBridgeEvent, payload: unknown): void {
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

/** 宿主侧主动给出的带错误码的失败（区别于笼统的 internal）。 */
export class ExtensionPanelBridgeError extends Error {
  constructor(
    public readonly code: PluginPanelErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ExtensionPanelBridgeError";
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
