import { formatJson } from "@zcode/core";
import type { GlobalOptions, RunContext } from "@zcode/shared-types";
import type { SetZCodePluginEnabledResult, ZCodeInstalledPluginData } from "@zcode/bootstrap";
import type { PluginDiagnostic, PluginListItem, PluginListOutcome } from "./plugins-command-shared.js";

export function writeWarnings(ctx: RunContext, diagnostics: readonly PluginDiagnostic[]): void {
  const warnings = diagnostics.filter((diagnostic) => diagnostic.severity !== "error");
  if (warnings.length > 0) ctx.stderr.write(formatDiagnosticLines(warnings));
}

export function formatDiagnosticLines(diagnostics: readonly PluginDiagnostic[]): string {
  return diagnostics.map((diagnostic) => `${formatDiagnosticLine(diagnostic)}\n`).join("");
}

function formatDiagnosticLine(diagnostic: PluginDiagnostic): string {
  const location = diagnostic.path ? ` (${diagnostic.path})` : "";
  const plugin = diagnostic.pluginId ? ` ${diagnostic.pluginId}` : "";
  return `- [${diagnostic.severity}]${plugin} ${diagnostic.code}: ${diagnostic.message}${location}`;
}

export function formatHumanPluginList(outcome: PluginListOutcome, options: GlobalOptions): string {
  if (outcome.plugins.length === 0) return "No plugins found.\n";

  const lines = [`Plugins (${outcome.plugins.length})`];
  for (const plugin of outcome.plugins) {
    const hookDetails = plugin.hookDetails ?? [];
    const mcp = plugin.mcpServerNames.length > 0 ? plugin.mcpServerNames.join(", ") : "none";
    lines.push(`- ${plugin.id} [${plugin.enabled ? "enabled" : "disabled"}]`);
    lines.push(`  ${plugin.source}/${plugin.marketplace}: ${plugin.rootPath}`);
    lines.push(
      `  skills: ${plugin.skillCount}, commands: ${plugin.commandRootCount}, hooks: ${hookDetails.length}, mcp: ${mcp}`,
    );
  }

  if (options.verbose && outcome.diagnostics.length > 0) {
    lines.push("", `Diagnostics (${outcome.diagnostics.length})`);
    for (const diagnostic of outcome.diagnostics) lines.push(formatDiagnosticLine(diagnostic));
  }
  return `${lines.join("\n")}\n`;
}

export function formatHumanPluginSet(result: SetZCodePluginEnabledResult): string {
  const verb = result.enabled ? "Enabled" : "Disabled";
  return `${verb} plugin ${result.plugin.id} in ${result.path}\n`;
}

export function formatHumanPluginUninstall(
  removed: ZCodeInstalledPluginData | null,
  target: string,
): string {
  if (!removed) return `Plugin not installed: ${target}\n`;
  return `Uninstalled plugin ${removed.id}\n`;
}

export const formatPluginSetJson = (result: SetZCodePluginEnabledResult): string =>
  formatJson({
    enabled: result.enabled,
    path: result.path,
    plugin: formatPluginJson(result.plugin, []),
  });

/** 已加载插件的 JSON 形态；诊断按 pluginId 归到各自条目上，顶层不再有 cwd/diagnostics 包装。 */
export function formatPluginJson(
  plugin: PluginListItem,
  diagnostics: readonly PluginDiagnostic[],
) {
  return {
    commandRootCount: plugin.commandRootCount,
    dataPath: plugin.dataPath,
    enabled: plugin.enabled,
    id: plugin.id,
    manifestPath: plugin.manifestPath,
    marketplace: plugin.marketplace,
    declaredMcpServerNames: plugin.declaredMcpServerNames,
    mcpServerNames: plugin.mcpServerNames,
    hookDetails: (plugin.hookDetails ?? []).map(formatHookDetailJson),
    name: plugin.name,
    rootPath: plugin.rootPath,
    skillCount: plugin.skillCount,
    skillRootCount: plugin.skillRootCount,
    source: plugin.source,
    diagnostics: diagnostics
      .filter((diagnostic) => diagnostic.pluginId === plugin.id)
      .map(formatDiagnosticJson),
    ...(plugin.description ? { description: plugin.description } : {}),
    ...(plugin.version ? { version: plugin.version } : {}),
  };
}


function formatHookDetailJson(hook: PluginListItem["hookDetails"][number]) {
  return {
    command: hook.command,
    event: hook.event,
    runnable: hook.runnable,
    sourcePath: hook.sourcePath,
    type: hook.type,
    ...(hook.args ? { args: hook.args } : {}),
    ...(hook.async !== undefined ? { async: hook.async } : {}),
    ...(hook.matcher !== undefined ? { matcher: hook.matcher } : {}),
    ...(hook.shell !== undefined ? { shell: hook.shell } : {}),
    ...(hook.statusMessage !== undefined ? { statusMessage: hook.statusMessage } : {}),
    ...(hook.timeout !== undefined ? { timeout: hook.timeout } : {}),
    ...(hook.timeoutMs !== undefined ? { timeoutMs: hook.timeoutMs } : {}),
  };
}

export function formatDiagnosticJson(diagnostic: PluginDiagnostic) {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    severity: diagnostic.severity,
    ...(diagnostic.path ? { path: diagnostic.path } : {}),
    ...(diagnostic.pluginId ? { pluginId: diagnostic.pluginId } : {}),
  };
}
