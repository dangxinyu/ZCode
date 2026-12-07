// Chrome 扩展连接：单条 WebSocket 的 request/event/close 封装。
// 仿上游 ChromeExtensionConnection：桌面端是服务端，扩展端是客户端；
// 扩展端无业务状态（MV3 service worker 可随时被杀），桌面端是唯一事实源。

import {
  CHROME_EXTENSION_BRIDGE_APP_ID,
  CHROME_EXTENSION_BRIDGE_PROTOCOL_VERSION,
  CHROME_EXTENSION_HEARTBEAT_INTERVAL_MS,
  CHROME_EXTENSION_REQUEST_TIMEOUT_MS,
  type ChromeExtensionBridgeErrorCode,
  type ChromeExtensionHello,
  type ChromeExtensionBridgeEvent,
  ChromeExtensionRequestError,
  checkBridgeMethodResult,
  isKnownBridgeMethod,
  parseBridgeEvent,
} from "./protocol.js";

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
  cleanup: () => void;
}

export type ExtensionSocket = {
  send(data: string): void;
  close(): void;
  terminate(): void;
  ping(): void;
  on(event: "message", listener: (data: unknown) => void): void;
  on(event: "pong", listener: () => void): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  readonly readyState: number;
};

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class ChromeExtensionConnection {
  readonly id = crypto.randomUUID();
  readonly hello: ChromeExtensionHello;
  readonly #socket: ExtensionSocket;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #eventListeners = new Set<(event: string, params: unknown) => void>();
  readonly #closeListeners = new Set<() => void>();
  #heartbeat: NodeJS.Timeout | undefined;
  #nextRequestId = 1;
  #missedPongs = 0;
  #closed = false;
  #closeReason: string | undefined;

  constructor(socket: ExtensionSocket, hello: ChromeExtensionHello) {
    this.hello = hello;
    this.#socket = socket;
    socket.on("message", (data) => this.#handleMessage(data));
    socket.on("pong", () => {
      this.#missedPongs = 0;
    });
    socket.on("close", (code, reason) => {
      this.#closeReason = `${code}${reason.length > 0 ? ` ${reason.toString()}` : ""}`;
      this.#markClosed();
    });
    socket.on("error", (error) => {
      this.#closeReason = `error ${error.message}`;
      this.#markClosed();
    });
    // 心跳判死必须 terminate（不发 close 帧），让 socket 的 close 事件走统一清理。
    this.#heartbeat = setInterval(() => {
      if (this.#missedPongs >= 2) {
        this.#closeReason = "heartbeat timeout";
        socket.terminate();
        return;
      }
      this.#missedPongs += 1;
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }, CHROME_EXTENSION_HEARTBEAT_INTERVAL_MS);
    // Electron main 不应被心跳 timer 阻止退出。
    this.#heartbeat.unref?.();
  }

  get closed(): boolean {
    return this.#closed;
  }

  get closeReason(): string | undefined {
    return this.#closeReason;
  }

  onEvent(listener: (event: string, params: unknown) => void): () => void {
    this.#eventListeners.add(listener);
    return () => this.#eventListeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    if (this.#closed) {
      listener();
      return () => {};
    }
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  async request(method: string, params: unknown, options: RequestOptions = {}): Promise<unknown> {
    if (!isKnownBridgeMethod(method)) {
      throw new ChromeExtensionRequestError(`Unknown bridge method: ${method}`, "bad_request", false);
    }
    if (this.#closed) {
      throw new ChromeExtensionRequestError("Chrome extension is disconnected", undefined, false);
    }
    if (options.signal?.aborted) {
      throw new ChromeExtensionRequestError(
        "Chrome extension request cancelled",
        undefined,
        false,
      );
    }
    const requestId = this.#nextRequestId++;
    const result = await new Promise((resolve, reject) => {
      const onAbort = () => {
        const pending = this.#pending.get(requestId);
        if (pending) {
          this.#pending.delete(requestId);
          pending.cleanup();
          reject(
            new ChromeExtensionRequestError(
              "Chrome extension request cancelled",
              undefined,
              true,
            ),
          );
        }
      };
      const timeoutMs = options.timeoutMs ?? CHROME_EXTENSION_REQUEST_TIMEOUT_MS;
      const timer = setTimeout(() => {
        const pending = this.#pending.get(requestId);
        if (pending) {
          this.#pending.delete(requestId);
          pending.cleanup();
          reject(
            new ChromeExtensionRequestError(
              `Chrome extension request ${method} timed out after ${timeoutMs}ms`,
              "timeout",
              true,
            ),
          );
        }
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(requestId, { method, resolve, reject, timer, cleanup });
      try {
        this.#send({ type: "request", id: requestId, method, params });
      } catch (error) {
        this.#pending.delete(requestId);
        cleanup();
        reject(
          new ChromeExtensionRequestError(
            error instanceof Error ? error.message : String(error),
            undefined,
            false,
          ),
        );
      }
    });
    // 结果结构校验：扩展版本漂移/坏数据在这里挡下，错误归为 dispatched（已下发不可判定）。
    try {
      return checkBridgeMethodResult(method, result);
    } catch (error) {
      throw new ChromeExtensionRequestError(
        error instanceof Error ? error.message : String(error),
        "invalid_result",
        true,
      );
    }
  }

  /** 桥握手第二步：hello 校验通过后回 welcome，扩展端据此把连接置为 open。 */
  sendWelcome(appName: string): void {
    this.#send({
      type: "welcome",
      app: CHROME_EXTENSION_BRIDGE_APP_ID,
      protocolVersion: CHROME_EXTENSION_BRIDGE_PROTOCOL_VERSION,
      appName,
    });
  }

  close(): void {
    this.#closeReason ??= "closed by Don't-think";
    try {
      this.#socket.close();
    } catch {
      this.#socket.terminate();
    }
    this.#markClosed();
  }

  #send(message: unknown): void {
    if (this.#closed) return;
    try {
      this.#socket.send(JSON.stringify(message));
    } catch {
      // send 失败意味着 socket 半死；等 close/error 事件走统一清理，不在这里重复标记。
    }
  }

  #handleMessage(data: unknown): void {
    let raw: string | undefined;
    if (typeof data === "string") raw = data;
    else if (Array.isArray(data)) raw = Buffer.concat(data as Buffer[]).toString("utf8");
    else if (data instanceof Buffer) raw = data.toString("utf8");
    else if (typeof data === "object" && data !== null && "toString" in data) {
      // ws 的 message 回调传 Buffer/Blob 兼容形态；统一转字符串解析。
      const text = String(data);
      raw = text === "[object Object]" ? undefined : text;
    }
    if (!raw) return;
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const frame = message as Record<string, unknown>;
    switch (frame.type) {
      case "response": {
        const id = frame.id;
        if (typeof id !== "number" || !Number.isInteger(id) || id < 0) return;
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        pending.cleanup();
        const error = frame.error;
        if (error !== undefined && error !== null) {
          const detail = error as { code?: unknown; message?: unknown };
          const code =
            typeof detail.code === "string"
              ? (detail.code as ChromeExtensionBridgeErrorCode)
              : undefined;
          pending.reject(
            new ChromeExtensionRequestError(
              typeof detail.message === "string" ? detail.message : "bridge request failed",
              code,
              true,
            ),
          );
          return;
        }
        pending.resolve(frame.result);
        return;
      }
      case "event": {
        const event = frame.event;
        if (typeof event !== "string") return;
        const parsed = parseBridgeEvent(event, frame.params);
        if (!parsed) return;
        const bridgeEvent: ChromeExtensionBridgeEvent = parsed;
        for (const listener of this.#eventListeners) {
          listener(bridgeEvent.event, bridgeEvent.params);
        }
        return;
      }
      case "ping":
        this.#send({ type: "pong" });
        return;
      default:
        return;
    }
  }

  #markClosed(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    const reason = this.#closeReason ?? "closed";
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      pending.cleanup();
      pending.reject(
        new ChromeExtensionRequestError(
          `Chrome extension disconnected during ${pending.method} (${reason})`,
          "disconnected",
          true,
        ),
      );
    }
    for (const listener of this.#closeListeners) listener();
    this.#closeListeners.clear();
    this.#eventListeners.clear();
  }
}
