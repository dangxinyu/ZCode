import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  PluginDiagnostic,
  PluginManifest,
  PluginSource,
  PluginStoreListing,
} from "@zcode/contracts";
import {
  isOfficialMarketplaceId,
  ZCODE_EXTENSION_PLUGIN_MARKETPLACE,
  ZCODE_INLINE_PLUGIN_MARKETPLACE,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
} from "@zcode/contracts";
import { loadPluginMcpServerDefinitions, resolvePluginMcpServers } from "./mcp.js";
import { directoryExists, fileExists, sanitizePluginId } from "./helpers.js";
import { recoverAtomicTargetSync, writeFileAtomically } from "./atomic-directory.js";
import { applyPluginExtensionDeclarations } from "./manifest-extensions.js";
import { enumeratePluginComponents, type PluginComponentGroup } from "./plugin-components.js";
import { listExtensionPluginRoots } from "./extension-plugins.js";
import { loadBundledOfficialPluginRootsSync } from "./official-marketplace.js";

// 市场订阅渠道已下线（spec plugin-manifest-extensions.md P16–P19）：本文件不再解析 / clone /
// 刷新任何市场来源，只保留清单读取、组件解析、存量 inline / cache 候选兼容与官方 bundled
// 分片读取。文件名沿用 marketplace.ts 以保持 import 路径稳定。

const INSTALLED_PLUGINS_FILE = "installed_plugins.json";
const ZCODE_MANIFEST_PATH = join(".zcode-plugin", "plugin.json");
const CLAUDE_MANIFEST_PATH = join(".claude-plugin", "plugin.json");
const CODEX_MANIFEST_PATH = join(".codex-plugin", "plugin.json");
const DEFAULT_VERSION = "0.0.0";
const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const UNSUPPORTED_MANIFEST_FIELDS = ["channels", "lspServers", "outputStyles", "settings"] as const;

export interface PluginMarketplaceEntry {
  name: string;
  category?: string;
  description?: string;
  version?: string;
  source?: unknown;
  // 内置 official 插件 seed 时写入的缓存目录绝对路径（source 为 "filesystem"/"sea"）。
  cachePath?: string;
  dependencies?: string[];
  strict?: boolean;
  tags?: string[];
  // listing 元数据（displayName/icon 等），从条目 raw 解析；全部可选，见 contracts PluginStoreListing。
  listing?: PluginStoreListing;
  raw: Record<string, unknown>;
}

export interface PluginMarketplaceManifest {
  name: string;
  description?: string;
  plugins: PluginMarketplaceEntry[];
  allowCrossMarketplaceDependenciesOn?: string[];
  pluginRoot?: string;
  raw: Record<string, unknown>;
}

export interface InstalledPluginRecord {
  id: string;
  name: string;
  marketplace: string;
  version: string;
  installPath: string;
  installedAt: string;
  updatedAt?: string;
  scope: "user" | "workspace";
  dependencies?: string[];
  source?: unknown;
}

interface InstalledPluginsState {
  version: 1;
  plugins: InstalledPluginRecord[];
}

export interface PluginValidationDiagnostic {
  code: PluginDiagnostic["code"];
  message: string;
  path?: string;
  pluginId?: string;
  severity: PluginDiagnostic["severity"];
}

// 组件枚举的类型定义在 plugin-components.ts；这里再导出，保持 adapter barrel 的对外契约稳定。
export type {
  PluginComponentGroup,
  PluginComponentItem,
  PluginComponentKind,
} from "./plugin-components.js";

export interface DescribeMarketplacePluginResult {
  components: PluginComponentGroup[];
  diagnostics: PluginValidationDiagnostic[];
  // 插件包内 plugin.json 的展示性回退字段（作者/主页/版本）。
  metadata?: PluginManifestDisplayMetadata;
}

export interface PluginManifestDisplayMetadata {
  author?: string;
  authorUrl?: string;
  homepage?: string;
  version?: string;
}

/**
 * 已安装记录只读 `installed_plugins.json`。市场下线后只会返回官方市场的记录（P19）：
 * 个人市场的记录与磁盘 cache 原样保留，但不再被任何列表看到。
 */
