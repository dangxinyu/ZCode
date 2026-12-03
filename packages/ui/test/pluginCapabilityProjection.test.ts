import assert from "node:assert/strict";
import test from "node:test";
import type { ZCodePluginInfo } from "@zcode/shared";
import {
  partitionPluginsForSettings,
  selectBuiltInPlugins,
} from "../src/settings/pluginCapabilityProjection.js";
import { buildInstalledPluginDisplayGroups } from "../src/settings/pluginManagedResourceGroups.js";

function makePlugin(overrides: Partial<ZCodePluginInfo> & Pick<ZCodePluginInfo, "id" | "name" | "source" | "marketplace">): ZCodePluginInfo {
  return {
    enabled: false,
    skillCount: 0,
    skillRootCount: 0,
    commandRootCount: 0,
    mcpServerNames: [],
    rootPath: `/plugins/${overrides.name}`,
    ...overrides,
  };
}

test("partitionPluginsForSettings：官方插件页只保留官方与存量插件，不泄露 extension 来源插件（P20 / P21 / 场景 8）", () => {
  const official = makePlugin({
    id: "browser-use@zcode-plugins-official",
    name: "browser-use",
    source: "official",
    marketplace: "zcode-plugins-official",
    enabled: true,
  });
  const legacyCache = makePlugin({
    id: "legacy-official@zcode-plugins-official",
    name: "legacy-official",
    source: "cache",
    marketplace: "zcode-plugins-official",
    enabled: true,
  });
  const extension = makePlugin({
    id: "demo@extension",
    name: "demo",
    source: "extension",
    marketplace: "extension",
    enabled: false,
  });
  const all = [official, legacyCache, extension];
  const builtInIds = new Set(selectBuiltInPlugins(all, []).map((p) => p.id));
  const groups = partitionPluginsForSettings(all, builtInIds);

  assert.deepEqual(
    groups.builtIn.map((p) => p.id),
    ["browser-use@zcode-plugins-official"],
  );
  assert.deepEqual(
    groups.installed.map((p) => p.id),
    ["legacy-official@zcode-plugins-official"],
  );
});

test("buildInstalledPluginDisplayGroups：组件分组顺序严格满足 ui 在 mcp 前、tool 在 mcp 后（P12）", () => {
  const plugin = makePlugin({
    id: "demo@extension",
    name: "demo",
    source: "extension",
    marketplace: "extension",
    components: [
      { kind: "tool", items: [{ name: "greet", description: "Greets" }] },
      { kind: "mcp", items: [{ name: "srv" }] },
      { kind: "ui", items: [{ name: "main", description: "Main panel" }] },
      { kind: "skill", items: [{ name: "s1" }] },
    ],
  });
  const groups = buildInstalledPluginDisplayGroups(plugin);
  assert.deepEqual(
    groups.map((g) => g.kind),
    ["skill", "ui", "mcp", "tool"],
  );
});
