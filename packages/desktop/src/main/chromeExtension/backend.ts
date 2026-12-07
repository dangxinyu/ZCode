/* eslint-disable max-lines -- 会话归属/命令分发/事件处理强内聚，拆模块会让会话状态跨文件泄漏；结构与上游 ChromeExtensionBrowserBackend 一一对应，便于对照移植。 */
// ChromeExtensionBrowserBackend —— extension:<instanceId> 后端。
// 会话与 tab 归属的唯一所有者：同一 Chrome tab 同时只归一个会话；断连保留会话等待重连
// （generation +1 使旧 browser 对象失效）；页面命令经共享 executor（ControlledView）执行。
// 仿上游 ChromeExtensionBrowserBackend，能力边界按 spec（无 visibility/recording/下载）。

import type {
  BrowserBackendDescriptor,
  BrowserCommand,
  BrowserCommandResult,
} from "@zcode/shared";

import {
  executeBrowserCommandOnView,
} from "../browserView/browserCommandExecutor.js";
import { isAllowedBrowserUrl } from "../browserView/browserCommandState.js";
import { ChromeExtensionRequestError } from "./protocol.js";
import type { ChromeExtensionConnection } from "./connection.js";
import {
  ChromeExtensionTabView,
  isTabNotFoundError,
} from "./tab-view.js";
import type { ChromeExtensionLogger } from "./bridge-server.js";

const EXTENSION_BROWSER_ID_PREFIX = "extension:";
const TAB_ID_PREFIX = "chrome-tab:";
const DEFAULT_TAB_VIEWPORT = { width: 1280, height: 720 };
const USER_CANCELLED_REASON = "canceled_by_user";

export interface ChromeExtensionExecuteContext {
  requestId: string;
  browserId: string;
  browserGeneration: number;
  sessionId: string;
  turnId?: string;
  workspaceKey: string;
  remoteSessionId?: string;
  clientMode?: "desktop-continuous" | "web-remote-replayable";
}

export class ExtensionCommandError extends Error {
  readonly code: "backend_unavailable" | "execution_error";

  constructor(code: "backend_unavailable" | "execution_error", message: string) {
    super(message);
    this.name = "ExtensionCommandError";
    this.code = code;
  }
}

function abortError(): Error {
  const error = new Error("Browser command cancelled");
  error.name = "AbortError";
  return error;
}

function chromeTabIdOf(tabId: string | undefined): number | undefined {
  if (!tabId?.startsWith(TAB_ID_PREFIX)) return undefined;
  const raw = Number(tabId.slice(TAB_ID_PREFIX.length));
  return Number.isInteger(raw) && raw >= 0 ? raw : undefined;
}

/** 副作用判定：与 host 桥的 mayHaveSideEffects 同口径（超时/断连时标 uncertain）。 */
function chromeExtensionCommandHasSideEffects(command: BrowserCommand): boolean {
  return [
    "navigate",
    "back",
    "forward",
    "reload",
    "click",
    "fill",
    "type",
    "press",
    "cuaKeypress",
    "scroll",
    "cuaScroll",
    "domCuaScroll",
    "hover",
    "select",
    "check",
    "drag",
    "cuaDrag",
    "handleDialog",
    "close",
    "newTab",
    "claimTab",
  ].includes(command.method);
}

function chromeExtensionDescriptor(
  browserId: string,
  generation: number,
  hello: ChromeExtensionConnection["hello"],
): BrowserBackendDescriptor {
  return {
    id: browserId,
    generation,
    type: "extension",
    name: hello.browserName ? `${hello.browserName} (Don't-think extension)` : "Chrome (Don't-think extension)",
    capabilities: { browser: [], tab: [] },
    apiSupportOverrides: {
      "BrowserUser.history": false,
      "PlaywrightAPI.waitForEvent": false,
      "PlaywrightDownload.path": false,
      "PlaywrightFileChooser.setFiles": false,
      "PlaywrightLocator.downloadMedia": false,
      "CUAAPI.downloadMedia": false,
      "DomCUAAPI.downloadMedia": false,
    },
    metadata: {
      provider: "dont-think-extension",
      extensionVersion: hello.extensionVersion,
      ...(hello.browserName ? { browserName: hello.browserName } : {}),
      ...(hello.browserVersion ? { browserVersion: hello.browserVersion } : {}),
    },
  };
}

