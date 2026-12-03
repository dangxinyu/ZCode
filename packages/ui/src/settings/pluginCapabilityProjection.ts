import type {
  SkillSummary,
  ZCodeCommand,
  ZCodeInstalledPluginSummary,
  ZCodePluginInfo,
  ZCodePluginScope,
} from "@zcode/shared";
import { compareDocumentPluginPriority, isPluginCommand, isUserCommand } from "@zcode/shared";
import { resolvePluginDisplayName } from "@zcode/shared";
import { pluginSearchMatches } from "@/settings/pluginSearch.js";

/**
 * 用户可见名称：listing 元数据（displayName/displayNameI18n）缺失时回退 canonical slug。
 * listing 来自官方 bundled 目录按 id join（已安装/内置行），缺失时不伪造。
 */
export function resolveManagedPluginDisplay(
  plugin: Pick<ZCodePluginInfo, "id" | "name">,
  installedListing: ZCodeInstalledPluginSummary["listing"] | undefined,
  locale: string,
): { name: string; description?: string } {
  return {
    name: resolvePluginDisplayName(
      { name: plugin.name, ...(installedListing ? { listing: installedListing } : {}) },
      locale,
    ),
  };
}

function canonicalPluginName(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function selectBuiltInPlugins(
  plugins: readonly ZCodePluginInfo[],
  installedPlugins: readonly ZCodeInstalledPluginSummary[],
): ZCodePluginInfo[] {
  const installedIds = new Set(installedPlugins.map((plugin) => plugin.id));
  return plugins.filter((plugin) => plugin.source === "official" && !installedIds.has(plugin.id));
}

interface PluginSettingsGroups {
  installed: ZCodePluginInfo[];
  builtIn: ZCodePluginInfo[];
}

/**
 * 设置「官方插件」分区只展示已物化的官方插件与存量已装插件：
 * - Agent 为保留目标 Host 配置而返回的 missing 投影不能进入，避免“已安装分组 + 未安装状态”矛盾行；
 * - 扩展插件（source === "extension"）归属独立的「扩展插件」分区（P20 / P21），不得混入此处。
 */
export function partitionPluginsForSettings(
  plugins: readonly ZCodePluginInfo[],
  builtInPluginIds: ReadonlySet<string>,
): PluginSettingsGroups {
  const materializedPlugins = plugins.filter(
    (plugin) => plugin.packageStatus !== "missing" && plugin.source !== "extension",
  );
  return {
    installed: materializedPlugins.filter((plugin) => !builtInPluginIds.has(plugin.id)),
    builtIn: materializedPlugins
      .filter((plugin) => builtInPluginIds.has(plugin.id))
      .toSorted((left, right) => compareDocumentPluginPriority(left.id, right.id)),
  };
}

export function filterPluginsByQuery(
  plugins: readonly ZCodePluginInfo[],
  query: string,
  listingsById: ReadonlyMap<string, ZCodeInstalledPluginSummary["listing"]> = new Map(),
): ZCodePluginInfo[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return [...plugins];
  return plugins.filter((plugin) => {
    const listing = listingsById.get(plugin.id);
    return pluginSearchMatches(
      normalizedQuery,
      [plugin.name, plugin.id, plugin.marketplace, plugin.description],
      [plugin.name, listing?.displayName, ...Object.values(listing?.displayNameI18n ?? {})],
    );
  });
}

export function selectPluginsForScope(
  plugins: readonly ZCodePluginInfo[],
  _installedPlugins: readonly ZCodeInstalledPluginSummary[],
  _scope: ZCodePluginScope,
): ZCodePluginInfo[] {
  // User / Workspace 已经由 plugins/list(configScope) 返回各自的配置投影。
  // 这里不能再按 enabledSource/rootSource 做“归属”过滤，否则 Workspace 会丢掉继承 User
  // 的 Host inventory，User 也会被当前 Workspace override 污染后的来源字段误删。
  return [...plugins];
}

export function selectSkillsForScope(
  skills: readonly SkillSummary[],
  scopedPlugins: readonly Pick<ZCodePluginInfo, "id" | "name" | "enabled">[],
  scope: ZCodePluginScope,
): SkillSummary[] {
  const enabledPlugins = scopedPlugins.filter((plugin) => plugin.enabled);
  const scopedPluginIds = new Set(enabledPlugins.map((plugin) => plugin.id));
  const scopedPluginIdsByName = new Map<string, string[]>();
  for (const plugin of enabledPlugins) {
    const name = canonicalPluginName(plugin.name);
    scopedPluginIdsByName.set(name, [...(scopedPluginIdsByName.get(name) ?? []), plugin.id]);
  }
  return skills.filter((skill) => {
    if (skill.scope !== "plugin") {
      return skill.scope === scope;
    }
    if (skill.pluginId) return scopedPluginIds.has(skill.pluginId);
    const matchingIds = skill.pluginName
      ? scopedPluginIdsByName.get(canonicalPluginName(skill.pluginName))
      : undefined;
    // 旧协议没有 pluginId 时，仅在名称唯一的兼容场景下回退，避免跨 marketplace 合并。
    return matchingIds?.length === 1;
  });
}

export function selectCommandsForScope(
  commands: readonly ZCodeCommand[],
  scopedPlugins: readonly Pick<ZCodePluginInfo, "id" | "name" | "enabled">[],
  scope: ZCodePluginScope,
): ZCodeCommand[] {
  const enabledPlugins = scopedPlugins.filter((plugin) => plugin.enabled);
  const scopedPluginIds = new Set(enabledPlugins.map((plugin) => plugin.id));
  const scopedPluginIdsByName = new Map<string, string[]>();
  for (const plugin of enabledPlugins) {
    const name = canonicalPluginName(plugin.name);
    scopedPluginIdsByName.set(name, [...(scopedPluginIdsByName.get(name) ?? []), plugin.id]);
  }
  return commands.filter((command) => {
    if (isUserCommand(command)) {
      return command.location.scope === (scope === "user" ? "user" : "project");
    }
    if (!isPluginCommand(command)) return false;
    const marketplace = command.pluginMarketplace?.trim() ?? "";
    const pluginId = `${command.pluginName.trim()}@${marketplace}`;
    if (marketplace) return scopedPluginIds.has(pluginId);
    const matchingIds = scopedPluginIdsByName.get(canonicalPluginName(command.pluginName));
    return matchingIds?.length === 1;
  });
}

interface SkillSourceGroup {
  id: string;
  label: string;
  pluginId?: string;
  skills: SkillSummary[];
  source: "direct" | "plugin";
}

export function groupScopedSkillsBySource(
  skills: readonly SkillSummary[],
  directLabel: string,
): SkillSourceGroup[] {
  const direct: SkillSummary[] = [];
  const pluginGroups = new Map<string, SkillSourceGroup>();
  for (const skill of skills) {
    if (skill.scope !== "plugin") {
      direct.push(skill);
      continue;
    }
    const pluginName = skill.pluginName?.trim();
    if (!pluginName) continue;
    const pluginId = skill.pluginId?.trim();
    const id = pluginId || canonicalPluginName(pluginName);
    const group = pluginGroups.get(id) ?? {
      id: `plugin:${id}`,
      label: pluginName,
      ...(pluginId ? { pluginId } : {}),
      skills: [],
      source: "plugin" as const,
    };
    group.skills.push(skill);
    pluginGroups.set(id, group);
  }
  return [
    ...(direct.length > 0
      ? [
          {
            id: "direct",
            label: directLabel,
            skills: direct,
            source: "direct" as const,
          },
        ]
      : []),
    ...Array.from(pluginGroups.values()).sort((left, right) =>
      left.label.localeCompare(right.label),
    ),
  ];
}
