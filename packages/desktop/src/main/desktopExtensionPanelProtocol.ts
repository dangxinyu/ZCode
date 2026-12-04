import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import {
  EXTENSION_PANEL_CONTENT_SECURITY_POLICY,
  EXTENSION_PANEL_SCHEME,
  PLUGIN_PANEL_ASSET_MAX_BYTES,
  PLUGIN_PANEL_SOURCE_AUTHORIZATION_TTL_MS,
  resolvePanelAssetMime,
} from "@zcode/shared";

// ============================================================
// 扩展插件 · 区块 3：面板内容源授权协议（zcode-ext-panel://）。
// spec: packages/ui/specs/plugin-ui-sandbox.md（U3-1 / U3-3）。
//
// 沙箱模型：面板 iframe 用本协议加载插件自带 HTML。scheme 声明 standard + secure
// 构成独立 site，Chromium 站点隔离把面板放进独立 renderer 进程——面板卡死只冻
// 该进程，不拖累宿主 UI（区块 2「加载卡死冻结服务」教训的进程级对冲）。
//
// 信任边界：与 localMediaPreviewProtocol 同型——main 只登记宿主 renderer 校验过
// 的插件根目录（插件必须已发现、extension 来源且启用，裁决在 bootstrap
// resolvePanelRuntimePlugin），handler 侧再做 realpath 包含校验、MIME 白名单与
// 大小上限，URL 里的任何路径都无法越出已授权插件根。
// ============================================================

interface ExtensionPanelSchemeRegistrar {
  registerSchemesAsPrivileged(
    schemes: Array<{
      scheme: string;
      privileges: { standard: boolean; secure: boolean; stream: boolean };
    }>,
  ): void;
}

interface ExtensionPanelProtocolRegistrar {
  /**
   * Electron 41 的 `protocol.handle` 没有返回值（失败靠抛错），返回类型按运行时事实写成 void。
   * 修复依据：此前按「返回布尔」处理并用 `if (!registered) throw` 判失败，实际拿到的永远是
   * undefined，于是每次启动都抛 "Failed to register extension panel protocol"，把 app.whenReady
   * 链拦腰打断——后面的平台 IPC（选目录、面板授权）与渲染进程 IPC 全部没注册。
   */
  handle(scheme: string, handler: (request: { url: string }) => Promise<unknown> | unknown): void;
}

const installedProtocols = new WeakSet<object>();

/** 授权条目：pluginName → realpath 后的插件根。TTL 到期即失效，重开面板时重新授权。 */
interface ExtensionPanelSourceEntry {
  canonicalRoot: string;
  expiresAt: number;
}

const MAX_AUTHORIZED_SOURCES = 64;

interface ExtensionPanelSourceRegistry {
  authorize(pluginName: string, rootPath: string): Promise<boolean>;
  resolveRoot(pluginName: string): string | null;
  clear(): void;
}

function createExtensionPanelSourceRegistry(
  dependencies: {
    realpath?: (path: string) => Promise<string>;
    isAbsolutePath?: (path: string) => boolean;
    now?: () => number;
    ttlMs?: number;
  } = {},
): ExtensionPanelSourceRegistry {
  const realpathFn = dependencies.realpath ?? realpath;
  const isAbsolutePath = dependencies.isAbsolutePath ?? isAbsolute;
  const now = dependencies.now ?? Date.now;
  const ttlMs = dependencies.ttlMs ?? PLUGIN_PANEL_SOURCE_AUTHORIZATION_TTL_MS;
  const authorizedSources = new Map<string, ExtensionPanelSourceEntry>();

  const pruneExpired = (observedAt: number) => {
    for (const [name, entry] of authorizedSources) {
      if (entry.expiresAt <= observedAt) authorizedSources.delete(name);
    }
  };

  return {
    async authorize(pluginName, rootPath) {
      // pluginName 来自清单 name（清单校验已保证形态），这里只防御性拒绝空值与绝对路径
      // 形态的 key，防把路径段当插件名注入 URL host。
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pluginName)) return false;
      if (!rootPath || !isAbsolutePath(rootPath)) return false;
      let canonicalRoot: string;
      try {
        canonicalRoot = await realpathFn(rootPath);
      } catch {
        return false;
      }
      pruneExpired(now());
      authorizedSources.set(pluginName, {
        canonicalRoot,
        expiresAt: now() + ttlMs,
      });
      // 上限裁剪：超限淘汰最早过期的条目，防止无界增长。
      while (authorizedSources.size > MAX_AUTHORIZED_SOURCES) {
        let oldestName: string | undefined;
        let oldestExpiresAt = Number.POSITIVE_INFINITY;
        for (const [name, entry] of authorizedSources) {
          if (entry.expiresAt < oldestExpiresAt) {
            oldestExpiresAt = entry.expiresAt;
            oldestName = name;
          }
        }
        if (!oldestName) break;
        authorizedSources.delete(oldestName);
      }
      return true;
    },
    resolveRoot(pluginName) {
      pruneExpired(now());
      return authorizedSources.get(pluginName)?.canonicalRoot ?? null;
    },
    clear() {
      authorizedSources.clear();
    },
  };
}

