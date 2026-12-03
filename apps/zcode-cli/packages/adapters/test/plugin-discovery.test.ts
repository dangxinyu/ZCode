// 扩展插件独立通道 + 市场订阅下线的发现层单测（node:test，`npx tsx --test` 直跑）。
// 对应 spec：apps/zcode-cli/packages/adapters/specs/plugin-manifest-extensions.md 验收场景 8–12、14、15。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { PluginConfig } from "@zcode/contracts";
import {
  describeMarketplacePlugin,
  discoverNodePluginsSync,
} from "../src/plugins/index.js";
import {
  listExtensionPluginRoots,
  removeExtensionPluginRoot,
} from "../src/plugins/extension-plugins.js";
import { createTempStorageRoot, writePlugin, writePluginAt } from "./plugin-test-fixtures.js";

const demoManifest = {
  description: "Demo extension",
  name: "demo",
  version: "1.2.3",
  tools: { entry: "dist/tools.js", runtime: "node-esm", tools: [{ description: "greet", name: "greet" }] },
  ui: { panels: [{ entry: "ui/panel.html", id: "main", location: "side-pane", title: "Main" }] },
};

function config(overrides: Partial<PluginConfig> = {}): PluginConfig {
  return {
    dirs: [],
    enabled: true,
    enabledPlugins: {},
    extraKnownMarketplaces: {},
    options: {},
    suppressedBuiltins: [],
    ...overrides,
  };
}

function discover(storageRoot: { path: string }, overrides: Partial<PluginConfig> = {}) {
  return discoverNodePluginsSync({
    config: config(overrides),
    storageRoot: storageRoot.path,
    workingDirectory: storageRoot.path,
  });
}

