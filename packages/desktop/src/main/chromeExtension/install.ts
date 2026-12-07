// Chrome 扩展安装目录：bundled（Resources/chrome-extension）→ 用户目录（userData/browser-extension）同步。
// 仿上游 syncChromeExtensionDirectory：加载已解压扩展需要一个对用户可读、路径稳定的目录；
// 版本比对后整体替换，避免半新半旧。

import { existsSync } from "node:fs";
import { cp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { app } from "electron";

const BUNDLED_DIR_NAME = "chrome-extension";
const INSTALL_DIR_NAME = "browser-extension";

/** bundled 目录：打包后在 Resources/chrome-extension；dev 依次找仓内目录与 zcode-plugins 工作区目录。 */
export function resolveBundledChromeExtensionDirectory(): string | undefined {
  const fromEnv = process.env.ZCODE_CHROME_EXTENSION_DIR;
  if (fromEnv?.trim()) return fromEnv.trim();
  if (app.isPackaged) {
    return join(process.resourcesPath, BUNDLED_DIR_NAME);
  }
  // dev 候选（按序取第一个存在的）：
  // 1. 仓内历史布局 <desktop>/chrome-extension（out/main 上两级）；
  // 2. 插件工作区 /Users/dangxinyu/zcode-plugins/chrome-extension（源码实际维护地，
  //    out/main 上六级；与 electron-builder.config.js 的 extraResources 源解析保持同链）。
  const candidates = [
    resolve(import.meta.dirname, "..", "..", BUNDLED_DIR_NAME),
    resolve(
      import.meta.dirname,
      "..",
      "..",
      "..",
      "..",
      "..",
      "..",
      "zcode-plugins",
      BUNDLED_DIR_NAME,
    ),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

export function resolveChromeExtensionInstallDirectory(): string {
  return join(app.getPath("userData"), INSTALL_DIR_NAME);
}

async function readManifestVersion(directory: string): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

export interface SyncChromeExtensionOptions {
  /** true 时仅在用户已安装（目标目录存在）时同步，避免未安装就写目录。 */
  onlyIfInstalled?: boolean;
}

/**
 * 把 bundled 扩展同步到用户目录，返回安装目录路径。
 * bundled 缺失 → 抛错（打包配置漏了扩展目录，属于构建错误必须暴露）。
 */
export async function syncChromeExtensionDirectory(
  options: SyncChromeExtensionOptions = {},
): Promise<string> {
  const bundled = resolveBundledChromeExtensionDirectory();
  if (!bundled) throw new Error("bundled Chrome extension is missing");
  const install = resolveChromeExtensionInstallDirectory();
  const [bundledVersion, installedVersion] = await Promise.all([
    readManifestVersion(bundled),
    readManifestVersion(install),
  ]);
  if (!bundledVersion) throw new Error("bundled Chrome extension is missing");
  const shouldInstall = !options.onlyIfInstalled || installedVersion !== undefined;
  if (shouldInstall && bundledVersion !== installedVersion) {
    await rm(install, { recursive: true, force: true });
    await cp(bundled, install, { recursive: true });
  }
  return install;
}