export function listInstalledPluginRecords(storageRoot: string): InstalledPluginRecord[] {
  return loadInstalledPluginsSync(storageRoot).plugins.filter((record) =>
    isOfficialMarketplaceId(record.marketplace),
  );
}

export function resolveInstalledPluginRoot(
  storageRoot: string,
  record: InstalledPluginRecord,
): string {
  const root =
    record.installPath ||
    getPluginCacheDir(storageRoot, record.marketplace, record.name, record.version);
  return recoverAtomicTargetSync(root);
}

/** 卸载存量安装记录；非官方市场的记录已不可见，按「不存在」返回 null。 */
export async function uninstallMarketplacePlugin(input: {
  pluginId: string;
  storageRoot: string;
  removeCache?: boolean;
  /** 保留 data/<plugin-id> 用户数据目录。 */
  keepData?: boolean;
}): Promise<InstalledPluginRecord | null> {
  const state = loadInstalledPluginsSync(input.storageRoot);
  const index = state.plugins.findIndex(
    (record) => record.id === input.pluginId && isOfficialMarketplaceId(record.marketplace),
  );
  if (index < 0) return null;
  const [removed] = state.plugins.splice(index, 1);
  await writeJsonFile(join(input.storageRoot, INSTALLED_PLUGINS_FILE), state);
  if (removed && input.removeCache === true) {
    await rm(removed.installPath, { force: true, recursive: true });
    // 彻底卸载：data/<plugin-id> 是持久化的 per-plugin 目录（含 materialize 的 generated-commands）。
    // 按「卸载最后一份安装时一并删除」语义，保证重装是干净的。
    if (input.keepData !== true) {
      await rm(getPluginDataDir(input.storageRoot, removed.id), { force: true, recursive: true });
    }
  }
  return removed ?? null;
}

/** 官方 bundled 分片重建出的合并目录；供官方插件页的「可恢复内置」与 listing 元数据读取。 */
export function loadMarketplaceManifestSync(
  storageRoot: string,
  marketplace: string,
): PluginMarketplaceManifest | null {
  if (!isOfficialMarketplaceId(marketplace)) return null;
  const manifestPath = join(
    storageRoot,
    "marketplaces",
    sanitizePluginId(marketplace),
    "marketplace.json",
  );
  return parseMarketplaceManifest(readJsonFileSync(manifestPath));
}

/**
 * 校验单个已落盘插件（存量官方缓存 / 扩展目录），只读、不联网。
 * 市场下线后不再接受「市场条目」语义：找不到本地根目录即报 plugin_not_found。
 */
export async function validateMarketplacePlugin(input: {
  marketplace: string;
  name: string;
  storageRoot: string;
}): Promise<PluginValidationDiagnostic[]> {
  const pluginId = `${input.name}@${input.marketplace}`;
  const rootPath = resolveLocalPluginRoot(input.storageRoot, input.marketplace, input.name);
  if (!rootPath) {
    return [
      {
        code: "plugin_not_found",
        message: `Plugin not found on disk: ${pluginId}`,
        severity: "error",
      },
    ];
  }
  return validatePluginRoot({
    marketplace: input.marketplace,
    pluginName: input.name,
    rootPath,
    storageRoot: input.storageRoot,
  });
}

/**
 * 按需枚举单个插件的组件「名称 + 描述」，供详情 UI 使用。只读本地目录，不联网：
 * 扩展插件取 `<storageRoot>/extensions/<dir>/`，其余取官方缓存 / 安装记录。
 * 组件名称与描述来自组件目录的 frontmatter 以及 manifest（hooks 事件名、mcpServers 名称、
 * 扩展声明段）。任何一类组件读取失败都降级为「能拿到多少返回多少」+ 诊断，不抛断整个详情。
 */
export async function describeMarketplacePlugin(input: {
  marketplace: string;
  name: string;
  storageRoot: string;
}): Promise<DescribeMarketplacePluginResult> {
  const diagnostics: PluginValidationDiagnostic[] = [];
  const rootPath = resolveLocalPluginRoot(input.storageRoot, input.marketplace, input.name);
  if (!rootPath) {
    diagnostics.push({
      code: "plugin_not_found",
      message: `Plugin not found on disk: ${input.name}@${input.marketplace}`,
      severity: "error",
    });
    return { components: [], diagnostics };
  }
  const read = readComponentsAtRoot({ diagnostics, marketplace: input.marketplace, rootPath });
  return {
    components: read.components,
    diagnostics,
    ...(read.metadata ? { metadata: read.metadata } : {}),
  };
}