test("场景 8：extensions/<dir>/ 下的插件被发现为 <name>@extension，带版本与声明组件，缺省停用", () => {
  const storageRoot = createTempStorageRoot("extension-discovery");
  writePlugin(storageRoot, { manifest: demoManifest, source: "extension" });
  try {
    const outcome = discover(storageRoot);
    assert.equal(outcome.plugins.length, 1);
    const plugin = outcome.plugins[0];
    assert.equal(plugin?.id, "demo@extension");
    assert.equal(plugin?.source, "extension");
    assert.equal(plugin?.marketplace, "extension");
    assert.equal(plugin?.version, "1.2.3");
    assert.equal(plugin?.enabled, false);
    assert.deepEqual(
      plugin?.components.map((group) => group.kind),
      ["ui", "tool"],
    );
    // 停用：不注入任何运行时能力。
    assert.deepEqual(outcome.skillRoots, []);
    assert.deepEqual(outcome.commandRoots, []);
    assert.deepEqual(outcome.mcpServers, {});
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 9：启用后 skills / commands / MCP 走现有机制出现，dataPath 正常创建，可停回", () => {
  const storageRoot = createTempStorageRoot("extension-enable");
  writePlugin(storageRoot, {
    files: {
      "commands/hello.md": "---\ndescription: say hello\n---\nhello\n",
      "mcp.json": JSON.stringify({ mcpServers: { demo: { command: "demo-server" } } }),
      "skills/greet/SKILL.md": "---\nname: greet\ndescription: greeting skill\n---\n",
    },
    manifest: { ...demoManifest, mcpServers: "./mcp.json" },
    source: "extension",
  });
  try {
    const enabled = discover(storageRoot, { enabledPlugins: { "demo@extension": true } });
    const plugin = enabled.plugins[0];
    assert.equal(plugin?.enabled, true);
    assert.equal(plugin?.skillRoots ?? 1, 1);
    assert.equal(plugin?.skillCount, 1);
    assert.equal(plugin?.commandRootCount, 1);
    assert.deepEqual(plugin?.mcpServerNames, ["plugin:demo:demo"]);
    // 作用域沿用现状：extension → user。
    assert.ok(enabled.skillRoots.every((root) => root.scope === "user"));
    assert.ok(enabled.commandRoots.every((root) => root.scope === "user"));
    assert.equal(
      plugin?.dataPath,
      join(storageRoot.path, "data", "demo@extension"),
    );
    assert.deepEqual(enabled.diagnostics.filter((item) => item.severity === "error"), []);
    assert.ok(existsSync(join(storageRoot.path, "data", "demo@extension")));
    const disabledAgain = discover(storageRoot);
    assert.equal(disabledAgain.plugins[0]?.enabled, false);
    assert.deepEqual(disabledAgain.mcpServers, {});
    // 详情仍显示声明组件（场景 3）。
    assert.deepEqual(
      disabledAgain.plugins[0]?.components.map((group) => group.kind),
      ["command", "skill", "ui", "mcp", "tool"],
    );
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 10：卸载（删除目录）后从列表消失；dataPath 残留留给区块 4", () => {
  const storageRoot = createTempStorageRoot("extension-uninstall");
  const rootPath = writePlugin(storageRoot, { manifest: demoManifest, source: "extension" });
  discover(storageRoot, { enabledPlugins: { "demo@extension": true } });
  try {
    assert.equal(removeExtensionPluginRoot({ rootPath, storageRoot: storageRoot.path }), true);
    assert.deepEqual(discover(storageRoot).plugins, []);
    // 删除只接受扩展根目录的直接子目录。
    assert.throws(() => removeExtensionPluginRoot({ rootPath: storageRoot.path, storageRoot: storageRoot.path }));
    assert.throws(() =>
      removeExtensionPluginRoot({ rootPath: join(rootPath, "nested"), storageRoot: storageRoot.path }),
    );
    // 已不存在的目录：幂等返回 false。
    assert.equal(removeExtensionPluginRoot({ rootPath, storageRoot: storageRoot.path }), false);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 11：与其它来源同名（manifest.name 相同）的扩展插件 id 不同，不按重复 id 丢弃", () => {
  const storageRoot = createTempStorageRoot("extension-same-name");
  writePlugin(storageRoot, { files: { "skills/shared/SKILL.md": "---\nname: shared\n---\n" }, manifest: { name: "demo" }, source: "inline" });
  writePlugin(storageRoot, { files: { "skills/shared/SKILL.md": "---\nname: shared\n---\n" }, manifest: { name: "demo" }, source: "extension" });
  try {
    const outcome = discover(storageRoot, {
      dirs: [join(storageRoot.path, "inline", "demo")],
      enabledPlugins: { "demo@extension": true },
    });
    assert.deepEqual(
      outcome.plugins.map((plugin) => plugin.id).sort(),
      ["demo@extension", "demo@inline"],
    );
    assert.ok(!outcome.diagnostics.some((item) => item.code === "plugin_duplicate_id"));
    // 名称级冲突由现有 conflictingPluginIds fail-closed 机制处理（bootstrap 侧测试覆盖）。
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 12：非插件目录（无清单）跳过 + plugin_manifest_not_found warning，其余扩展插件不受影响", () => {
  const storageRoot = createTempStorageRoot("extension-not-plugin");
  mkdirSync(join(storageRoot.path, "extensions", "notes"), { recursive: true });
  writeFileSync(join(storageRoot.path, "extensions", "README.txt"), "not a plugin");
  writePlugin(storageRoot, { manifest: demoManifest, source: "extension" });
  try {
    const outcome = discover(storageRoot);
    assert.deepEqual(outcome.plugins.map((plugin) => plugin.id), ["demo@extension"]);
    const missing = outcome.diagnostics.filter((item) => item.code === "plugin_manifest_not_found");
    assert.equal(missing.length, 1);
    assert.equal(missing[0]?.severity, "warning");
    assert.ok(missing[0]?.path.endsWith("notes"));
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 14/15：个人市场的安装记录与 cache 目录不再被发现；官方市场的不受影响；磁盘原样保留", () => {
  const storageRoot = createTempStorageRoot("marketplace-retired");
  const personalRoot = join(storageRoot.path, "cache", "my-personal-market", "tool", "1.0.0");
  writePluginAt(personalRoot, { manifest: { name: "personal", version: "1.0.0" } });
  const officialRoot = join(storageRoot.path, "cache", "zcode-plugins-official", "official-extra", "2.0.0");
  writePluginAt(officialRoot, { manifest: { name: "official-extra", version: "2.0.0" } });
  writeFileSync(
    join(storageRoot.path, "installed_plugins.json"),
    JSON.stringify({
      plugins: [
        { id: "personal@my-personal-market", installPath: personalRoot, installedAt: "2026-01-01T00:00:00.000Z", marketplace: "my-personal-market", name: "personal", scope: "user", version: "1.0.0" },
        { id: "official-extra@zcode-plugins-official", installPath: officialRoot, installedAt: "2026-01-01T00:00:00.000Z", marketplace: "zcode-plugins-official", name: "official-extra", scope: "user", version: "2.0.0" },
      ],
      version: 1,
    }),
  );
  try {
    // 配置里残留 extraKnownMarketplaces：字段被携带但不起任何作用。
    const outcome = discover(storageRoot, {
      extraKnownMarketplaces: { "my-personal-market": { source: { path: "/somewhere", source: "directory" } } },
    });
    assert.deepEqual(
      outcome.plugins.map((plugin) => plugin.id),
      ["official-extra@zcode-plugins-official"],
    );
    // 官方 cache 目录由官方缓存扫描接管（source=official），不受市场下线影响。
    assert.equal(outcome.plugins[0]?.source, "official");
    // 磁盘目录原样保留，扩展目录为空。
    assert.ok(existsSync(join(personalRoot, ".zcode-plugin", "plugin.json")));
    assert.deepEqual(listExtensionPluginRoots(storageRoot.path), []);
  } finally {
    storageRoot.cleanup();
  }
});

test("P11：describeMarketplacePlugin 对扩展插件走同一枚举函数且与启用态无关", async () => {
  const storageRoot = createTempStorageRoot("extension-describe");
  writePlugin(storageRoot, { manifest: demoManifest, source: "extension" });
  try {
    const described = await describeMarketplacePlugin({
      marketplace: "extension",
      name: "demo",
      storageRoot: storageRoot.path,
    });
    assert.deepEqual(described.diagnostics, []);
    assert.deepEqual(
      described.components.map((group) => group.kind),
      ["ui", "tool"],
    );
    assert.deepEqual(described.components[0]?.items, [{ name: "main", description: "Main" }]);
    assert.deepEqual(described.components[1]?.items, [{ name: "greet", description: "greet" }]);
  } finally {
    storageRoot.cleanup();
  }
});

test("单插件故障隔离：坏 JSON、坏目录及 dataPath I/O 抛错均不阻断发现循环，健康插件照常加载", () => {
  const storageRoot = createTempStorageRoot("fault-isolation");
  // 1) 坏 JSON 扩展插件
  const badJsonDir = join(storageRoot.path, "extensions", "01-bad-json");
  mkdirSync(join(badJsonDir, ".zcode-plugin"), { recursive: true });
  writeFileSync(join(badJsonDir, ".zcode-plugin", "plugin.json"), "{ invalid json");
  // 2) dataPath 被同名普通文件占用，启用时 mkdirSync 会抛 EEXIST/ENOTDIR
  writePlugin(storageRoot, { manifest: { name: "02-io-crash", version: "1.0.0" }, source: "extension" });
  mkdirSync(join(storageRoot.path, "data"), { recursive: true });
  writeFileSync(join(storageRoot.path, "data", "02-io-crash@extension"), "occupy-file");
  // 3) 健康扩展插件（排在后面，验证不会被前面两个坏插件带崩）
  writePlugin(storageRoot, { manifest: demoManifest, source: "extension" });
  try {
    const outcome = discover(storageRoot, {
      enabledPlugins: {
        "02-io-crash@extension": true,
        "demo@extension": true,
      },
    });
    const healthy = outcome.plugins.find((plugin) => plugin.id === "demo@extension");
    assert.ok(healthy, "healthy extension plugin must still load when sibling plugin throws");
    assert.equal(healthy.enabled, true);
    assert.ok(
      outcome.diagnostics.some((d) => d.code === "plugin_manifest_invalid"),
      "bad json should produce diagnostic",
    );
    assert.ok(
      outcome.diagnostics.some(
        (d) => d.pluginId === "02-io-crash@extension" && d.severity === "error",
      ),
      "per-plugin IO error should be captured as diagnostic instead of throwing",
    );
  } finally {
    storageRoot.cleanup();
  }
});