interface ControlledTabEntry {
  tabId: string;
  view: ChromeExtensionTabView;
  ownership: "agent" | "claimed";
  lifecycle: "active" | "deliverable" | "handoff";
  userCancelled: boolean;
}

interface SessionEntry {
  key: string;
  tabs: Map<string, ControlledTabEntry>;
  activeTabId?: string;
  /** 同会话命令串行（与 IAB 的 per-tab 串行队列同语义，页面命令不能并发下发）。 */
  queue: Promise<unknown>;
}

interface ConnectionState {
  browserId: string;
  generation: number;
  connection: ChromeExtensionConnection;
  sessions: Map<string, SessionEntry>;
}

export interface ChromeExtensionBackendOptions {
  logger: ChromeExtensionLogger;
  /** 宿主图像引擎的高质量降采样；main 装配用 nativeImage，测试可注入等价实现。 */
  resizeScreenshotToCssPixels?: (
    base64Png: string,
    target: { height: number; width: number },
  ) => Promise<string | undefined> | string | undefined;
}

interface RunningRequest {
  controller: AbortController;
  sessionKey: string;
  turnId?: string;
  sideEffectDispatched: boolean;
}

export class ChromeExtensionBrowserBackend {
  readonly #options: ChromeExtensionBackendOptions;
  readonly #connections = new Map<string, ConnectionState>();
  readonly #generations = new Map<string, number>();
  readonly #detachedSessions = new Map<string, Map<string, SessionEntry>>();
  readonly #descriptorListeners = new Set<() => void>();
  readonly #running = new Map<string, RunningRequest>();

  constructor(options: ChromeExtensionBackendOptions) {
    this.#options = options;
  }

  static isExtensionBrowserId(browserId: unknown): boolean {
    return typeof browserId === "string" && browserId.startsWith(EXTENSION_BROWSER_ID_PREFIX);
  }

