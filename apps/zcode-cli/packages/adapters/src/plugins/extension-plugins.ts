import { readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { ZCODE_EXTENSION_PLUGINS_DIR } from "@zcode/contracts";
import { directoryExists, isNotFoundError } from "./helpers.js";

/**
 * 扩展插件的目录发现约定（spec plugin-manifest-extensions.md P22）：
 * `<pluginStorageRoot>/extensions/<dir>/`，每个子目录一个插件。目录名只是容器，
 * 插件身份取清单里的 name（id = `<name>@extension`）。不进市场、不播种、不参与
 * suppressedBuiltins / restorableBuiltins。
 */

export interface ListExtensionPluginRootsOptions {
  /** 扫描失败（非「目录不存在」）时的诊断回调；目录不存在是全新环境的常态，不报。 */
  onScanError?: (error: unknown, extensionsRoot: string) => void;
  shouldAbort?: () => void;
}

/** 列出扩展目录下的插件根候选；文件与隐藏目录（如 .DS_Store）不算插件。 */
export function listExtensionPluginRoots(
  storageRoot: string,
  options: ListExtensionPluginRootsOptions = {},
): string[] {
  const extensionsRoot = extensionPluginsRoot(storageRoot);
  if (!directoryExists(extensionsRoot)) return [];
  const roots: string[] = [];
  try {
    for (const entry of readdirSync(extensionsRoot, { withFileTypes: true })) {
      options.shouldAbort?.();
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      roots.push(join(extensionsRoot, entry.name));
    }
  } catch (error) {
    if (isNotFoundError(error)) return [];
    options.onScanError?.(error, extensionsRoot);
  }
  return roots;
}

function extensionPluginsRoot(storageRoot: string): string {
  return join(storageRoot, ZCODE_EXTENSION_PLUGINS_DIR);
}

/**
 * 卸载扩展插件 = 删除其目录（区块 1 约定「目录即安装」）。
 * 只接受扩展根目录的**直接子目录**，拒绝任意路径，避免协议层把删除变成任意目录擦除。
 * `dataPath` 残留不在这里清理（是否清理由区块 4 决定）。
 * 返回是否真的删除了目录。
 */
export function removeExtensionPluginRoot(input: { rootPath: string; storageRoot: string }): boolean {
  const extensionsRoot = resolve(extensionPluginsRoot(input.storageRoot));
  const target = resolve(input.rootPath);
  if (target === extensionsRoot || join(target, "..") !== extensionsRoot) {
    throw new Error(`Extension plugin root must be a direct subdirectory of ${extensionsRoot}`);
  }
  try {
    if (!statSync(target).isDirectory()) return false;
  } catch (error) {
    if (isNotFoundError(error)) return false;
    throw error;
  }
  rmSync(target, { force: true, recursive: true });
  return true;
}
