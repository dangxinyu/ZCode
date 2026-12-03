import { readFile, readdir } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { isAbsolute, join } from "node:path";

interface InstalledPluginRoot {
  defaultEnabled: boolean;
  marketplace: string;
  rootPath: string;
}

const INSTALLED_PLUGINS_FILE = "installed_plugins.json";
const OFFICIAL_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";
const EXTENSION_PLUGINS_DIR = "extensions";

interface InstalledPluginRecord {
  id: string;
  installPath: string;
  marketplace: string;
}

export async function readInstalledPluginRoots(
  pluginStorageRoot: string,
): Promise<InstalledPluginRoot[]> {
  const records = await readInstalledPluginRecords(pluginStorageRoot);
  // 市场订阅已下线：installed_plugins.json 只认官方市场记录（个人市场残留彻底忽略，
  // 磁盘 cache 原样保留）；扩展插件候选由 listExtensionPluginRoots 单独补充。
  return [
    ...records
      .filter((record) => record.marketplace === OFFICIAL_PLUGIN_MARKETPLACE_ID)
      .map((record) => ({
        defaultEnabled: false,
        marketplace: record.marketplace,
        rootPath: record.installPath,
      })),
    ...(await listExtensionPluginRoots(pluginStorageRoot)).map((rootPath) => ({
      defaultEnabled: false,
      marketplace: "extension",
      rootPath,
    })),
  ];
}

/** 扫描 `<pluginStorageRoot>/extensions/<dir>/`；文件与隐藏目录不算插件。 */
async function listExtensionPluginRoots(pluginStorageRoot: string): Promise<string[]> {
  const extensionsRoot = join(pluginStorageRoot, EXTENSION_PLUGINS_DIR);
  let entries: Dirent[];
  try {
    entries = await readdir(extensionsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const roots: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    roots.push(join(extensionsRoot, entry.name));
  }
  return roots.sort((left, right) => left.localeCompare(right));
}

async function readInstalledPluginRecords(
  pluginStorageRoot: string,
): Promise<InstalledPluginRecord[]> {
  let raw: string;
  try {
    raw = await readFile(join(pluginStorageRoot, INSTALLED_PLUGINS_FILE), "utf-8");
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) {
    return [];
  }

  const records: InstalledPluginRecord[] = [];
  for (const item of parsed.plugins) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const marketplace = typeof item.marketplace === "string" ? item.marketplace.trim() : "";
    const installPath = typeof item.installPath === "string" ? item.installPath.trim() : "";
    if (!id || !marketplace || !installPath || !isAbsolute(installPath)) {
      continue;
    }
    records.push({ id, installPath, marketplace });
  }
  return records;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
