// Chrome 扩展连接器模块入口：桥服务端 + 后端的装配面（main/index.ts 只接触这里）。

import { nativeImage } from "electron";

import type { BrowserBackendDescriptor, BrowserCommand, BrowserCommandResult } from "@zcode/shared";

import { ChromeExtensionBridgeServer, type ChromeExtensionLogger } from "./bridge-server.js";
import type { ChromeExtensionConnection } from "./connection.js";
import {
  ChromeExtensionBrowserBackend,
  type ChromeExtensionExecuteContext,
} from "./backend.js";
import { CHROME_EXTENSION_BRIDGE_APP_ID } from "./protocol.js";
import { resolveChromeExtensionInstallDirectory } from "./install.js";

export { resolveChromeExtensionInstallDirectory, syncChromeExtensionDirectory } from "./install.js";

export interface ChromeExtensionBridgeStatus {
  listening: boolean;
  port?: number;
  extensionDirectory: string;
  browsers: Array<{
    name: string;
    browserName?: string;
    browserVersion?: string;
    extensionVersion: string;
  }>;
}

export interface ChromeExtensionBrowserBridge {
  start(): Promise<number | undefined>;
  close(): Promise<void>;
  descriptors(): BrowserBackendDescriptor[];
  onDescriptorsChanged(listener: () => void): () => void;
  ownsBrowserId(browserId: unknown): boolean;
  execute(
    context: ChromeExtensionExecuteContext,
    command: BrowserCommand,
    signal?: AbortSignal,
  ): Promise<BrowserCommandResult>;
  status(): ChromeExtensionBridgeStatus;
}

export function createChromeExtensionBrowserBridge(input: {
  logger: ChromeExtensionLogger;
}): ChromeExtensionBrowserBridge {
  const backend = new ChromeExtensionBrowserBackend({
    logger: input.logger,
    resizeScreenshotToCssPixels: (base64Png, target) =>
      nativeImage
        .createFromBuffer(Buffer.from(base64Png, "base64"))
        .resize({ width: target.width, height: target.height })
        .toPNG()
        .toString("base64"),
  });
  const server = new ChromeExtensionBridgeServer({
    appName: CHROME_EXTENSION_BRIDGE_APP_ID,
    logger: input.logger,
    onConnection: (connection: ChromeExtensionConnection) => backend.attachConnection(connection),
  });
  return {
    start: async () => await server.start(),
    close: async () => {
      backend.close();
      await server.close();
    },
    descriptors: () => backend.descriptors(),
    onDescriptorsChanged: (listener) => backend.onDescriptorsChanged(listener),
    ownsBrowserId: (browserId) => ChromeExtensionBrowserBackend.isExtensionBrowserId(browserId),
    execute: async (context, command, signal) =>
      await backend.execute(context, command, signal),
    status: () => ({
      ...server.status(),
      extensionDirectory: resolveChromeExtensionInstallDirectory(),
      browsers: backend.status(),
    }),
  };
}