function isExtensionMarketplace(marketplace: string): boolean {
  return marketplace === ZCODE_EXTENSION_PLUGIN_MARKETPLACE;
}

/**
 * 定位插件的本地根目录。扩展插件按清单 name 匹配扩展目录；官方插件依次看 bundled 分片、
 * 安装记录、官方 cache 目录；其它市场一律找不到（已下线）。
 */
function resolveLocalPluginRoot(
  storageRoot: string,
  marketplace: string,
  name: string,
): string | null {
  if (isExtensionMarketplace(marketplace)) {
    for (const rootPath of listExtensionPluginRoots(storageRoot)) {
      const manifest = tryReadManifestName(rootPath);
      if (manifest === name) return rootPath;
    }
    return null;
  }
  if (!isOfficialMarketplaceId(marketplace)) return null;
  const bundled = loadBundledOfficialPluginRootsSync(storageRoot) ?? [];
  for (const rootPath of bundled) {
    if (tryReadManifestName(rootPath) === name) return rootPath;
  }
  const installed = listInstalledPluginRecords(storageRoot).find((record) => record.name === name);
  if (installed) {
    const rootPath = resolveInstalledPluginRoot(storageRoot, installed);
    if (directoryExists(rootPath)) return rootPath;
  }
  const cacheDir = join(storageRoot, "cache", ZCODE_OFFICIAL_PLUGIN_MARKETPLACE, name);
  if (!directoryExists(cacheDir)) return null;
  // 优先取版本号最大的目录；bundled 分片存在时不会走到这里。
  const versions = readdirSync(cacheDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const latest = versions.at(-1);
  return latest ? join(cacheDir, latest) : null;
}


/** 读插件根目录的 manifest（失败按 null 降级 + 诊断），再交给纯枚举器列出组件名称+描述。 */
function readComponentsAtRoot(input: {
  diagnostics: PluginValidationDiagnostic[];
  marketplace: string;
  rootPath: string;
}): { components: PluginComponentGroup[]; metadata?: PluginManifestDisplayMetadata } {
  const sink = input.diagnostics as PluginDiagnostic[];
  let loadedManifest: { manifest: PluginManifest; manifestPath?: string } | null = null;
  try {
    loadedManifest = readPluginManifestFromRoot(
      input.rootPath,
      sink,
      `${tryReadManifestName(input.rootPath) ?? ""}@${input.marketplace}`,
    );
  } catch (error) {
    input.diagnostics.push({
      code: "plugin_manifest_invalid",
      message: error instanceof Error ? error.message : String(error),
      path: input.rootPath,
      severity: "error",
    });
    // manifest 解析失败不致命：仍可按默认目录约定扫描组件。
  }
  const manifest = loadedManifest?.manifest ?? null;
  const pluginId = `${manifest?.name ?? ""}@${input.marketplace}`;
  for (const diagnostic of sink) diagnostic.pluginId ??= pluginId;
  const components = enumeratePluginComponents(input.rootPath, manifest, {
    diagnostics: sink,
    ...(loadedManifest
      ? {
          loaded: {
            id: pluginId,
            manifest: loadedManifest.manifest,
            manifestPath: loadedManifest.manifestPath ?? input.rootPath,
            marketplace: input.marketplace,
            rootPath: input.rootPath,
            source: "cache" as const,
          },
        }
      : {}),
  });
  const metadata = manifest ? toManifestDisplayMetadata(manifest) : undefined;
  return { components, ...(metadata ? { metadata } : {}) };
}

/** 抽取 plugin.json 里可展示的回退字段；一个都没有时返回 undefined。 */
function toManifestDisplayMetadata(
  manifest: PluginManifest,
): PluginManifestDisplayMetadata | undefined {
  const author = normalizeAuthorValue(manifest.author);
  const homepage =
    typeof manifest.homepage === "string" && manifest.homepage.trim().length > 0
      ? manifest.homepage
      : undefined;
  const metadata: PluginManifestDisplayMetadata = {
    ...(author?.name ? { author: author.name } : {}),
    ...(author?.url ? { authorUrl: author.url } : {}),
    ...(homepage ? { homepage } : {}),
    ...(manifest.version ? { version: manifest.version } : {}),
  };
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/**
 * 校验本地插件目录（只读）：只认插件根目录，不再识别 / 校验 marketplace 目录。
 * 输入可以是目录或 manifest 文件；返回结构化诊断，不写入 storage。
 */
export async function validateLocalPluginPath(input: {
  path: string;
  storageRoot: string;
}): Promise<PluginValidationDiagnostic[]> {
  const resolved = resolve(input.path);
  if (!existsSync(resolved)) {
    return [
      {
        code: "plugin_manifest_not_found",
        message: `Path does not exist: ${resolved}`,
        path: resolved,
        severity: "error",
      },
    ];
  }
  const rootPath = statSync(resolved).isDirectory()
    ? resolved
    : resolveManifestRootFromFile(resolved);
  if (!findPluginManifestPath(rootPath)) {
    return [
      {
        code: "plugin_manifest_not_found",
        message: `Plugin manifest not found: ${rootPath}`,
        path: rootPath,
        severity: "error",
      },
    ];
  }
  // 本地目录没有 marketplace 条目：用清单自己的 name 定位，走与已落盘插件完全相同的校验。
  return validatePluginRoot({
    marketplace: ZCODE_INLINE_PLUGIN_MARKETPLACE,
    pluginName: tryReadManifestName(rootPath) ?? basename(rootPath),
    rootPath,
    storageRoot: input.storageRoot,
  });
}

/** 用户传入 manifest 文件时，回推对应的插件根目录。 */
function resolveManifestRootFromFile(filePath: string): string {
  const dir = dirname(filePath);
  const dirName = basename(dir);
  return dirName.startsWith(".") && dirName.endsWith("-plugin") ? dirname(dir) : dir;
}

/**
 * 读插件根目录的清单：name 必须合法；扩展声明段与发现管线同一规则校验并写回
 * （声明段诊断带 pluginId，追加到 diagnostics）。
 */
function readPluginManifestFromRoot(
  rootPath: string,
  diagnostics: PluginDiagnostic[],
  pluginId?: string,
): { manifest: PluginManifest; manifestPath: string } | null {
  const manifestPath = findPluginManifestPath(rootPath);
  if (!manifestPath) return null;
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  if (!isRecord(parsed)) throw new Error("Plugin manifest must be a JSON object");
  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  if (!PLUGIN_NAME_PATTERN.test(name)) throw new Error(`Invalid plugin name: ${name}`);
  const manifest: PluginManifest = {
    ...parsed,
    name,
    version: typeof parsed.version === "string" ? parsed.version : DEFAULT_VERSION,
  };
  applyPluginExtensionDeclarations(manifest, {
    diagnostics,
    manifest: manifest as unknown as Record<string, unknown>,
    manifestPath,
    ...(pluginId ? { pluginId } : {}),
    rootPath,
  });
  return { manifest, manifestPath };
}

function tryReadManifestName(rootPath: string): string | undefined {
  try {
    return readPluginManifestFromRoot(rootPath, [])?.manifest.name;
  } catch {
    return undefined;
  }
}

function validatePluginRoot(input: {
  marketplace: string;
  pluginName: string;
  rootPath: string;
  storageRoot: string;
}): PluginValidationDiagnostic[] {
  const diagnostics: PluginValidationDiagnostic[] = [];
  const pluginId = `${input.pluginName}@${input.marketplace}`;
  let loadedManifest: { manifest: PluginManifest; manifestPath: string } | null = null;
  try {
    // describe / validate 同样走声明段校验（与发现管线同一函数）。
    loadedManifest = readPluginManifestFromRoot(
      input.rootPath,
      diagnostics as PluginDiagnostic[],
      pluginId,
    );
  } catch (error) {
    diagnostics.push({
      code: "plugin_manifest_invalid",
      message: error instanceof Error ? error.message : String(error),
      path: input.rootPath,
      pluginId,
      severity: "error",
    });
    return diagnostics;
  }
  if (!loadedManifest) {
    diagnostics.push({
      code: "plugin_manifest_not_found",
      message: `Plugin manifest not found: ${pluginId}`,
      path: input.rootPath,
      pluginId,
      severity: "error",
    });
    return diagnostics;
  }
  // 诊断里的声明段问题在 readPluginManifestFromRoot 里没有 pluginId，这里补齐归属。
  for (const diagnostic of diagnostics) {
    if (diagnostic.pluginId === undefined) diagnostic.pluginId = pluginId;
  }
  pushManifestCompatibilityDiagnostics({
    diagnostics,
    manifest: loadedManifest.manifest,
    manifestPath: loadedManifest.manifestPath,
    pluginId,
  });
  pushMcpValidationDiagnostics({
    diagnostics,
    manifest: loadedManifest.manifest,
    manifestPath: loadedManifest.manifestPath,
    marketplace: input.marketplace,
    pluginId,
    rootPath: input.rootPath,
    storageRoot: input.storageRoot,
  });
  return diagnostics;
}

function pushManifestCompatibilityDiagnostics(input: {
  diagnostics: PluginValidationDiagnostic[];
  manifest: PluginManifest;
  manifestPath: string;
  pluginId: string;
}): void {
  for (const key of UNSUPPORTED_MANIFEST_FIELDS) {
    if (key in input.manifest) {
      input.diagnostics.push({
        code: "plugin_unsupported_component",
        message: `Plugin component is diagnostic-only in this Don’t-think runtime: ${key}`,
        path: input.manifestPath,
        pluginId: input.pluginId,
        severity: "warning",
      });
    }
  }
  for (const [key, option] of Object.entries(input.manifest.userConfig ?? {})) {
    if (option.required === true && option.default === undefined) {
      input.diagnostics.push({
        code: "plugin_variable_missing",
        message: `Required plugin userConfig has no default and must be configured: ${key}`,
        path: input.manifestPath,
        pluginId: input.pluginId,
        severity: "warning",
      });
    }
  }
  if (containsMcpBundleSource(input.manifest.mcpServers)) {
    input.diagnostics.push({
      code: "plugin_marketplace_source_unsupported",
      message: "MCPB/DXT plugin bundles are recognized but not supported in this runtime",
      path: input.manifestPath,
      pluginId: input.pluginId,
      severity: "warning",
    });
  }
}

function pushMcpValidationDiagnostics(input: {
  diagnostics: PluginValidationDiagnostic[];
  manifest: PluginManifest;
  manifestPath: string;
  marketplace: string;
  pluginId: string;
  rootPath: string;
  storageRoot: string;
}): void {
  const diagnostics = input.diagnostics as PluginDiagnostic[];
  const loaded = {
    id: input.pluginId,
    manifest: input.manifest,
    manifestPath: input.manifestPath,
    marketplace: input.marketplace,
    rootPath: input.rootPath,
    source: "cache" as const,
  };
  const definitions = loadPluginMcpServerDefinitions({ diagnostics, loaded });
  resolvePluginMcpServers({
    dataPath: join(input.storageRoot, "data", sanitizePluginId(input.pluginId)),
    definitions,
    diagnostics,
    env: {},
    loaded,
    options: {},
    workingDirectory: process.cwd(),
  });
}

function containsMcpBundleSource(value: unknown): boolean {
  if (typeof value === "string") return value.endsWith(".mcpb") || value.endsWith(".dxt");
  if (Array.isArray(value)) return value.some(containsMcpBundleSource);
  return false;
}

function loadInstalledPluginsSync(storageRoot: string): InstalledPluginsState {
  return normalizeInstalledPluginsState(readJsonFileSync(join(storageRoot, INSTALLED_PLUGINS_FILE)));
}

function normalizeInstalledPluginsState(value: unknown): InstalledPluginsState {
  if (!isRecord(value)) return { version: 1, plugins: [] };
  const rawPlugins = value.plugins;
  if (isRecord(rawPlugins)) {
    return {
      version: 1,
      plugins: Object.entries(rawPlugins).flatMap(([pluginId, entry]) =>
        normalizeInstalledPluginRecordFromMap(pluginId, entry),
      ),
    };
  }
  const plugins = Array.isArray(rawPlugins) ? rawPlugins : [];
  return { version: 1, plugins: plugins.filter(isInstalledPluginRecord) };
}

function normalizeInstalledPluginRecordFromMap(
  pluginId: string,
  entry: unknown,
): InstalledPluginRecord[] {
  const entries = Array.isArray(entry) ? entry : [entry];
  return entries.flatMap((item): InstalledPluginRecord[] => {
    if (!isRecord(item)) return [];
    const installPath = typeof item.installPath === "string" ? item.installPath : "";
    if (!installPath) return [];
    let parsed: { marketplace: string; name: string };
    try {
      parsed = parsePluginId(pluginId);
    } catch {
      return [];
    }
    const scope = item.scope === "project" || item.scope === "local" ? "workspace" : "user";
    return [
      {
        id: pluginId,
        name: parsed.name,
        marketplace: parsed.marketplace,
        version: typeof item.version === "string" ? item.version : DEFAULT_VERSION,
        installPath,
        installedAt:
          typeof item.installedAt === "string" ? item.installedAt : new Date(0).toISOString(),
        ...(typeof item.lastUpdated === "string" ? { updatedAt: item.lastUpdated } : {}),
        scope,
      },
    ];
  });
}

function parseMarketplaceManifest(value: unknown): PluginMarketplaceManifest | null {
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (name !== ZCODE_OFFICIAL_PLUGIN_MARKETPLACE) return null;
  const rawPlugins = value.plugins;
  const entries: Array<Record<string, unknown>> = Array.isArray(rawPlugins)
    ? rawPlugins.filter(isRecord)
    : isRecord(rawPlugins)
      ? Object.entries(rawPlugins).map(([pluginName, plugin]) =>
          isRecord(plugin) ? { name: pluginName, ...plugin } : { name: pluginName },
        )
      : [];
  return {
    name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    plugins: entries.map((entry) => normalizeMarketplaceEntry(entry)),
    ...(Array.isArray(value.allowCrossMarketplaceDependenciesOn)
      ? {
          allowCrossMarketplaceDependenciesOn: value.allowCrossMarketplaceDependenciesOn.filter(
            (item): item is string => typeof item === "string",
          ),
        }
      : {}),
    ...(typeof value.pluginRoot === "string" ? { pluginRoot: value.pluginRoot } : {}),
    raw: value,
  };
}

function normalizeMarketplaceEntry(entry: Record<string, unknown>): PluginMarketplaceEntry {
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  const dependencies = Array.isArray(entry.dependencies)
    ? entry.dependencies.map(normalizeDependencyRef).filter((item): item is string => item !== null)
    : undefined;
  const tags = Array.isArray(entry.tags)
    ? entry.tags.filter((item): item is string => typeof item === "string")
    : undefined;
  const listing = parseEntryStoreListing(entry);
  return {
    name,
    ...(typeof entry.category === "string" ? { category: entry.category } : {}),
    ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    ...(typeof entry.version === "string" ? { version: entry.version } : {}),
    ...(entry.source !== undefined ? { source: entry.source } : {}),
    ...(typeof entry.cachePath === "string" ? { cachePath: entry.cachePath } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(typeof entry.strict === "boolean" ? { strict: entry.strict } : {}),
    ...(tags ? { tags } : {}),
    ...(listing ? { listing } : {}),
    raw: entry,
  };
}

/**
 * 从目录条目解析可选的 listing 展示信息。兼容字符串或对象形式的 author、i18n map 和多值字段；
 * 解析不到有效内容时返回 undefined，避免给每个条目挂空对象。
 */
export function parseEntryStoreListing(
  entry: Record<string, unknown>,
): PluginStoreListing | undefined {
  const readString = (key: string): string | undefined => {
    const value = entry[key];
    return typeof value === "string" && value.trim().length > 0 ? value : undefined;
  };
  const readStringMap = (key: string): Record<string, string> | undefined => {
    const value = entry[key];
    if (!isRecord(value)) return undefined;
    const map: Record<string, string> = {};
    for (const [locale, text] of Object.entries(value)) {
      if (typeof text === "string") map[locale] = text;
    }
    return Object.keys(map).length > 0 ? map : undefined;
  };
  const readStringListMap = (key: string): Record<string, string[]> | undefined => {
    const value = entry[key];
    if (!isRecord(value)) return undefined;
    const map: Record<string, string[]> = {};
    for (const [locale, list] of Object.entries(value)) {
      if (!Array.isArray(list)) continue;
      const items = list.filter((item): item is string => typeof item === "string");
      if (items.length > 0) map[locale] = items;
    }
    return Object.keys(map).length > 0 ? map : undefined;
  };

  const listing: PluginStoreListing = {};
  const displayName = readString("displayName");
  if (displayName) listing.displayName = displayName;
  const displayNameI18n = readStringMap("displayName_i18n");
  if (displayNameI18n) listing.displayNameI18n = displayNameI18n;
  const descriptionI18n = readStringMap("description_i18n");
  if (descriptionI18n) listing.descriptionI18n = descriptionI18n;
  for (const key of [
    "icon",
    "category",
    "homepage",
    "privacyPolicy",
    "termsOfService",
    "heroImage",
  ] as const) {
    const value = readString(key);
    if (value) listing[key] = value;
  }
  const author = normalizeAuthorValue(entry.author);
  if (author?.name) listing.author = author.name;
  if (author?.url) listing.authorUrl = author.url;
  const examplePrompts = Array.isArray(entry.examplePrompts)
    ? entry.examplePrompts.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  if (examplePrompts && examplePrompts.length > 0) listing.examplePrompts = examplePrompts;
  const examplePromptsI18n = readStringListMap("examplePrompts_i18n");
  if (examplePromptsI18n) listing.examplePromptsI18n = examplePromptsI18n;
  if (entry.requiresPaidPlan === true) listing.requiresPaidPlan = true;
  return Object.keys(listing).length > 0 ? listing : undefined;
}

/** author 字段兼容 string 与 {name,url}（plugin.json 与目录条目共用此规则）。 */
export function normalizeAuthorValue(value: unknown): { name?: string; url?: string } | undefined {
  if (typeof value === "string") {
    const name = value.trim();
    return name.length > 0 ? { name } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const url = typeof value.url === "string" ? value.url.trim() : "";
  if (!name && !url) return undefined;
  return {
    ...(name ? { name } : {}),
    ...(url ? { url } : {}),
  };
}

function normalizeDependencyRef(value: unknown): string | null {
  if (typeof value === "string") return value.replace(/@\^[^@]*$/u, "");
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name) return null;
  const marketplace = typeof value.marketplace === "string" ? value.marketplace.trim() : "";
  return marketplace ? `${name}@${marketplace}` : name;
}

function findPluginManifestPath(rootPath: string): string | null {
  for (const candidate of [ZCODE_MANIFEST_PATH, CLAUDE_MANIFEST_PATH, CODEX_MANIFEST_PATH]) {
    const path = join(rootPath, candidate);
    if (fileExists(path)) return path;
  }
  return null;
}

function isInstalledPluginRecord(value: unknown): value is InstalledPluginRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.marketplace === "string" &&
    typeof value.version === "string" &&
    typeof value.installPath === "string" &&
    typeof value.installedAt === "string" &&
    (value.scope === "user" || value.scope === "workspace")
  );
}

function parsePluginId(pluginId: string): { marketplace: string; name: string } {
  const at = pluginId.lastIndexOf("@");
  if (at <= 0 || at === pluginId.length - 1) {
    throw new Error(`Plugin id must use <name>@<marketplace>: ${pluginId}`);
  }
  return { name: pluginId.slice(0, at), marketplace: pluginId.slice(at + 1) };
}

function readJsonFileSync(path: string): unknown {
  try {
    return JSON.parse(readFileSync(recoverAtomicTargetSync(path), "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await writeFileAtomically(path, `${JSON.stringify(value, null, 2)}\n`);
}

function getPluginCacheDir(
  storageRoot: string,
  marketplace: string,
  name: string,
  version: string,
): string {
  return join(
    storageRoot,
    "cache",
    sanitizePluginId(marketplace),
    sanitizePluginId(name),
    sanitizePluginId(version),
  );
}

export function getPluginDataDir(storageRoot: string, pluginId: string): string {
  // 与 NodePluginAdapter.discoverPluginsSync 的 dataPath 解析保持一致：<storageRoot>/data/<sanitized-id>。
  return join(storageRoot, "data", sanitizePluginId(pluginId));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
