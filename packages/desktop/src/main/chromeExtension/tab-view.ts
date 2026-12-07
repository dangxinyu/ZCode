// ChromeExtensionTabView —— ControlledView 的「真 Chrome tab」实现。
// webContents 门面：executeJavaScript → Runtime.evaluate(returnByValue+awaitPromise+userGesture)；
// cdp 门面：send → 桥 debugger.send。页面语义执行器（browserCommandExecutor）只认 ControlledView，
// 因此它对背后是 Electron webview 还是真实 Chrome 完全无感。
// 事件消费：Page.loadEventFired（导航等待）/ Page.frameNavigated（URL 缓存）/
// Page.javascriptDialogOpening|Closed（JS 弹窗状态）；只认主 frame（sessionId 缺省）。

import type { ControlledView } from "../browserView/browserCommandTypes.js";
import {
  CHROME_EXTENSION_REQUEST_TIMEOUT_MS,
  type ChromeExtensionBridgeErrorCode,
  ChromeExtensionRequestError,
} from "./protocol.js";
import type { ChromeExtensionConnection } from "./connection.js";

interface BrowserDialogInfo {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultPrompt?: string;
}

interface NavigationWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

export interface ChromeExtensionTabViewOptions {
  resizeScreenshotToCssPixels?: (
    base64Png: string,
    target: { height: number; width: number },
  ) => Promise<string | undefined> | string | undefined;
}

export class ChromeExtensionTabView implements ControlledView {
  readonly chromeTabId: number;
  readonly normalizeScreenshotToCssPixels = true;
  readonly resizeScreenshotToCssPixels: ChromeExtensionTabViewOptions["resizeScreenshotToCssPixels"];
  readonly #connection: ChromeExtensionConnection;
  readonly #navigationWaiters = new Set<NavigationWaiter>();
  #url = "about:blank";
  #title = "";
  #canGoBack = false;
  #canGoForward = false;
  #attached = false;
  #attachFlight: Promise<void> | undefined;
  #dialog: BrowserDialogInfo | null = null;
  #unregisterEvent: (() => void) | undefined;

  constructor(
    connection: ChromeExtensionConnection,
    chromeTabId: number,
    options: ChromeExtensionTabViewOptions = {},
  ) {
    this.chromeTabId = chromeTabId;
    this.resizeScreenshotToCssPixels = options.resizeScreenshotToCssPixels;
    this.#connection = connection;
    this.#unregisterEvent = connection.onEvent((event, params) => this.#handleEvent(event, params));
  }

  get attached(): boolean {
    return this.#attached;
  }

  get dialog(): BrowserDialogInfo | null {
    return this.#dialog;
  }

  get url(): string {
    return this.#url;
  }

  get title(): string {
    return this.#title;
  }

  readonly webContents = {
    loadURL: (url: string) => this.#loadURL(url),
    getURL: () => this.#url,
    getTitle: () => this.#title,
    canGoBack: () => this.#canGoBack,
    canGoForward: () => this.#canGoForward,
    goBack: () => {
      void this.#navigateHistory(-1).catch(() => {});
    },
    goForward: () => {
      void this.#navigateHistory(1).catch(() => {});
    },
    reload: () => {
      void this.cdp.send("Page.reload").catch(() => {});
    },
    executeJavaScript: (script: string) => this.#executeJavaScript(script),
  };