  attachConnection(connection: ChromeExtensionConnection): void {
    const browserId = `${EXTENSION_BROWSER_ID_PREFIX}${connection.hello.instanceId}`;
    const previous = this.#connections.get(browserId);
    // 断连期间会话被暂存：重连接回，tab 重建 view（连接换了，chromeTabId 不变）。
    const sessions = previous?.sessions ?? this.#detachedSessions.get(browserId) ?? new Map();
    this.#detachedSessions.delete(browserId);
    for (const session of sessions.values()) {
      for (const entry of session.tabs.values()) {
        entry.view.dispose();
        entry.view = this.#createView(connection, entry.view.chromeTabId);
      }
    }
    const generation = (this.#generations.get(browserId) ?? 0) + 1;
    this.#generations.set(browserId, generation);
    const state: ConnectionState = { browserId, generation, connection, sessions };
    this.#connections.set(browserId, state);
    // 旧连接若仍在（同 instanceId 二连），以新连接为准并关闭旧连接。
    previous?.connection.close();
    connection.onEvent((event, params) => this.#handleConnectionEvent(state, event, params));
    connection.onClose(() => {
      if (this.#connections.get(browserId) === state) {
        this.#connections.delete(browserId);
        for (const session of state.sessions.values()) {
          for (const entry of session.tabs.values()) entry.view.markDetached();
        }
        this.#detachedSessions.set(browserId, state.sessions);
        this.#options.logger.info(
          `[chrome-extension] disconnected browserId=${browserId} reason=${connection.closeReason ?? "?"}`,
        );
        this.#notifyDescriptorsChanged();
      }
    });
    this.#options.logger.info(`[chrome-extension] connected browserId=${browserId} generation=${generation}`);
    this.#notifyDescriptorsChanged();
  }

  descriptors(): BrowserBackendDescriptor[] {
    return [...this.#connections.values()].map((state) =>
      chromeExtensionDescriptor(state.browserId, state.generation, state.connection.hello),
    );
  }

  status(): Array<{
    browserId: string;
    name: string;
    browserName?: string;
    browserVersion?: string;
    extensionVersion: string;
    controlledTabCount: number;
  }> {
    return [...this.#connections.values()].map((state) => ({
      browserId: state.browserId,
      name: chromeExtensionDescriptor(state.browserId, state.generation, state.connection.hello).name,
      ...(state.connection.hello.browserName ? { browserName: state.connection.hello.browserName } : {}),
      ...(state.connection.hello.browserVersion
        ? { browserVersion: state.connection.hello.browserVersion }
        : {}),
      extensionVersion: state.connection.hello.extensionVersion,
      controlledTabCount: [...state.sessions.values()].reduce((sum, s) => sum + s.tabs.size, 0),
    }));
  }

  onDescriptorsChanged(listener: () => void): () => void {
    this.#descriptorListeners.add(listener);
    return () => this.#descriptorListeners.delete(listener);
  }

  close(): void {
    for (const running of this.#running.values()) running.controller.abort(abortError());
    this.#running.clear();
    for (const state of this.#connections.values()) state.connection.close();
    this.#connections.clear();
    this.#detachedSessions.clear();
  }

  async execute(
    context: ChromeExtensionExecuteContext,
    command: BrowserCommand,
    signal?: AbortSignal,
  ): Promise<BrowserCommandResult> {
    const startedAt = Date.now();
    const finish = (partial: Omit<BrowserCommandResult, "elapsedMs">): BrowserCommandResult => ({
      ...partial,
      elapsedMs: Date.now() - startedAt,
    });

    const state = this.#connections.get(context.browserId);
    if (!state || state.generation !== context.browserGeneration) {
      return finish({
        ok: false,
        error: {
          code: "backend_unavailable",
          message: state
            ? `Chrome backend '${context.browserId}' generation ${context.browserGeneration} is stale; list browsers again`
            : "The Don't-think Chrome extension is not connected. Ask the user to open Chrome with the extension enabled.",
          sideEffect: "none",
        },
      });
    }

    const sessionKey = [
      context.workspaceKey,
      context.remoteSessionId ?? "",
      context.sessionId,
    ].join("\0");

    if (command.method === "cancelRequest") {
      const running = this.#running.get(command.requestId);
      if (running?.sessionKey === sessionKey) running.controller.abort(abortError());
      return finish({ ok: true });
    }
    if (this.#running.has(context.requestId)) {
      return finish({
        ok: false,
        error: {
          code: "duplicate_request_id",
          message: `browser requestId '${context.requestId}' is already running`,
          sideEffect: "none",
        },
      });
    }

    const controller = new AbortController();
    const unlink = linkAbortSignal(signal, controller);
    const running: RunningRequest = {
      controller,
      sessionKey,
      ...(context.turnId ? { turnId: context.turnId } : {}),
      sideEffectDispatched: false,
    };
    this.#running.set(context.requestId, running);
    try {
      const session = this.#ensureSession(state, sessionKey);
      const result = await this.#dispatch(state, session, context, command, controller.signal, () => {
        running.sideEffectDispatched = true;
      });
      return finish(this.#withMeta(state, session, command, result));
    } catch (error) {
      const cancelled =
        controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
      const code = cancelled
        ? "cancelled"
        : error instanceof ExtensionCommandError
          ? error.code
          : error instanceof ChromeExtensionRequestError && error.code === "timeout"
            ? "timeout"
            : error instanceof ChromeExtensionRequestError && error.code === "disconnected"
              ? "backend_unavailable"
              : "execution_error";
      // 命令已下发却超时/断连/被取消：动作是否实际发生不可判定，必须标 uncertain。
      const uncertain =
        running.sideEffectDispatched &&
        chromeExtensionCommandHasSideEffects(command) &&
        (cancelled || code === "timeout" || code === "backend_unavailable");
      return finish({
        ok: false,
        error: {
          code,
          message: cancelled
            ? "Browser command cancelled"
            : error instanceof Error
              ? error.message
              : String(error),
          ...(uncertain ? { sideEffect: "uncertain" as const } : {}),
        },
      });
    } finally {
      unlink();
      if (this.#running.get(context.requestId) === running) this.#running.delete(context.requestId);
    }
  }

  // ------------------------------------------------------------------
  // 命令分发
  // ------------------------------------------------------------------

  async #dispatch(
    state: ConnectionState,
    session: SessionEntry,
    context: ChromeExtensionExecuteContext,
    command: BrowserCommand,
    signal: AbortSignal,
    markDispatched: () => void,
  ): Promise<Omit<BrowserCommandResult, "elapsedMs">> {
    switch (command.method) {
      case "list":
        return { ok: true, tabs: await this.#listTabs(state, session) };

      case "newTab": {
        markDispatched();
        const entry = await this.#createTab(state, session, signal);
        return { ok: true, tab: await this.#tabSummary(session, entry) };
      }

      case "activateTab": {
        const entry = this.#resolveEntry(session, command.tabId);
        markDispatched();
        await state.connection.request("tabs.activate", { tabId: entry.view.chromeTabId }, { signal });
        session.activeTabId = entry.tabId;
        return { ok: true, tab: await this.#tabSummary(session, entry) };
      }

      case "close": {
        const entry = this.#resolveEntry(session, command.tabId ?? session.activeTabId);
        markDispatched();
        // agent 自开的关掉；claim 来的归还用户（ungroup + detach）。
        await this.#releaseTab(state, session, entry, entry.ownership === "agent" ? "close" : "release");
        return { ok: true };
      }

      case "listUserTabs":
        return { ok: true, userTabs: await this.#listUserTabs(state) };

      case "claimTab": {
        markDispatched();
        const entry = await this.#claimTab(state, session, command.tabId, signal);
        return { ok: true, tab: await this.#tabSummary(session, entry) };
      }

      case "finalizeTabs": {
        const keep = new Map(command.keep.map((item) => [item.tabId, item.status]));
        const unknownTabs = [...keep.keys()].filter((tabId) => !session.tabs.has(tabId));
        if (unknownTabs.length > 0) {
          throw new ExtensionCommandError(
            "backend_unavailable",
            `cannot finalize unknown tab(s): ${unknownTabs.join(", ")}`,
          );
        }
        for (const [tabId, status] of keep) {
          const entry = session.tabs.get(tabId);
          if (entry) {
            entry.lifecycle = status;
            await entry.view.detach();
          }
        }
        return { ok: true };
      }

      case "finalize": {
        const entry = this.#resolveEntry(session, command.tabId ?? session.activeTabId);
        entry.lifecycle = command.deliverable === false ? "active" : "deliverable";
        if (entry.lifecycle === "deliverable") await entry.view.detach();
        return { ok: true };
      }

      case "markDeliverable":
      case "markHandoff": {
        const entry = this.#resolveEntry(session, command.tabId);
        entry.lifecycle = command.method === "markDeliverable" ? "deliverable" : "handoff";
        return { ok: true };
      }

      case "nameSession":
        return { ok: true };

      case "turnEnded": {
        // turn 结束：取消本会话其它在途请求，并 detach 全部 tab（标签页留在 Chrome）。
        for (const [requestId, running] of this.#running) {
          if (
            requestId !== context.requestId &&
            running.sessionKey === session.key &&
            (!command.turnId || running.turnId === command.turnId)
          ) {
            running.controller.abort(abortError());
          }
        }
        await Promise.all([...session.tabs.values()].map(async (entry) => entry.view.detach()));
        return { ok: true };
      }

      case "closeSession": {
        for (const [requestId, running] of this.#running) {
          if (requestId !== context.requestId && running.sessionKey === session.key) {
            running.controller.abort(abortError());
          }
        }
        for (const entry of session.tabs.values()) {
          // 只真关 agent 自开的 tab；claim 来的归还。协议未带 closeTabs 时按关（与 IAB
          // closeSession 收尾一致，不在用户 Chrome 里留孤儿分组标签页）。
          const closeTabs = (command as { closeTabs?: boolean }).closeTabs !== false;
          await this.#releaseTab(
            state,
            session,
            entry,
            closeTabs && entry.ownership === "agent" ? "close" : "detach",
          );
        }
        state.sessions.delete(session.key);
        return { ok: true };
      }

      case "getDialog": {
        const entry = await this.#resolveOrActivateTab(state, session, command.tabId, signal);
        return { ok: true, dialog: entry.view.dialog };
      }

      case "handleDialog": {
        const entry = await this.#resolveOrActivateTab(state, session, command.tabId, signal);
        if (!entry.view.dialog) {
          throw new ExtensionCommandError("execution_error", "No JavaScript dialog is pending for this tab");
        }
        markDispatched();
        await entry.view.cdp.send("Page.handleJavaScriptDialog", {
          accept: command.accept,
          ...(command.promptText === undefined ? {} : { promptText: command.promptText }),
        });
        entry.view.clearDialog();
        return { ok: true };
      }

      case "browserViewportSet": {
        const entry = await this.#resolveOrActivateTab(state, session, command.tabId, signal);
        markDispatched();
        await entry.view.cdp.send("Emulation.setDeviceMetricsOverride", {
          width: command.width,
          height: command.height,
          deviceScaleFactor: 0,
          mobile: false,
        });
        return { ok: true };
      }

      case "browserViewportReset": {
        const entry = await this.#resolveOrActivateTab(state, session, command.tabId, signal);
        markDispatched();
        await entry.view.cdp.send("Emulation.clearDeviceMetricsOverride");
        return { ok: true };
      }

      case "playwrightWaitForTimeout": {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, command.timeoutMs);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(abortError());
            },
            { once: true },
          );
        });
        return { ok: true };
      }

      // 能力边界（spec）：这些在 Chrome 真机上没有对应物或上游策略明确不支持。
      case "browserVisibilityGet":
      case "browserVisibilitySet":
      case "capabilities":
      case "recordingStart":
      case "recordingStatus":
      case "recordingCancel":
        return {
          ok: false,
          error: {
            code: "capability_unsupported",
            message: `Browser command '${command.method}' is not available for Chrome`,
            sideEffect: "none",
          },
        };

      default: {
        // 页面命令（navigate/snapshot/click/.../playwright）：共享 executor 执行。
        if (command.method === "navigate" && !isAllowedBrowserUrl(command.url)) {
          return { ok: false, error: { code: "navigation_blocked", message: `Blocked URL: ${command.url}` } };
        }
        const entry = await this.#resolveOrActivateTab(
          state,
          session,
          "tabId" in command ? command.tabId : undefined,
          signal,
        );
        return await this.#enqueue(session, async () => {
          await entry.view.refresh();
          markDispatched();
          const result = await executeBrowserCommandOnView(entry.view, command, { signal });
          const { elapsedMs: _elapsedMs, ...rest } = result;
          return rest;
        });
      }
    }
  }

  /** 同会话命令串行：后一条在前一条（含失败）后执行；queue 自愈（catch 归零）。 */
  #enqueue<T>(session: SessionEntry, task: () => Promise<T>): Promise<T> {
    const run = session.queue.then(task, task);
    session.queue = run.catch(() => {});
    return run;
  }

  #resolveEntry(session: SessionEntry, tabId: string | undefined): ControlledTabEntry {
    const entry = tabId ? session.tabs.get(tabId) : undefined;
    if (!entry) {
      throw new ExtensionCommandError(
        "backend_unavailable",
        tabId
          ? `Chrome tab '${tabId}' is not controlled by this session`
          : "No Chrome tab is selected",
      );
    }
    return entry;
  }

  /**
   * 页面命令的 tab 定位：显式 tabId → 该 tab；无 tabId → 会话激活 tab；都没有 → 新建默认 tab。
   * 用户点调试栏「取消」的 tab 不能静默换新，必须报错让模型先询问用户。
   */
  async #resolveOrActivateTab(
    state: ConnectionState,
    session: SessionEntry,
    tabId: string | undefined,
    signal: AbortSignal,
  ): Promise<ControlledTabEntry> {
    const entry =
      (tabId ? session.tabs.get(tabId) : undefined) ??
      (session.activeTabId ? session.tabs.get(session.activeTabId) : undefined) ??
      (await this.#createTab(state, session, signal));
    if (entry.userCancelled) {
      throw new ExtensionCommandError(
        "backend_unavailable",
        "The user stopped Don't-think from controlling this Chrome tab (Cancel on Chrome's debugging bar). Ask the user before trying again.",
      );
    }
    try {
      await entry.view.ensureAttached();
    } catch (error) {
      if (isTabNotFoundError(error)) {
        session.tabs.delete(entry.tabId);
        entry.view.dispose();
        throw new ExtensionCommandError("backend_unavailable", `Chrome tab '${entry.tabId}' was closed`);
      }
      throw error;
    }
    return entry;
  }

  async #createTab(
    state: ConnectionState,
    session: SessionEntry,
    signal: AbortSignal,
  ): Promise<ControlledTabEntry> {
    // request 返回 unknown；结构校验已在连接层完成（tabs.create → parseTabInfo）。
    const info = (await state.connection.request("tabs.create", {}, { signal })) as {
      tabId: number;
    };
    const entry = this.#registerTab(state, session, info.tabId, "agent");
    await entry.view.ensureAttached();
    await entry.view.refresh();
    session.activeTabId = entry.tabId;
    return entry;
  }

  async #claimTab(
    state: ConnectionState,
    session: SessionEntry,
    userTabId: string,
    signal: AbortSignal,
  ): Promise<ControlledTabEntry> {
    const chromeTabId = chromeTabIdOf(userTabId);
    if (chromeTabId === undefined) {
      throw new ExtensionCommandError("backend_unavailable", `Unknown Chrome tab id '${userTabId}'`);
    }
    const owner = this.#sessionControllingChromeTab(state, chromeTabId);
    if (owner && owner !== session) {
      throw new ExtensionCommandError(
        "backend_unavailable",
        `Chrome tab '${chromeTabId}' is already controlled by another Don't-think task`,
      );
    }
    const existing = session.tabs.get(userTabId);
    if (existing) return existing;
    // 先验证 tab 仍存在再登记，避免把已关 tab 当受控条目。
    await state.connection.request("tabs.get", { tabId: chromeTabId }, { signal });
    const entry = this.#registerTab(state, session, chromeTabId, "claimed");
    try {
      await entry.view.ensureAttached();
      await entry.view.refresh();
    } catch (error) {
      session.tabs.delete(entry.tabId);
      entry.view.dispose();
      throw error;
    }
    session.activeTabId = entry.tabId;
    return entry;
  }

  #registerTab(
    state: ConnectionState,
    session: SessionEntry,
    chromeTabId: number,
    ownership: "agent" | "claimed",
  ): ControlledTabEntry {
    const entry: ControlledTabEntry = {
      tabId: `${TAB_ID_PREFIX}${chromeTabId}`,
      view: this.#createView(state.connection, chromeTabId),
      ownership,
      lifecycle: "active",
      userCancelled: false,
    };
    session.tabs.set(entry.tabId, entry);
    return entry;
  }

  async #releaseTab(
    state: ConnectionState,
    session: SessionEntry,
    entry: ControlledTabEntry,
    action: "close" | "release" | "detach",
  ): Promise<void> {
    session.tabs.delete(entry.tabId);
    if (session.activeTabId === entry.tabId) {
      session.activeTabId = [...session.tabs.keys()].at(-1);
    }
    const chromeTabId = entry.view.chromeTabId;
    entry.view.dispose();
    if (action === "close") {
      await state.connection.request("tabs.close", { tabId: chromeTabId });
    } else if (action === "release") {
      await state.connection.request("tabs.release", { tabId: chromeTabId });
    } else {
      await state.connection.request("debugger.detach", { tabId: chromeTabId });
    }
  }

  async #listUserTabs(
    state: ConnectionState,
  ): Promise<Array<{ id: string; url?: string; title?: string; tabGroup?: string; lastOpened?: string }>> {
    const tabs = await state.connection.request("tabs.list", {});
    return (tabs as Array<{
      tabId: number;
      url?: string;
      title?: string;
      groupTitle?: string;
      lastAccessed?: number;
    }>)
      .filter((tab) => !this.#sessionControllingChromeTab(state, tab.tabId) && isAllowedBrowserUrl(tab.url ?? ""))
      .map((tab) => ({
        id: `${TAB_ID_PREFIX}${tab.tabId}`,
        ...(tab.url ? { url: tab.url } : {}),
        ...(tab.title ? { title: tab.title } : {}),
        ...(tab.groupTitle ? { tabGroup: tab.groupTitle } : {}),
        ...(typeof tab.lastAccessed === "number"
          ? { lastOpened: new Date(tab.lastAccessed).toISOString() }
          : {}),
      }));
  }

  async #tabSummary(
    session: SessionEntry,
    entry: ControlledTabEntry,
    fallback?: { url?: string; title?: string; width?: number; height?: number },
  ): Promise<{
    tabId: string;
    url: string;
    title: string;
    viewport: { width: number; height: number };
    active?: boolean;
    lifecycle: "active" | "deliverable" | "handoff";
  }> {
    const viewport = entry.view.attached
      ? await entry.view.viewport().catch(() => undefined)
      : fallback?.width && fallback.height
        ? { width: fallback.width, height: fallback.height }
        : undefined;
    return {
      tabId: entry.tabId,
      url: entry.view.attached || !fallback ? entry.view.url : (fallback.url ?? entry.view.url),
      title: entry.view.attached || !fallback ? entry.view.title : (fallback.title ?? entry.view.title),
      viewport: viewport ?? DEFAULT_TAB_VIEWPORT,
      ...(session.activeTabId === entry.tabId ? { active: true } : {}),
      lifecycle: entry.lifecycle,
    };
  }

  /** tabs.list 全量比对：Chrome 侧已关的 tab 清出会话（用户随时可能关 tab）。 */
  async #listTabs(
    state: ConnectionState,
    session: SessionEntry,
  ): Promise<
    Array<{
      tabId: string;
      url: string;
      title: string;
      viewport: { width: number; height: number };
      active?: boolean;
      lifecycle: "active" | "deliverable" | "handoff";
    }>
  > {
    const chromeTabs = new Map<
      number,
      { url?: string; title?: string; width?: number; height?: number }
    >();
    for (const tab of (await state.connection.request("tabs.list", {})) as Array<{
      tabId: number;
      url?: string;
      title?: string;
      width?: number;
      height?: number;
    }>) {
      chromeTabs.set(tab.tabId, tab);
    }
    for (const entry of session.tabs.values()) {
      if (!chromeTabs.has(entry.view.chromeTabId)) {
        session.tabs.delete(entry.tabId);
        entry.view.dispose();
        if (session.activeTabId === entry.tabId) {
          session.activeTabId = [...session.tabs.keys()].at(-1);
        }
      }
    }
    return await Promise.all(
      [...session.tabs.values()].map((entry) =>
        this.#tabSummary(session, entry, chromeTabs.get(entry.view.chromeTabId)),
      ),
    );
  }

  #withMeta(
    state: ConnectionState,
    session: SessionEntry,
    command: BrowserCommand,
    result: Omit<BrowserCommandResult, "elapsedMs">,
  ): Omit<BrowserCommandResult, "elapsedMs"> {
    const tabId =
      (result.tab?.tabId as string | undefined) ??
      ("tabId" in command && typeof command.tabId === "string" ? command.tabId : session.activeTabId);
    const entry = tabId ? session.tabs.get(tabId) : undefined;
    const currentUrl = entry?.view.url;
    return {
      ...result,
      meta: {
        browserUse: true,
        backendType: "extension",
        browserId: state.browserId,
        browserGeneration: state.generation,
        openTabIds: [...session.tabs.keys()],
        ...(entry
          ? {
              tabId: entry.tabId,
              lifecycle: entry.lifecycle,
            }
          : {}),
        ...(currentUrl ? { currentUrl } : {}),
      },
    };
  }

  #handleConnectionEvent(state: ConnectionState, event: string, params: unknown): void {
    if (event === "debugger.detached") {
      const data = params as { tabId?: number; reason?: string };
      if (typeof data.tabId !== "number") return;
      const session = this.#sessionControllingChromeTab(state, data.tabId);
      const entry = session?.tabs.get(`${TAB_ID_PREFIX}${data.tabId}`);
      if (!entry) return;
      entry.view.markDetached();
      // 用户在 Chrome 调试栏点「取消」：标记后后续命令报错并提示先询问用户。
      if (data.reason === USER_CANCELLED_REASON) entry.userCancelled = true;
      this.#options.logger.info(
        `[chrome-extension] debugger detached tab=${entry.tabId} reason=${data.reason ?? "?"}`,
      );
      return;
    }
    if (event === "tabs.removed") {
      const data = params as { tabId?: number };
      if (typeof data.tabId !== "number") return;
      const session = this.#sessionControllingChromeTab(state, data.tabId);
      const tabId = `${TAB_ID_PREFIX}${data.tabId}`;
      const entry = session?.tabs.get(tabId);
      if (!session || !entry) return;
      session.tabs.delete(tabId);
      entry.view.dispose();
      if (session.activeTabId === tabId) {
        session.activeTabId = [...session.tabs.keys()].at(-1);
      }
    }
  }

  #sessionControllingChromeTab(state: ConnectionState, chromeTabId: number): SessionEntry | undefined {
    for (const session of state.sessions.values()) {
      if (session.tabs.has(`${TAB_ID_PREFIX}${chromeTabId}`)) return session;
    }
    return undefined;
  }

  #ensureSession(state: ConnectionState, key: string): SessionEntry {
    let session = state.sessions.get(key);
    if (!session) {
      session = { key, tabs: new Map(), queue: Promise.resolve() };
      state.sessions.set(key, session);
    }
    return session;
  }

  #createView(connection: ChromeExtensionConnection, chromeTabId: number): ChromeExtensionTabView {
    return new ChromeExtensionTabView(connection, chromeTabId, {
      resizeScreenshotToCssPixels: this.#options.resizeScreenshotToCssPixels,
    });
  }

  #notifyDescriptorsChanged(): void {
    for (const listener of this.#descriptorListeners) {
      try {
        listener();
      } catch (error) {
        this.#options.logger.warn(
          `[chrome-extension] descriptor listener failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

function linkAbortSignal(signal: AbortSignal | undefined, controller: AbortController): () => void {
  if (!signal) return () => {};
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) {
    onAbort();
    return () => {};
  }
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}
