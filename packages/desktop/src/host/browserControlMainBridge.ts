import { randomUUID } from "node:crypto";
import { HostResponseTypes } from "@zcode/shared";
import type {
  BrowserBackendDescriptor,
  BrowserClientMode,
  BrowserCommand,
  BrowserCommandResult,
  BrowserRecordingArtifact,
} from "@zcode/shared";
import { createIabBrowserBackendDescriptor } from "./iabBrowserBackendDescriptor.js";

/**
 * host↔main browser 执行桥。host 侧把一条命令经 parentPort 发给 main（WebContentsView+CDP 执行），
 * 按 requestId 关联回传结果。仿 createFullFeedbackLogArchiveViaMain 的 pending map 模式。
 *
 * 发现列表：iab descriptor 本地合成；动态后端（Chrome 扩展桥）经 BrowserListRequest 一次
 * 有界往返向 main 询问，失败/超时按空列表合并（扩展桥故障不得阻断 browser-use）。
 * 执行：内置浏览器命令带本桥 id/代次；扩展后端命令带原 id/代次转交 main 按 id 分流。
 *
 * 设计成可注入 postMessage + 无全局依赖，便于单测（假 parentPort）。
 */

interface BrowserExecuteRequestMessage {
  type: typeof HostResponseTypes.BrowserExecuteRequest;
  requestId: string;
  browserId: string;
  browserGeneration: number;
  sessionId: string;
  turnId?: string;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  clientMode: BrowserClientMode;
  sessionContext: "live" | "cached";
  command: BrowserCommand;
}

interface BrowserListRequestMessage {
  type: typeof HostResponseTypes.BrowserListRequest;
  requestId: string;
  sessionId?: string;
}

type BrowserBridgeRequestMessage = BrowserExecuteRequestMessage | BrowserListRequestMessage;

interface BrowserListResultMessage {
  requestId: string;
  browsers: BrowserBackendDescriptor[];
  /** 面板级绑定硬门：main 侧当前已绑定浏览器面板的会话 id 集合。 */
  panelBoundSessionIds?: string[];
}

interface BrowserExecuteResultMessage {
  requestId: string;
  result: BrowserCommandResult;
}

interface PendingEntry {
  resolve: (result: BrowserCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
  method: BrowserCommand["method"];
  startedAt: number;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  outputPath?: string;
}

/**
 * host→main browser 子命令预算。外层 node_repl MCP 工具默认 60s；这里保留 30s，给 JS
 * 收尾、图片归一化和结构化错误返回留下余量，不能让两层 deadline 同时竞争。
 */
const DEFAULT_TIMEOUT_MS = 30_000;
/** 发现列表往返预算：列表只用于 discovery 投影，不能让扩展桥无响应拖垮整个 list。 */
const DEFAULT_LIST_TIMEOUT_MS = 2_000;

function mayHaveSideEffects(command: BrowserCommand): boolean {
  if (command.method === "playwright" && command.action.name === "locator") {
    return [
      "click",
      "dblclick",
      "downloadMedia",
      "fill",
      "press",
      "selectOption",
      "setChecked",
    ].includes(command.action.operation);
  }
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
    "recordingStart",
    "recordingCancel",
    "handleDialog",
    "close",
    "finalize",
    "newTab",
  ].includes(command.method);
}

/**
 * Chrome 扩展桥的 browserId 前缀，必须与 main 的 ChromeExtensionBrowserBackend.isExtensionBrowserId
 * 保持同口径：host 据此把扩展后端的命令原样转交 main 分流。
 */
const EXTENSION_BROWSER_ID_PREFIX = "extension:";

function isExtensionBrowserId(browserId: unknown): browserId is string {
  return typeof browserId === "string" && browserId.startsWith(EXTENSION_BROWSER_ID_PREFIX);
}

interface BrowserControlMainBridge {
  list(input?: { sessionId?: string }): Promise<BrowserBackendDescriptor[]>;
  execute(input: {
    requestId?: string;
    browserId?: string;
    browserGeneration?: number;
    sessionId: string;
    turnId?: string;
    workspaceKey?: string;
    workspacePath?: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
    clientMode?: BrowserClientMode;
    sessionContext?: "live" | "cached";
    command: BrowserCommand;
  }): Promise<BrowserCommandResult>;
  /** main 回传结果时由 host 消息分派调用。 */
  handleResult(message: BrowserExecuteResultMessage): Promise<void>;
  /** main 回传动态后端发现列表时由 host 消息分派调用。 */
  handleListResult(message: BrowserListResultMessage): void;
  dispose(): void;
}

