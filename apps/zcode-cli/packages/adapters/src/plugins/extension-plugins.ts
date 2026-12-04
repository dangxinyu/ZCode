import { readdirSync, rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { cp, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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

/**
 * 安装扩展插件 = 把一个已通过清单校验的源目录整体复制进 extensions（spec G 节 P28–P29）。
 * 清单校验（同一发现管线）由调用方完成并传入权威 `name`；这里只做路径与冲突的 fail-closed
 * 裁决和复制：源必须存在且为目录；name 不得含路径分隔符（防穿越）；目标已存在即拒绝，
 * 绝不覆盖。复制 IO 失败时删除半成品目录。
 * 返回安装落点。`dataPath` 不在此创建（与发现时的约定一致）。
 */
export async function installExtensionPluginRoot(input: {
  sourcePath: string;
  storageRoot: string;
  /** 清单校验后的插件名（PLUGIN_NAME_PATTERN 已保证不含路径分隔符，这里纵深防御再查一次）。 */
  name: string;
}): Promise<{ rootPath: string }> {
  if (/[\\/]/.test(input.name) || input.name.startsWith(".")) {
    throw new Error(`Invalid extension plugin name: ${input.name}`);
  }
  const source = resolve(input.sourcePath);
  try {
    if (!statSync(source).isDirectory()) {
      throw new Error(`Extension plugin source is not a directory: ${source}`);
    }
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new Error(`Extension plugin source does not exist: ${source}`);
    }
    throw error;
  }
  const target = resolve(join(extensionPluginsRoot(input.storageRoot), input.name));
  if (directoryExists(target)) {
    throw new Error(`Extension plugin already installed: ${input.name} (${target})`);
  }
  await mkdir(dirname(target), { recursive: true });
  try {
    // 复制符号链接本身（dereference 缺省 false）：插件目录里的链接语义原样保留。
    await cp(source, target, { recursive: true, errorOnExist: true, force: false });
  } catch (error) {
    // 半成品目录会污染发现通道：失败即清理（P29）。
    await rm(target, { force: true, recursive: true });
    throw error;
  }
  return { rootPath: target };
}

/**
 * 区块 4 L6：升级扩展插件 = 用新源目录**原子替换** `extensions/<name>/` 的内容。
 * 清单校验与 name 裁决由调用方完成（与 install 同一管线）；目标未安装即拒绝——
 * 升级不是安装。先复制到同卷临时目录，再「旧 → .old」「新 → 正式名」两步 rename，
 * 任一步失败回滚旧目录，最后删除旧目录。`enabledPlugins` 与 `dataPath` 不在此处理。
 */
export async function upgradeExtensionPluginRoot(input: {
  sourcePath: string;
  storageRoot: string;
  name: string;
}): Promise<{ rootPath: string }> {
  if (/[\\]/.test(input.name) || input.name.startsWith(".")) {
    throw new Error(`Invalid extension plugin name: ${input.name}`);
  }
  const source = resolve(input.sourcePath);
  if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Extension plugin source is not a directory: ${source}`);
  }
  const extensionsRoot = extensionPluginsRoot(input.storageRoot);
  const target = resolve(join(extensionsRoot, input.name));
  if (!directoryExists(target)) {
    throw new Error(`Extension plugin is not installed: ${input.name} (${target})`);
  }
  const nonce = randomUUID();
  const staging = join(extensionsRoot, `.${input.name}.upgrade-${nonce}.tmp`);
  const previous = join(extensionsRoot, `.${input.name}.old-${nonce}`);
  await cp(source, staging, { recursive: true, errorOnExist: true, force: false });
  try {
    await rename(target, previous);
  } catch (error) {
    await rm(staging, { force: true, recursive: true });
    throw error;
  }
  try {
    await rename(staging, target);
  } catch (error) {
    await rename(previous, target).catch(() => undefined);
    await rm(staging, { force: true, recursive: true });
    throw error;
  }
  await rm(previous, { force: true, recursive: true });
  return { rootPath: target };
}
