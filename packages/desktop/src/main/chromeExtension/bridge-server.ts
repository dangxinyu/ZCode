// Chrome 扩展桥服务端：仅绑定 127.0.0.1 的 HTTP 探测 + WebSocket 升级。
// 仿上游 ChromeExtensionBridgeServer：
// - GET <path>/ping 供扩展先探测（纯 new WebSocket 到无监听端口会留下不可捕获的报错）；
// - 升级要求 Origin 在白名单内（扩展 ID 白名单），缺失/未知 Origin 直接 403；
// - hello 必须是首帧且通过版本/字段校验，否则关闭连接不进 backend。

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";

import {
  CHROME_EXTENSION_BRIDGE_APP_ID,
  CHROME_EXTENSION_BRIDGE_MAX_PAYLOAD_BYTES,
  CHROME_EXTENSION_BRIDGE_PATH,
  CHROME_EXTENSION_BRIDGE_PORTS,
  isCompatibleHello,
  parseHello,
  resolveAllowedExtensionIds,
} from "./protocol.js";
import { ChromeExtensionConnection, type ExtensionSocket } from "./connection.js";

export interface ChromeExtensionBridgeServerOptions {
  appName: string;
  logger: ChromeExtensionLogger;
  ports?: readonly number[];
  /** 环境注入；测试可传自定义 env。缺省读 process.env。 */
  env?: NodeJS.ProcessEnv;
  onConnection: (connection: ChromeExtensionConnection) => void;
}

export interface ChromeExtensionLogger {
  info(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
}

export class ChromeExtensionBridgeServer {
  readonly #options: ChromeExtensionBridgeServerOptions;
  readonly #allowedOrigins: Set<string>;
  #server: Server | undefined;
  #wss = new WebSocketServer({ noServer: true, maxPayload: CHROME_EXTENSION_BRIDGE_MAX_PAYLOAD_BYTES });
  #port: number | undefined;

  constructor(options: ChromeExtensionBridgeServerOptions) {
    this.#options = options;
    this.#allowedOrigins = new Set(
      resolveAllowedExtensionIds(options.env).map((id) => `chrome-extension://${id}`),
    );
  }

  get port(): number | undefined {
    return this.#port;
  }

  async start(): Promise<number | undefined> {
    if (this.#server) return this.#port;
    const ports = this.#options.ports ?? CHROME_EXTENSION_BRIDGE_PORTS;
    for (const port of ports) {
      const server = createServer((req, res) => this.#handleProbe(req, res));
      server.on("upgrade", (req, socket, head) => this.#handleUpgrade(req, socket, head));
      const opened = await new Promise<boolean>((resolve) => {
        const onError = () => resolve(false);
        server.once("error", onError);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", onError);
          resolve(true);
        });
      });
      if (!opened) {
        server.close();
        continue;
      }
      this.#server = server;
      this.#port = port;
      this.#options.logger.info(`[chrome-extension-bridge] listening port=${port}`);
      return port;
    }
    this.#options.logger.warn("[chrome-extension-bridge] no free bridge port");
    return undefined;
  }

  async close(): Promise<void> {
    for (const client of this.#wss.clients) client.terminate();
    const server = this.#server;
    this.#server = undefined;
    this.#port = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  status(): { listening: boolean; port?: number } {
    return { listening: this.#server !== undefined, ...(this.#port !== undefined ? { port: this.#port } : {}) };
  }

  #hostMatches(req: IncomingMessage, port: number): boolean {
    return req.headers.host === `127.0.0.1:${port}`;
  }

  #handleProbe(req: IncomingMessage, res: ServerResponse): void {
    const port = this.#port;
    if (port === undefined) {
      res.writeHead(404).end();
      return;
    }
    const origin = req.headers.origin;
    const originAllowed = origin === undefined || this.#allowedOrigins.has(origin);
    if (
      req.method !== "GET" ||
      req.url !== `${CHROME_EXTENSION_BRIDGE_PATH}/ping` ||
      !this.#hostMatches(req, port) ||
      !originAllowed
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(
      JSON.stringify({
        app: CHROME_EXTENSION_BRIDGE_APP_ID,
        protocolVersion: 1,
        appName: this.#options.appName,
      }),
    );
  }

  #handleUpgrade(req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void {
    const port = this.#port;
    const origin = req.headers.origin;
    if (
      port === undefined ||
      req.url !== CHROME_EXTENSION_BRIDGE_PATH ||
      !this.#hostMatches(req, port) ||
      typeof origin !== "string" ||
      !this.#allowedOrigins.has(origin)
    ) {
      this.#options.logger.warn(
        `[chrome-extension-bridge] rejected upgrade path=${req.url ?? ""} origin=${origin ?? "<none>"}`,
      );
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    this.#wss.handleUpgrade(req, socket, head, (ws) => this.#waitForHello(ws));
  }

  /** hello 必须是首帧：校验通过才构造 Connection 并交给 backend。 */
  #waitForHello(ws: WebSocket): void {
    let settled = false;
    const closeQuietly = (): void => {
      try {
        ws.close();
      } catch {
        ws.terminate();
      }
    };
    ws.on("message", (data) => {
      if (settled) return;
      settled = true;
      ws.removeAllListeners("message");
      ws.removeAllListeners("close");
      const raw = typeof data === "string" ? data : String(data);
      let message: unknown;
      try {
        message = JSON.parse(raw);
      } catch {
        message = undefined;
      }
      const hello = parseHello(message);
      if (!hello || !isCompatibleHello(hello)) {
        this.#options.logger.warn("[chrome-extension-bridge] invalid hello; closing");
        closeQuietly();
        return;
      }
      const connection = new ChromeExtensionConnection(ws as unknown as ExtensionSocket, hello);
      // 先回 welcome（扩展端等它才置 open），再交给 backend 开始收发命令。
      connection.sendWelcome(this.#options.appName);
      this.#options.onConnection(connection);
    });
    ws.on("close", () => {
      // 握手前就断开：无需清理，Connection 尚未构造。
      settled = true;
    });
  }
}
