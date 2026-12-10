import {
  zcodePluginsConfigureParamsSchema,
  zcodePluginsResetConfigParamsSchema,
  zcodePluginsOverviewParamsSchema,
  zcodePluginsListParamsSchema,
  zcodePluginsSetEnabledParamsSchema,
  zcodePluginsInstallParamsSchema,
  zcodePluginsUpgradeParamsSchema,
  zcodePluginsReconcileParamsSchema,
  zcodePluginsUninstallParamsSchema,
  zcodePluginsValidateParamsSchema,
  zcodePluginsDescribeParamsSchema,
  zcodePluginsPanelAssetGetParamsSchema,
  zcodePluginsPanelAssetGetResultSchema,
  zcodePluginsPanelDataGetParamsSchema,
  zcodePluginsPanelDataGetResultSchema,
  zcodePluginsPanelDataSetParamsSchema,
  zcodePluginsPanelDataSetResultSchema,
  zcodePluginsRestoreBuiltinParamsSchema,
  resolvePanelAssetMime,
  PLUGIN_PANEL_ASSET_MAX_BYTES,
  PLUGIN_PANEL_DATA_MAX_BYTES,
  type ZCodeAvailablePluginSummary,
  type ZCodeInstalledPluginSummary,
  type ZCodePluginComponentGroup,
  type ZCodePluginDiagnostic,
  type ZCodePluginInfo,
  type ZCodePluginsConfigureResult,
  type ZCodePluginsDescribeResult,
  type ZCodePluginsInstallResult,
  type ZCodePluginsReconcileResult,
  type ZCodePluginsListResult,
  type ZCodePluginsOverviewResult,
  type ZCodePluginsPanelAssetGetResult,
  type ZCodePluginsPanelDataGetResult,
  type ZCodePluginsPanelDataSetResult,
  type ZCodePluginsRestoreBuiltinResult,
  type ZCodePluginsSetEnabledResult,
  type ZCodePluginsUninstallResult,
  type ZCodePluginsValidateResult,
} from "@zcode/shared";
import type { PluginDiagnostic, PluginMetadata } from "@zcode/contracts";
import {
  configureZCodePlugin,
  describeZCodePlugin,
  getZCodePluginsOverview,
  resolveZCodePlugins,
  resetZCodePluginConfig,
  restoreBuiltinPlugin as restoreBuiltinPluginCore,
  setZCodePluginEnabled,
  uninstallZCodeMarketplacePlugin,
  validateZCodePlugin,
} from "../plugins.js";
import {
  discoverNodePluginsSync,
  installExtensionPluginRoot,
  listInstalledPluginRecords,
  loadExtensionToolRuntime,
  resolveInside,
  upgradeExtensionPluginRoot,
} from "@zcode/adapters/plugins";
import { resolve as resolvePathNative, join, sep } from "node:path";
import { statSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { withPluginStorageLock } from "../lib/plugin-storage-lock.js";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import { getPluginDataDir } from "@zcode/adapters/plugins";
import { resolveOfficialPluginHostMcpServerNames } from "../app/official-plugin-definitions.js";
import { createConfig, resolvePath, type ConfigResult } from "@zcode/adapters/config";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

// 把 CLI 的 PluginMetadata 投影成协议可序列化的 ZCodePluginInfo (只保留 UI 需要的字段)。
function toPluginInfo(plugin: PluginMetadata, configResult?: ConfigResult): ZCodePluginInfo {
  const hostMcpServerNames = resolveOfficialPluginHostMcpServerNames(plugin.id);
  const configuredOptions = Object.fromEntries(
    Object.entries(plugin.configuredOptions ?? {}).filter(
      ([key]) => plugin.userConfig?.[key]?.sensitive !== true,
    ),
  );
  const enabledSource = configResult?.sources.plugins.enabled[plugin.id];
  const optionSources = configResult?.sources.plugins.options[plugin.id];
  const rootSource =
    plugin.source === "inline" && configResult
      ? resolveInlinePluginRootSource(plugin.rootPath, configResult)
      : undefined;
  return {
    id: plugin.id,
    name: plugin.name,
    ...(plugin.description !== undefined ? { description: plugin.description } : {}),
    ...(plugin.version !== undefined ? { version: plugin.version } : {}),
    enabled: plugin.enabled,
    source: plugin.source,
    marketplace: plugin.marketplace,
    // manifest 的作者/主页回退字段（商店 listing 优先）。
    ...(plugin.author !== undefined ? { author: plugin.author } : {}),
    ...(plugin.authorUrl !== undefined ? { authorUrl: plugin.authorUrl } : {}),
    ...(plugin.homepage !== undefined ? { homepage: plugin.homepage } : {}),
    skillCount: plugin.skillCount,
    skillRootCount: plugin.skillRootCount,
    commandRootCount: plugin.commandRootCount,
    // 权威组件清单随 list 下发，名称+描述由 loader 枚举（与启用态无关），供详情 UI 直接展示。
    components: plugin.components.map((group) => ({
      kind: group.kind,
      items: group.items.map((item) => ({
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
      })),
    })),
    declaredMcpServerNames: plugin.declaredMcpServerNames,
    mcpServerNames: plugin.mcpServerNames,
    ...(hostMcpServerNames.length > 0 ? { hostMcpServerNames } : {}),
    // 区块 3：ui 声明段投影随 list 下发；沙箱挂载与桥能力裁决在 UI 宿主（spec U3-14）。
    ...(plugin.ui
      ? {
          ui: {
            panels: plugin.ui.panels.map((panel) => ({
              id: panel.id,
              title: panel.title,
              location: panel.location,
              entry: panel.entry,
              ...(panel.icon !== undefined ? { icon: panel.icon } : {}),
              ...(panel.menuEmptyLabel !== undefined
                ? { menuEmptyLabel: panel.menuEmptyLabel }
                : {}),
              ...(panel.menuEmptyLabelI18n
                ? { menuEmptyLabelI18n: panel.menuEmptyLabelI18n }
                : {}),
              ...(panel.scope !== undefined ? { scope: panel.scope } : {}),
              ...(panel.layout !== undefined ? { layout: panel.layout } : {}),
              ...(panel.appearance !== undefined ? { appearance: panel.appearance } : {}),
              ...(panel.kind !== undefined ? { kind: panel.kind } : {}),
              ...(panel.titleI18n ? { titleI18n: panel.titleI18n } : {}),
              ...(panel.permissions ? { permissions: [...panel.permissions] } : {}),
            })),
            ...(plugin.ui.logo ? { logo: plugin.ui.logo } : {}),
          },
        }
      : {}),
    hookDetails: plugin.hookDetails,
    rootPath: plugin.rootPath,
    ...(plugin.userConfig ? { userConfig: plugin.userConfig } : {}),
    ...(Object.keys(configuredOptions).length > 0 ? { configuredOptions } : {}),
    ...(rootSource ? { rootSource } : {}),
    ...(enabledSource ? { enabledSource } : {}),
    ...(optionSources && Object.keys(optionSources).length > 0 ? { optionSources } : {}),
  };
}

function resolveInlinePluginRootSource(
  pluginRootPath: string,
  configResult: ConfigResult,
): "user" | "workspace" | undefined {
  const resolvedPluginRoot = normalizePluginRootForComparison(pluginRootPath);
  // Workspace 优先：同一路径同时出现在两层配置时，项目声明是更高优先级的归属证据。
  if (
    configResult.sources.plugins.dirs.workspace.some(
      (rootPath) => normalizePluginRootForComparison(rootPath) === resolvedPluginRoot,
    )
  ) {
    return "workspace";
  }
  if (
    configResult.sources.plugins.dirs.user.some(
      (rootPath) => normalizePluginRootForComparison(rootPath) === resolvedPluginRoot,
    )
  ) {
    return "user";
  }
  return undefined;
}

function createPluginConfigView(
  context: ZCodeProtocolAgentServerContext,
  workspacePath: string,
  configScope: "user" | "workspace" | undefined,
): ConfigResult {
  // Settings 的 User 与 Workspace 现在是同一批 Host Plugin 的两个配置视图。
  // User 视图若继续加载 project config，会把 Workspace override 投影成 User 当前值；
  // 不传 workingDirectory 可保留 User/default 层，同时仍由调用方的 workspacePath 决定
  // package storage 和相对执行上下文。
  return createConfig({
    env: context.deps?.env,
    ...(configScope === "user" ? {} : { workingDirectory: workspacePath }),
  });
}

function createMissingConfiguredPluginInfos(
  configResult: ConfigResult,
  discoveredPluginIds: ReadonlySet<string>,
): ZCodePluginInfo[] {
  const configuredPluginIds = new Set([
    ...Object.keys(configResult.config.plugins.enabledPlugins),
    ...Object.keys(configResult.config.plugins.options),
  ]);
  return [...configuredPluginIds].flatMap((pluginId) => {
    if (discoveredPluginIds.has(pluginId)) return [];
    const separatorIndex = pluginId.lastIndexOf("@");
    if (separatorIndex <= 0 || separatorIndex === pluginId.length - 1) {
      return [];
    }
    const enabledSource = configResult.sources.plugins.enabled[pluginId];
    const optionSources = configResult.sources.plugins.options[pluginId];
    return [
      {
        id: pluginId,
        name: pluginId.slice(0, separatorIndex),
        enabled: configResult.config.plugins.enabledPlugins[pluginId] ?? false,
        source: "missing",
        marketplace: pluginId.slice(separatorIndex + 1),
        skillCount: 0,
        skillRootCount: 0,
        commandRootCount: 0,
        components: [],
        declaredMcpServerNames: [],
        mcpServerNames: [],
        rootPath: "",
        packageStatus: "missing",
        ...(enabledSource ? { enabledSource } : {}),
        ...(optionSources && Object.keys(optionSources).length > 0 ? { optionSources } : {}),
      },
    ];
  });
}

function normalizePluginRootForComparison(
  rootPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolvedRoot = resolvePath(rootPath);
  // Windows 路径不区分大小写，且配置与 loader 可能分别返回正斜杠和反斜杠。
  // 若直接做字符串比较，会把同一个 Workspace plugins.dirs 根误判为无归属。
  return platform === "win32" ? resolvedRoot.replaceAll("\\", "/").toLowerCase() : resolvedRoot;
}

function toPluginDiagnostic(diagnostic: PluginDiagnostic): ZCodePluginDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    severity: diagnostic.severity,
    ...(diagnostic.pluginId !== undefined ? { pluginId: diagnostic.pluginId } : {}),
  };
}