export function createBrowserControlMainBridge(deps: {
  postToMain: (message: BrowserBridgeRequestMessage) => void;
  timeoutMs?: number;
  /** 动态后端（Chrome 扩展桥）发现列表往返预算；超时按空列表处理。 */
  listTimeoutMs?: number;
  materializeRecording?(input: {
    artifact: BrowserRecordingArtifact;
    localPath: string;
    outputPath: string;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
  }): Promise<BrowserRecordingArtifact>;
}): BrowserControlMainBridge {
  const pending = new Map<string, PendingEntry>();
  /** 动态后端列表的 pending：value 即结算回调（timer 在闭包内自理，迟到结果失效于 delete 检查）。 */
  const pendingListRequests = new Map<string, (browsers: BrowserBackendDescriptor[]) => void>();
  /**
   * 面板级绑定硬门（2026-12-10，用户拍板「坞里打开的会话只能走面板这一个浏览器，代码层禁止」）：
   * main 在每次 discovery 往返时回传当前绑定会话集合；host 据此裁剪 discovery 列表（绑定
   * 会话只看得见内置面板后端），并在 execute 侧直接拒绝其他后端与 newTab。main 的
   * execute 路径还有权威复核（browserGuestManager.isSessionPanelBound），这里只是前置快筛。
   */
  const panelBoundSessionIds = new Set<string>();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const listTimeoutMs = deps.listTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS;
  const browserId = `iab:${randomUUID()}`;
  const browserGeneration = Date.now();
  const deletePendingIfCurrent = (requestId: string, entry: PendingEntry): boolean => {
    if (pending.get(requestId) !== entry) return false;
    pending.delete(requestId);
    return true;
  };
  /** 动态后端发现列表：一次有界往返。超时/失败都按空列表结算——扩展桥没起来或卡死时，discovery 仍要返回 iab。 */
  const requestExtensionDescriptors = (sessionId?: string): Promise<BrowserBackendDescriptor[]> =>
    new Promise((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        if (pendingListRequests.delete(requestId)) resolve([]);
      }, listTimeoutMs);
      pendingListRequests.set(requestId, (browsers) => {
        clearTimeout(timer);
        resolve(browsers);
      });
      try {
        deps.postToMain({ type: HostResponseTypes.BrowserListRequest, requestId, sessionId });
      } catch {
        clearTimeout(timer);
        pendingListRequests.delete(requestId);
        resolve([]);
      }
    });

  const descriptor = createIabBrowserBackendDescriptor(browserId, browserGeneration);

  return {
    async list(input?: { sessionId?: string }): Promise<BrowserBackendDescriptor[]> {
      const sessionId = input?.sessionId;
      // iab descriptor 本地合成（与 main 无往返）；扩展桥等动态后端走一次有界往返。
      const extensions = await requestExtensionDescriptors(sessionId);
      if (sessionId && panelBoundSessionIds.has(sessionId)) {
        // 绑定会话只看得见内置面板后端——Chrome 扩展 / headless CDP 一律不进 discovery。
        return [descriptor];
      }
      return [descriptor, ...extensions];
    },

    async execute({
      requestId: inputRequestId,
      browserId: requestedBrowserId,
      browserGeneration: requestedBrowserGeneration,
      sessionId,
      turnId,
      workspaceKey = sessionId,
      workspacePath = workspaceKey,
      workspaceIdentity,
      remoteSessionId,
      clientMode = "desktop-continuous",
      sessionContext = "live",
      command,
    }): Promise<BrowserCommandResult> {
      // 扩展后端的 id/代次原样转交 main：是否仍连着、代次是否过期由 main 的扩展后端判定并给出准确报错。
      // main 只按 browserId 前缀分流，其余 id 一律当内置浏览器执行，所以别的 id 仍要在这里拒绝。
      const extensionBrowser =
        requestedBrowserId &&
        requestedBrowserId !== browserId &&
        isExtensionBrowserId(requestedBrowserId)
          ? { browserId: requestedBrowserId, browserGeneration: requestedBrowserGeneration ?? 0 }
          : undefined;
      if (requestedBrowserId && requestedBrowserId !== browserId && !extensionBrowser) {
        return {
          ok: false,
          error: {
            code: "backend_unavailable",
            message: `browser backend '${requestedBrowserId}' is no longer available`,
          },
          elapsedMs: 0,
        };
      }
      if (
        !extensionBrowser &&
        requestedBrowserGeneration !== undefined &&
        requestedBrowserGeneration !== browserGeneration
      ) {
        return {
          ok: false,
          error: {
            code: "backend_unavailable",
            message: `browser backend '${browserId}' generation ${requestedBrowserGeneration} is stale`,
          },
          elapsedMs: 0,
        };
      }
      // 面板级绑定硬门（前置快筛；main 侧 execute 路径有权威复核）：绑定会话禁止
      // 其他浏览器后端，也禁止 newTab 绕过面板 UI（页签由界面管理，claim + goto 即可）。
      if (panelBoundSessionIds.has(sessionId)) {
        if (extensionBrowser) {
          return {
            ok: false,
            error: {
              code: "backend_unavailable",
              message:
                "本会话已绑定内置浏览器面板（浏览器坞）：只能操作面板内的页签，禁止使用其他浏览器后端。请先 browser.user.openTabs() / claimTab 接管面板页签。",
              sideEffect: "none",
            },
            elapsedMs: 0,
          };
        }
        if (command.method === "newTab") {
          return {
            ok: false,
            error: {
              code: "backend_unavailable",
              message:
                "面板页签由界面管理：请在面板里手动新开页签，或对 openTabs() 返回的现有页签 claim 后用 tab.goto(url) 导航。不要用 tabs.new()。",
              sideEffect: "none",
            },
            elapsedMs: 0,
          };
        }
      }
      const targetBrowserId = extensionBrowser?.browserId ?? browserId;
      const targetBrowserGeneration = extensionBrowser?.browserGeneration ?? browserGeneration;
      const requestId = inputRequestId ?? randomUUID();
      if (pending.has(requestId)) {
        // requestId 是结果与 Promise 的 correlation key。覆盖同 key entry
        // 会把旧结果交给新 Promise，并让旧 timer/finally 删除新请求。必须在 transport 前失败。
        return {
          ok: false,
          error: {
            code: "duplicate_request_id",
            message: `browser requestId '${requestId}' is already running`,
            sideEffect: "none",
          },
          elapsedMs: 0,
        };
      }
      const startedAt = Date.now();
      // 固定等待的 transport budget 为请求时长加 2 秒，覆盖等待本身和传输开销。
      // 否则 waitForTimeout(>=30s) 会在 timer 正常完成前被 host bridge 误判超时。
      const requestTimeoutMs =
        command.method === "playwrightWaitForTimeout"
          ? command.timeoutMs + 2_000
          : command.method === "playwright"
            ? ("timeoutMs" in command.action
                ? (command.action.timeoutMs ?? timeoutMs)
                : timeoutMs) + 2_000
            : timeoutMs;
      return await new Promise<BrowserCommandResult>((resolve) => {
        let entry: PendingEntry;
        const timer = setTimeout(() => {
          // 只允许当前 entry 结算自己的生命周期；防止未来新增路径重新引入同 key 覆盖后，
          // 旧 timer 删除或取消后来登记的请求。
          if (!deletePendingIfCurrent(requestId, entry)) return;
          // 过去 host 只结束本地等待，main/backend 中的动作仍会继续执行，调用方却已
          // 收到 timeout。现在用同一 scope 发送反向 cancel；动作是否已经下发无法证明时，
          // 必须按操作结果契约标记 uncertain，不能谎报成无副作用超时。
          const cancelRequestId = randomUUID();
          try {
            deps.postToMain({
              type: HostResponseTypes.BrowserExecuteRequest,
              requestId: cancelRequestId,
              browserId: targetBrowserId,
              browserGeneration: targetBrowserGeneration,
              sessionId,
              turnId,
              workspaceKey,
              workspacePath,
              workspaceIdentity,
              remoteSessionId,
              clientMode,
              sessionContext,
              command: { method: "cancelRequest", requestId },
            });
          } catch {
            // 原请求已经超时；cancel transport 失败不会覆盖更有用的 timeout 结果。
          }
          resolve({
            ok: false,
            error: {
              code: "timeout",
              message: `browser 命令 ${command.method} 超时（${requestTimeoutMs}ms）`,
              sideEffect: mayHaveSideEffects(command) ? "uncertain" : "none",
            },
            elapsedMs: Date.now() - startedAt,
          });
        }, requestTimeoutMs);
        entry = {
          resolve,
          timer,
          method: command.method,
          startedAt,
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          ...(remoteSessionId ? { remoteSessionId } : {}),
          ...(command.method === "recordingStatus" && command.outputPath
            ? { outputPath: command.outputPath }
            : {}),
        };
        pending.set(requestId, entry);
        try {
          deps.postToMain({
            type: HostResponseTypes.BrowserExecuteRequest,
            requestId,
            browserId: targetBrowserId,
            browserGeneration: targetBrowserGeneration,
            sessionId,
            turnId,
            workspaceKey,
            workspacePath,
            workspaceIdentity,
            remoteSessionId,
            clientMode,
            sessionContext,
            command,
          });
        } catch (error) {
          clearTimeout(timer);
          deletePendingIfCurrent(requestId, entry);
          resolve({
            ok: false,
            error: {
              code: "backend_unavailable",
              message: error instanceof Error ? error.message : String(error),
            },
            elapsedMs: Date.now() - startedAt,
          });
        }
      });
    },

    async handleResult(message): Promise<void> {
      const entry = pending.get(message.requestId);
      if (!entry) {
        // 迟到结果（已超时清理）——忽略。
        return;
      }
      clearTimeout(entry.timer);
      if (!deletePendingIfCurrent(message.requestId, entry)) return;
      const artifact = message.result.recording?.artifact;
      if (
        message.result.ok &&
        message.result.recording?.status === "completed" &&
        artifact &&
        entry.outputPath
      ) {
        if (!deps.materializeRecording) {
          entry.resolve({
            ok: false,
            error: {
              code: "backend_unavailable",
              message: "browser recording artifact materialization is unavailable",
              sideEffect: "none",
            },
            elapsedMs: Date.now() - entry.startedAt,
          });
          return;
        }
        try {
          const materialized = await deps.materializeRecording({
            artifact,
            localPath: artifact.path,
            outputPath: entry.outputPath,
            workspacePath: entry.workspacePath,
            ...(entry.workspaceIdentity ? { workspaceIdentity: entry.workspaceIdentity } : {}),
            ...(entry.remoteSessionId ? { remoteSessionId: entry.remoteSessionId } : {}),
          });
          entry.resolve({
            ...message.result,
            recording: { ...message.result.recording, artifact: materialized },
          });
        } catch (error) {
          entry.resolve({
            ok: false,
            error: {
              code: "execution_error",
              message: error instanceof Error ? error.message : String(error),
              sideEffect: "none",
            },
            elapsedMs: Date.now() - entry.startedAt,
          });
        }
        return;
      }
      if (message.result.recording?.status === "completed" && artifact && !entry.outputPath) {
        const { artifact: _mainTemporaryArtifact, ...recording } = message.result.recording;
        entry.resolve({
          ...message.result,
          recording,
        });
        return;
      }
      entry.resolve(message.result);
    },

    /** main 回传动态后端发现列表时由 host 消息分派调用；迟到结果忽略。 */
    handleListResult(message: BrowserListResultMessage): void {
      if (message.panelBoundSessionIds) {
        panelBoundSessionIds.clear();
        for (const id of message.panelBoundSessionIds) panelBoundSessionIds.add(id);
      }
      pendingListRequests.get(message.requestId)?.(message.browsers);
    },

    dispose(): void {
      for (const [requestId, entry] of pending) {
        if (!deletePendingIfCurrent(requestId, entry)) continue;
        clearTimeout(entry.timer);
        // 直接 clear map 会让所有正在 await 的调用永久悬空。bridge shutdown 必须
        // 结束 promise，并明确 backend 是否已执行不可判定。
        entry.resolve({
          ok: false,
          error: {
            code: "backend_unavailable",
            message: "browser bridge disposed while command was pending",
            sideEffect: "uncertain",
          },
          elapsedMs: Date.now() - entry.startedAt,
        });
      }
      for (const resolveList of pendingListRequests.values()) resolveList([]);
      pendingListRequests.clear();
    },
  };
}