/**
 * 宿主 renderer 的单例授权 registry：desktopMainIpcPlatform 的 authorize 命令与本协议
 * handler 共用同一实例（同一 main 进程内，模块级单例即可）。
 */
export const extensionPanelSourceRegistry = createExtensionPanelSourceRegistry();

/** app ready 前调用（Chromium 要求 scheme 特权声明先于任何协议使用）。 */
export function registerExtensionPanelScheme(registrar: ExtensionPanelSchemeRegistrar): void {
  registrar.registerSchemesAsPrivileged([
    {
      scheme: EXTENSION_PANEL_SCHEME,
      privileges: { standard: true, secure: true, stream: false },
    },
  ]);
}

/** 解析 `zcode-ext-panel://panel/<pluginName>/<插件根内相对路径>`；形态非法返回 null。 */
function parseExtensionPanelUrl(
  rawUrl: string,
): { pluginName: string; relativePath: string } | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== `${EXTENSION_PANEL_SCHEME}:`) return null;
    if (url.hostname !== "panel") return null;
    // pathname 形如 /<pluginName>/<relative...>；host 固定为 panel，插件名取首段。
    const segments = url.pathname
      .replace(/^\/+/, "")
      .split("/")
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return "";
        }
      });
    if (segments.length < 2) return null;
    const [name, ...rest] = segments;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
    if (name.includes("..") || rest.some((segment) => segment === ".." || segment === "")) {
      return null;
    }
    return { pluginName: name, relativePath: rest.join("/") };
  } catch {
    return null;
  }
}

export function installExtensionPanelProtocol(
  registrar: ExtensionPanelProtocolRegistrar,
  options: { registry: ExtensionPanelSourceRegistry },
): void {
  if (installedProtocols.has(registrar)) return;
  try {
    registrar.handle(EXTENSION_PANEL_SCHEME, async (request: { url: string }): Promise<unknown> => {
      const parsed = parseExtensionPanelUrl(request.url);
      const unauthorized = new Response("unauthorized", { status: 403 });
      if (!parsed) return unauthorized;
      const canonicalRoot = options.registry.resolveRoot(parsed.pluginName);
      if (!canonicalRoot) return unauthorized;
      const targetPath = resolve(canonicalRoot, parsed.relativePath);
      // realpath 双向包含校验：目标自身也不能是逃出插件根的 symlink（U3-3）。
      let canonicalTarget: string;
      try {
        canonicalTarget = await realpath(targetPath);
      } catch {
        return new Response("not found", { status: 404 });
      }
      if (canonicalTarget !== canonicalRoot && !canonicalTarget.startsWith(canonicalRoot + sep)) {
        return unauthorized;
      }
      const mime = resolvePanelAssetMime(parsed.relativePath);
      if (!mime) return new Response("unsupported media type", { status: 415 });
      const fileStat = await stat(canonicalTarget).catch(() => null);
      if (!fileStat?.isFile()) return new Response("not found", { status: 404 });
      if (fileStat.size > PLUGIN_PANEL_ASSET_MAX_BYTES) {
        return new Response("payload too large", { status: 413 });
      }
      const content = await readFile(canonicalTarget);
      // 面板源独立于宿主（opaque 沙箱 origin 由 iframe sandbox 属性叠加），CSP 见 U3-3。
      return new Response(new Uint8Array(content), {
        headers: {
          "content-type": mime,
          "content-security-policy": EXTENSION_PANEL_CONTENT_SECURITY_POLICY,
          "cache-control": "no-store",
        },
      });
    });
    installedProtocols.add(registrar);
  } catch (error) {
    // 只在 Electron 真的拒绝注册（scheme 被占用 / 声明缺失）时才抛，带上原因。
    throw new Error(
      `Failed to register extension panel protocol: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