export async function listPlugins(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsListResult> {
  const params = parseParams(zcodePluginsListParamsSchema, rawParams);
  const configResult = createPluginConfigView(
    context,
    params.workspace.workspacePath,
    params.configScope,
  );
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  const plugins = outcome.plugins.map((plugin) => toPluginInfo(plugin, configResult));
  return {
    plugins: [
      ...plugins,
      ...createMissingConfiguredPluginInfos(
        configResult,
        new Set(plugins.map((plugin) => plugin.id)),
      ),
    ],
    diagnostics: outcome.diagnostics.map(toPluginDiagnostic),
  };
}

export async function setPluginEnabled(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsSetEnabledResult> {
  const params = parseParams(zcodePluginsSetEnabledParamsSchema, rawParams);
  abortSignal?.throwIfAborted();
  await pruneOrphanExtensionPluginDataOnce(params.workspace.workspacePath, context.logger);
  const result = await setZCodePluginEnabled({
    enabled: params.enabled,
    logger: context.logger,
    plugin: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  // 启用配置写入当前不可回滚；若取消在 IO 期间到达，只阻断后续响应和 UI 写入。
  abortSignal?.throwIfAborted();
  return {
    plugin: {
      ...toPluginInfo(result.plugin),
      enabledSource: params.scope ?? "user",
    },
    enabled: result.enabled,
  };
}

export async function installPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsInstallResult> {
  const params = parseParams(zcodePluginsInstallParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  return await withPluginStorageLock(pluginStorageRoot, async () => {
    await pruneOrphanExtensionPluginData(pluginStorageRoot, context.logger);
    const sourcePath = resolvePathNative(params.sourcePath);
    const sourcePlugin = validateExtensionSourceDir(
      sourcePath,
      pluginStorageRoot,
      params.workspace.workspacePath,
    );
    if (!sourcePlugin.outcome) {
      return { diagnostics: sourcePlugin.diagnostics };
    }
    // P29：冲突与复制裁决在 adapters 单点（目标已存在 / IO 失败抛错，半成品即清理）。
    await installExtensionPluginRoot({
      sourcePath,
      storageRoot: pluginStorageRoot,
      name: sourcePlugin.outcome.name,
    });
    return await projectInstalledExtension(
      context,
      params.workspace.workspacePath,
      pluginStorageRoot,
      sourcePlugin.outcome.name,
      sourcePlugin.diagnostics,
    );
  });
}

/**
 * 区块 4 L6：目录升级 = 用新源目录原子替换 `extensions/<name>/`。源目录与安装同一校验管线；
 * 清单 name 必须等于目标插件名（升级不是换插件）；目标未安装由 adapters 拒绝。
 * `enabledPlugins` 与 `dataPath` 不动。
 */
export async function upgradePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsInstallResult> {
  const params = parseParams(zcodePluginsUpgradeParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  return await withPluginStorageLock(pluginStorageRoot, async () => {
    await pruneOrphanExtensionPluginData(pluginStorageRoot, context.logger);
    const sourcePath = resolvePathNative(params.sourcePath);
    const sourcePlugin = validateExtensionSourceDir(
      sourcePath,
      pluginStorageRoot,
      params.workspace.workspacePath,
    );
    if (!sourcePlugin.outcome) {
      return { diagnostics: sourcePlugin.diagnostics };
    }
    const expectedPluginId = `${sourcePlugin.outcome.name}@extension`;
    if (expectedPluginId !== params.pluginId) {
      throw new Error(
        `Extension plugin upgrade source name mismatch: ${sourcePlugin.outcome.name} does not match ${params.pluginId}`,
      );
    }
    await upgradeExtensionPluginRoot({
      sourcePath,
      storageRoot: pluginStorageRoot,
      name: sourcePlugin.outcome.name,
    });
    return await projectInstalledExtension(
      context,
      params.workspace.workspacePath,
      pluginStorageRoot,
      sourcePlugin.outcome.name,
      sourcePlugin.diagnostics,
    );
  });
}

/**
 * 区块 4 热应用（spec bootstrap/specs/plugin-lifecycle.md L1）：重跑发现与工具 loader，
 * 对本 server 内全部会话 reconcile 扩展工具。扩展插件是 user 级，与工作区无关，不做过滤。
 * 插件管理跑在独立管理进程（那里没有会话），所以真正的热应用由 services 把本请求扇出到
 * 各活跃会话进程；两处走同一函数，无分叉。
 */
export async function reconcilePlugins(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsReconcileResult> {
  const params = parseParams(zcodePluginsReconcileParamsSchema, rawParams);
  const workingDirectory = params.workspace.workspacePath;
  const configResult = createPluginConfigView(context, workingDirectory, undefined);
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory,
  });
  const runtime = await loadExtensionToolRuntime({ plugins: outcome.plugins, logger: context.logger });
  let appliedSessions = 0;
  for (const record of context.sessions.values()) {
    record.app.runtime.reconcileExtensionTools(runtime.port);
    appliedSessions += 1;
  }
  return { appliedSessions };
}

/**
 * 区块 4 L12：孤儿数据清理——`plugins/data/<name>@extension` 存在而 `extensions/<name>` 已不存在
 * 时删除该数据目录。只碰 `@extension` 命名空间（`@inline` 数据属于 plugins.dirs 配置的插件，
 * 可能被重新配置回来）。每次启停 / 安装 / 升级都跑（开销 = 一次 readdir）；调用方已持有
 * withPluginStorageLock。
 */
async function pruneOrphanExtensionPluginData(
  storageRoot: string,
  logger?: ZCodeProtocolAgentServerContext["logger"],
): Promise<void> {
  const dataRoot = join(storageRoot, "data");
  let entries: string[];
  try {
    entries = await readdir(dataRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.endsWith("@extension")) continue;
    const name = entry.slice(0, -"@extension".length);
    // 升级中途的 .old-<uuid> 旧目录不算「已不存在」：升级事务持有同一把锁，这里不会撞上。
    if (directoryExists(join(storageRoot, "extensions", name))) continue;
    await rm(join(dataRoot, entry), { force: true, recursive: true });
    logger?.info("Pruned orphan extension plugin data", { pluginId: entry });
  }
}

/** setEnabled 不在存储锁内，单独走一次带锁的一次性清理。 */
async function pruneOrphanExtensionPluginDataOnce(
  workingDirectory: string,
  logger?: ZCodeProtocolAgentServerContext["logger"],
): Promise<void> {
  const storageRoot = resolvePluginStorageRoot(workingDirectory);
  await withPluginStorageLock(storageRoot, () =>
    pruneOrphanExtensionPluginData(storageRoot, logger),
  );
}

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** 与发现同一管线校验源目录（spec G 节 P28）：把 sourcePath 当 inline 目录跑一次完整发现。 */
function validateExtensionSourceDir(
  sourcePath: string,
  pluginStorageRoot: string,
  workingDirectory: string,
): { outcome: { name: string } | null; diagnostics: ZCodePluginsInstallResult["diagnostics"] } {
  const outcome = discoverNodePluginsSync({
    config: {
      dirs: [sourcePath],
      enabled: true,
      enabledPlugins: {},
      extraKnownMarketplaces: {},
      options: {},
      suppressedBuiltins: [],
    },
    storageRoot: pluginStorageRoot,
    workingDirectory,
  });
  const sourcePlugin = outcome.plugins.find(
    (plugin) => plugin.source === "inline" && plugin.rootPath === sourcePath,
  );
  // 清单缺失 / 非法（name 取不到）时这里为空：拒绝，诊断原样返回（P29，不抛协议错）。
  if (!sourcePlugin) {
    return { outcome: null, diagnostics: outcome.diagnostics.map(toPluginDiagnostic) };
  }
  return {
    outcome: { name: sourcePlugin.name },
    diagnostics: outcome.diagnostics
      .filter((diagnostic) => diagnostic.severity === "warning")
      .map(toPluginDiagnostic),
  };
}

/** 重跑完整发现，按清单 name 取安装 / 升级后的投影（source=extension）。 */
async function projectInstalledExtension(
  context: ZCodeProtocolAgentServerContext,
  workingDirectory: string,
  pluginStorageRoot: string,
  name: string,
  diagnostics: ZCodePluginsInstallResult["diagnostics"],
): Promise<ZCodePluginsInstallResult> {
    const configResult = createPluginConfigView(context, workingDirectory, undefined);
    const installedOutcome = resolveZCodePlugins({
      configResult,
      logger: context.logger,
      workingDirectory,
    });
    const installed = installedOutcome.plugins.find(
      (plugin) => plugin.id === `${name}@extension`,
    );
    if (!installed) {
      throw new Error(`Extension plugin installed but not discovered: ${name}`);
    }
    return {
      plugin: toPluginInfo(installed, configResult),
      diagnostics,
    };
}

export async function getPluginsOverview(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsOverviewResult> {
  const params = parseParams(zcodePluginsOverviewParamsSchema, rawParams);
  const overview = getZCodePluginsOverview({
    configResult: createPluginConfigView(
      context,
      params.workspace.workspacePath,
      params.configScope,
    ),
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    installedPlugins: overview.installedPlugins.map(toInstalledPluginSummary),
    restorableBuiltins: overview.restorableBuiltins.map(toRestorableBuiltinSummary),
    diagnostics: overview.diagnostics.map(toPluginDiagnostic),
    capability: { supported: true },
  };
}

export async function uninstallPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsUninstallResult> {
  const params = parseParams(zcodePluginsUninstallParamsSchema, rawParams);
  const removed = await uninstallZCodeMarketplacePlugin({
    logger: context.logger,
    marketplace: params.marketplace,
    pluginId: params.pluginId,
    pluginName: params.pluginName,
    removeCache: params.removeCache,
    workingDirectory: params.workspace.workspacePath,
  });
  // 区块 4 L11：扩展插件卸载即删 dataPath（没有安装记录，残留数据不可能再被读到）；
  // 官方 / 存量插件的 data 清理在 uninstallZCodeMarketplacePlugin 内已按同一语义处理。
  if (removed?.id.endsWith("@extension")) {
    const storageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
    await rm(getPluginDataDir(storageRoot, removed.id), { force: true, recursive: true });
  }
  return {
    ...(removed ? { removedPlugin: toInstalledPluginSummary(removed) } : {}),
    diagnostics: [],
  };
}

export async function restoreBuiltinPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsRestoreBuiltinResult> {
  const params = parseParams(zcodePluginsRestoreBuiltinParamsSchema, rawParams);
  await restoreBuiltinPluginCore({
    logger: context.logger,
    pluginId: params.pluginId,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function configurePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsConfigureResult> {
  const params = parseParams(zcodePluginsConfigureParamsSchema, rawParams);
  await configureZCodePlugin({
    clearOptionKeys: params.clearOptionKeys,
    dryRun: params.dryRun,
    logger: context.logger,
    options: params.options,
    pluginId: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function resetPluginConfig(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsConfigureResult> {
  const params = parseParams(zcodePluginsResetConfigParamsSchema, rawParams);
  await resetZCodePluginConfig({
    logger: context.logger,
    pluginId: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function validatePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsValidateResult> {
  const params = parseParams(zcodePluginsValidateParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const diagnostics = await withPluginStorageLock(pluginStorageRoot, async () =>
    validateZCodePlugin({
      logger: context.logger,
      marketplace: params.marketplace,
      pluginName: params.pluginName,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  // 区块 1 只有声明语义：tools / ui 在运行时接入前按「仅诊断展示」归类。
  return {
    ok: diagnostics.every((diagnostic) => diagnostic.severity !== "error"),
    diagnostics: diagnostics.map(toPluginDiagnostic),
    compatibility: {
      runnable: ["skills", "commands", "hooks", "mcpServers", "userConfig"],
      diagnosticOnly: ["agents", "lspServers", "outputStyles", "channels", "settings", "tools", "ui"],
      unsupported: ["mcpb", "dxt", "npm", "hostPattern", "pathPattern"],
    },
  };
}

export async function describePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsDescribeResult> {
  const params = parseParams(zcodePluginsDescribeParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const result = await withPluginStorageLock(pluginStorageRoot, async () =>
    describeZCodePlugin({
      logger: context.logger,
      marketplace: params.marketplace,
      pluginName: params.pluginName,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  const components: ZCodePluginComponentGroup[] = result.components.map((group) => ({
    kind: group.kind,
    items: group.items.map((item) => ({
      name: item.name,
      ...(item.description ? { description: item.description } : {}),
    })),
  }));
  const diagnostics = result.diagnostics.map(toPluginDiagnostic);
  return {
    components,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
    ...(result.metadata ? { metadata: result.metadata } : {}),
  };
}

function toInstalledPluginSummary(input: {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  enabled: boolean;
  scope: "user" | "workspace";
  installPath?: string;
  installedAt?: string;
  componentTypes?: string[];
  hookDetails?: ZCodeInstalledPluginSummary["hookDetails"];
  listing?: ZCodeInstalledPluginSummary["listing"];
}): ZCodeInstalledPluginSummary {
  return {
    id: input.id,
    name: input.name,
    marketplace: input.marketplace,
    ...(input.description ? { description: input.description } : {}),
    ...(input.version ? { version: input.version } : {}),
    enabled: input.enabled,
    scope: input.scope,
    ...(input.installPath ? { installPath: input.installPath } : {}),
    ...(input.installedAt ? { installedAt: input.installedAt } : {}),
    ...(input.componentTypes ? { componentTypes: input.componentTypes } : {}),
    ...(input.hookDetails ? { hookDetails: input.hookDetails } : {}),
    ...(input.listing ? { listing: input.listing } : {}),
  };
}

/** 可恢复内置只需要 id / name / marketplace / 版本 / listing，其余字段按固定值投影。 */
function toRestorableBuiltinSummary(input: {
  id: string;
  name: string;
  marketplace: string;
  version?: string;
  listing?: ZCodeAvailablePluginSummary["listing"];
}): ZCodeAvailablePluginSummary {
  return {
    id: input.id,
    name: input.name,
    marketplace: input.marketplace,
    ...(input.version ? { version: input.version } : {}),
    installed: false,
    ...(input.listing ? { listing: input.listing } : {}),
  };
}

function resolvePluginStorageRoot(workingDirectory: string): string {
  const config = createConfig({ workingDirectory });
  const storageRoot = resolvePath(config.config.storage.dir);
  return getPluginStorageRoot(getCliStorageRoot(storageRoot));
}

// ── 区块 3：扩展面板（沙箱内容源与面板数据，spec: packages/ui/specs/plugin-ui-sandbox.md）──

/**
 * 面板运行时的插件资格裁决（单点，U3-1 / P9 同源边界）：只有 `extension` 与随包内置的
 * UI 面板插件（`official`，web-browser 走 spec 决策 9 的「官方迁到声明段」通路，U3-19）
 * 且启用的插件能取得面板资产与面板数据；存量插件的 `ui` 声明只展示不接入。
 */
async function resolvePanelRuntimePlugin(
  context: ZCodeProtocolAgentServerContext,
  workspacePath: string,
  pluginId: string,
): Promise<PluginMetadata> {
  const configResult = createPluginConfigView(context, workspacePath, undefined);
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory: workspacePath,
  });
  const plugin = outcome.plugins.find((candidate) => candidate.id === pluginId);
  if (!plugin || (plugin.source !== "extension" && plugin.source !== "official") || !plugin.enabled) {
    throw new Error(`Extension panel plugin is not enabled: ${pluginId}`);
  }
  return plugin;
}

/** plugins/panelAsset/get：Web 端面板内容源。桌面 zcode-ext-panel:// handler 做同一套校验。 */
export async function getPluginPanelAsset(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsPanelAssetGetResult> {
  const params = parseParams(zcodePluginsPanelAssetGetParamsSchema, rawParams);
  const plugin = await resolvePanelRuntimePlugin(
    context,
    params.workspace.workspacePath,
    params.pluginId,
  );
  const relativePath = params.path.trim().replace(/^\.\//, "");
  if (relativePath.length === 0) {
    throw new Error(`Panel asset path is empty: ${params.pluginId}`);
  }
  const lexicalPath = resolveInside(plugin.rootPath, relativePath);
  if (!lexicalPath) {
    throw new Error(`Panel asset escapes plugin root: ${params.pluginId} ${relativePath}`);
  }
  // 修复依据（U3-3，与桌面 zcode-ext-panel:// handler 对齐）：resolveInside 只做字符串层的
  // 路径包含判断，插件根内的 symlink（甚至插件根本身是链接）可把读取穿到插件根之外。
  // 这里对根与目标各取 realpath 后再做一次包含校验。
  let absolutePath: string;
  try {
    const [canonicalRoot, canonicalTarget] = await Promise.all([
      realpath(plugin.rootPath),
      realpath(lexicalPath),
    ]);
    if (canonicalTarget !== canonicalRoot && !canonicalTarget.startsWith(canonicalRoot + sep)) {
      throw new Error("escapes");
    }
    absolutePath = canonicalTarget;
  } catch (error) {
    if (error instanceof Error && error.message === "escapes") {
      throw new Error(`Panel asset escapes plugin root: ${params.pluginId} ${relativePath}`);
    }
    throw error;
  }
  const mime = resolvePanelAssetMime(relativePath);
  if (!mime) {
    throw new Error(`Panel asset mime is not allowed: ${params.pluginId} ${relativePath}`);
  }
  const fileStat = await stat(absolutePath);
  if (!fileStat.isFile()) {
    throw new Error(`Panel asset is not a regular file: ${params.pluginId} ${relativePath}`);
  }
  if (fileStat.size > PLUGIN_PANEL_ASSET_MAX_BYTES) {
    throw new Error(
      `Panel asset exceeds ${PLUGIN_PANEL_ASSET_MAX_BYTES} bytes: ${params.pluginId} ${relativePath}`,
    );
  }
  const content = await readFile(absolutePath);
  return { contentBase64: content.toString("base64"), mime };
}

/** `<dataPath>/ui-panel.json`：面板唯一持久化文档（单插件一文件，总量 ≤64KB，U3-11）。 */
function panelDataFilePath(dataPath: string): string {
  return join(dataPath, "ui-panel.json");
}

async function readPanelDataDocument(dataPath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(panelDataFilePath(dataPath), "utf8");
    const parsed: unknown = JSON.parse(raw);
    // 只接受对象文档；损坏 / 非对象内容按空文档恢复，不让坏文件卡死面板。
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function getPluginPanelData(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsPanelDataGetResult> {
  const params = parseParams(zcodePluginsPanelDataGetParamsSchema, rawParams);
  const plugin = await resolvePanelRuntimePlugin(
    context,
    params.workspace.workspacePath,
    params.pluginId,
  );
  const document = await readPanelDataDocument(plugin.dataPath);
  if (!(params.key in document)) return { found: false };
  return { found: true, value: document[params.key] };
}

export async function setPluginPanelData(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsPanelDataSetResult> {
  const params = parseParams(zcodePluginsPanelDataSetParamsSchema, rawParams);
  const plugin = await resolvePanelRuntimePlugin(
    context,
    params.workspace.workspacePath,
    params.pluginId,
  );
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  // 写入与安装 / 启停同一互斥域，避免 ui-panel.json 半写状态被并发读写看到。
  await withPluginStorageLock(pluginStorageRoot, async () => {
    await mkdir(plugin.dataPath, { recursive: true });
    const document = await readPanelDataDocument(plugin.dataPath);
    document[params.key] = params.value;
    const serialized = JSON.stringify(document);
    if (Buffer.byteLength(serialized, "utf8") > PLUGIN_PANEL_DATA_MAX_BYTES) {
      throw new Error(
        `Panel data exceeds ${PLUGIN_PANEL_DATA_MAX_BYTES} bytes limit: ${params.pluginId}`,
      );
    }
    await writeFile(panelDataFilePath(plugin.dataPath), serialized, "utf8");
  });
  return { ok: true };
}