  readonly cdp = {
    send: async (method: string, params?: unknown, sessionId?: string): Promise<unknown> => {
      await this.ensureAttached();
      return await this.#connection.request(
        "debugger.send",
        {
          tabId: this.chromeTabId,
          method,
          ...(params === undefined ? {} : { params }),
          ...(sessionId ? { sessionId } : {}),
        },
        { timeoutMs: CHROME_EXTENSION_REQUEST_TIMEOUT_MS },
      );
    },
  };

  /** attach + Page.enable 是一切命令的前置；attachFlight 防并发重复 attach。 */
  async ensureAttached(): Promise<void> {
    if (this.#attached) return;
    this.#attachFlight ??= (async () => {
      await this.#connection.request("debugger.attach", { tabId: this.chromeTabId });
      this.#attached = true;
      await this.#connection.request("debugger.send", {
        tabId: this.chromeTabId,
        method: "Page.enable",
      });
    })().finally(() => {
      this.#attachFlight = undefined;
    });
    await this.#attachFlight;
  }

  /** 主动放弃控制（finalize/deliverable）：用户的 tab 留在原处，仅摘掉调试栏。 */
  async detach(): Promise<void> {
    if (!this.#attached) return;
    this.#attached = false;
    this.#rejectNavigationWaiters(new Error("Chrome tab debugger detached"));
    await this.#connection.request("debugger.detach", { tabId: this.chromeTabId }).catch(() => {});
  }

  /** 连接断开/用户取消：不再发 detach 请求（连接可能已不可用）。 */
  markDetached(): void {
    this.#attached = false;
    this.#rejectNavigationWaiters(new Error("Chrome tab debugger detached"));
  }

  dispose(): void {
    this.#unregisterEvent?.();
    this.#unregisterEvent = undefined;
    this.#rejectNavigationWaiters(new Error("Chrome tab is no longer controlled"));
  }

  clearDialog(): void {
    this.#dialog = null;
  }

  /** 从 Chrome 读导航历史当前位置，刷新 URL/标题/前进后退缓存。 */
  async refresh(): Promise<void> {
    const history = (await this.cdp.send("Page.getNavigationHistory")) as {
      entries?: Array<{ id?: number; url?: string; title?: string }>;
      currentIndex?: number;
    };
    const entries = history.entries ?? [];
    const index = history.currentIndex ?? entries.length - 1;
    const current = entries[index];
    if (current?.url) this.#url = current.url;
    this.#title = current?.title ?? this.#title;
    this.#canGoBack = index > 0;
    this.#canGoForward = index >= 0 && index < entries.length - 1;
  }

  /** tab 摘要用：CSS 视口尺寸。 */
  async viewport(): Promise<{ width: number; height: number } | undefined> {
    const metrics = (await this.cdp.send("Page.getLayoutMetrics")) as {
      cssLayoutViewport?: { clientWidth?: number; clientHeight?: number };
    };
    const width = metrics.cssLayoutViewport?.clientWidth;
    const height = metrics.cssLayoutViewport?.clientHeight;
    return typeof width === "number" && typeof height === "number" && width > 0 && height > 0
      ? { width: Math.round(width), height: Math.round(height) }
      : undefined;
  }

  async #loadURL(url: string): Promise<void> {
    await this.ensureAttached();
    const settled = new Promise<void>((resolve, reject) => {
      const waiter: NavigationWaiter = {
        resolve: () => {
          clearTimeout(timer);
          this.#navigationWaiters.delete(waiter);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          this.#navigationWaiters.delete(waiter);
          reject(error);
        },
      };
      const timer = setTimeout(
        () => waiter.reject(new Error(`Navigation timed out after ${CHROME_EXTENSION_REQUEST_TIMEOUT_MS}ms`)),
        CHROME_EXTENSION_REQUEST_TIMEOUT_MS,
      );
      this.#navigationWaiters.add(waiter);
    });
    settled.catch(() => {});
    let result: { loaderId?: string; errorText?: string };
    try {
      result = (await this.cdp.send("Page.navigate", { url })) as typeof result;
    } catch (error) {
      this.#rejectNavigationWaiters(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
    if (result.errorText) {
      const message = `Navigation failed: net::${result.errorText} (${url})`;
      this.#rejectNavigationWaiters(new Error(message));
      await this.refresh().catch(() => {});
      throw new Error(message);
    }
    if (!result.loaderId) {
      // 同文档导航（hash 跳转等）不会触发 loadEventFired，直接结算。
      this.#rejectNavigationWaiters(new Error("same-document navigation"));
      await this.refresh();
      return;
    }
    await settled;
    await this.refresh();
  }

  async #navigateHistory(direction: -1 | 1): Promise<void> {
    const history = (await this.cdp.send("Page.getNavigationHistory")) as {
      entries?: Array<{ id?: number }>;
      currentIndex?: number;
    };
    const target = history.entries?.[(history.currentIndex ?? 0) + direction];
    if (typeof target?.id === "number") {
      await this.cdp.send("Page.navigateToHistoryEntry", { entryId: target.id });
    }
  }

  async #executeJavaScript(script: string): Promise<unknown> {
    const result = (await this.cdp.send("Runtime.evaluate", {
      expression: script,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })) as {
      exceptionDetails?: { exception?: { description?: string }; text?: string };
      result?: { value?: unknown };
    };
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text ??
          "Script evaluation failed",
      );
    }
    return result.result?.value;
  }

  #rejectNavigationWaiters(error: Error): void {
    for (const waiter of this.#navigationWaiters) waiter.reject(error);
    this.#navigationWaiters.clear();
  }

  #handleEvent(event: string, params: unknown): void {
    if (event !== "debugger.event") return;
    const data = params as { tabId?: number; sessionId?: string; method?: string; params?: unknown };
    if (data.tabId !== this.chromeTabId || data.sessionId) return;
    const payload = (data.params ?? {}) as Record<string, unknown>;
    switch (data.method) {
      case "Page.loadEventFired":
        for (const waiter of this.#navigationWaiters) waiter.resolve();
        this.#navigationWaiters.clear();
        return;
      case "Page.frameNavigated": {
        const frame = payload.frame as { parentId?: unknown; url?: unknown } | undefined;
        // 只认主 frame（无 parentId）；iframe 导航不改变 tab 身份。
        if (frame && !frame.parentId && typeof frame.url === "string") this.#url = frame.url;
        return;
      }
      case "Page.javascriptDialogOpening": {
        const type = payload.type;
        if (type === "alert" || type === "confirm" || type === "prompt" || type === "beforeunload") {
          this.#dialog = {
            type,
            message: typeof payload.message === "string" ? payload.message : "",
            ...(typeof payload.defaultPrompt === "string" && payload.defaultPrompt
              ? { defaultPrompt: payload.defaultPrompt }
              : {}),
          };
        }
        return;
      }
      case "Page.javascriptDialogClosed":
        this.#dialog = null;
        return;
      default:
        return;
    }
  }
}

/** 连接层错误是否为「Chrome tab 已不存在」（用户关闭了 tab）。 */
export function isTabNotFoundError(error: unknown): boolean {
  return (
    error instanceof ChromeExtensionRequestError &&
    error.code === ("tab_not_found" satisfies ChromeExtensionBridgeErrorCode)
  );
}
