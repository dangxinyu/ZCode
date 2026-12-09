// 扩展声明段（manifest.tools / manifest.ui）校验契约单测（node:test，`npx tsx --test` 直跑）。
// 对应 spec：apps/zcode-cli/packages/adapters/specs/plugin-manifest-extensions.md 验收场景 1–7。
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createConfig } from "../src/config/index.js";
import { applyPluginExtensionDeclarations, parsePluginExtensionDeclarations } from "../src/plugins/manifest-extensions.js";
import { enumeratePluginComponents } from "../src/plugins/plugin-components.js";
import { discoverNodePluginsSync } from "../src/plugins/index.js";
import { createTempStorageRoot, writePlugin, writePluginAt } from "./plugin-test-fixtures.js";

const validTools = {
  runtime: "node-esm",
  entry: "./dist/tools.js",
  tools: [
    { name: "greet", description: "Greets someone" },
    { name: "echo_2", description: "Echoes", timeoutMs: 5000, permissions: ["net-fetch"] },
  ],
};

test("场景 1/2：合法 tools / ui 段被解析，组件枚举出 tool 与 ui 分组", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      tools: validTools,
      ui: { panels: [{ id: "panel-a", title: "Panel A", entry: "ui/panel.html", location: "side-pane" }] },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(parsed.tools, {
    runtime: "node-esm",
    entry: "dist/tools.js",
    tools: validTools.tools,
  });
  assert.deepEqual(parsed.ui, {
    panels: [{ id: "panel-a", title: "Panel A", entry: "ui/panel.html", location: "side-pane" }],
  });
});

test("场景 3（枚举部分）：停用与否无关，枚举只看清单；ui 在 mcp 前、tool 在 mcp 后", () => {
  const manifest = {
    name: "demo",
    mcpServers: { srv: { command: "x" } },
    tools: validTools,
    ui: { panels: [{ id: "panel-a", title: "Panel A", entry: "ui/panel.html", location: "side-pane" }] },
  };
  const groups = enumeratePluginComponents("/plugins/demo", manifest);
  assert.deepEqual(
    groups.map((group) => group.kind),
    ["ui", "mcp", "tool"],
  );
  assert.deepEqual(groups[0]?.items, [{ name: "panel-a", description: "Panel A" }]);
  assert.deepEqual(groups[1]?.items, [{ name: "srv" }]);
  assert.deepEqual(groups[2]?.items, [
    { name: "greet", description: "Greets someone" },
    { name: "echo_2", description: "Echoes" },
  ]);
});

test("场景 4：tools 段结构非法 / entry 越界 / 未知 runtime → 整段丢弃 + warning，ui 段不受影响", () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ tools: "nope" }, "plugin_tools_declaration_invalid"],
    [{ tools: { runtime: "deno", entry: "a.js", tools: [{ name: "a", description: "d" }] } }, "plugin_tools_declaration_invalid"],
    [{ tools: { runtime: "node-esm", entry: "../escape.js", tools: [{ name: "a", description: "d" }] } }, "plugin_tools_declaration_invalid"],
    [{ tools: { runtime: "node-esm", entry: "/abs/escape.js", tools: [{ name: "a", description: "d" }] } }, "plugin_tools_declaration_invalid"],
    [{ tools: { runtime: "node-esm", entry: "./", tools: [{ name: "a", description: "d" }] } }, "plugin_tools_declaration_invalid"],
    [{ tools: { runtime: "node-esm", entry: ".", tools: [{ name: "a", description: "d" }] } }, "plugin_tools_declaration_invalid"],
    [{ tools: { runtime: "node-esm", entry: "a.js", tools: [] } }, "plugin_tools_declaration_invalid"],
  ];
  for (const [manifest, code] of cases) {
    const parsed = parsePluginExtensionDeclarations({
      manifest: {
        ...manifest,
        ui: { panels: [{ id: "panel-a", title: "Panel A", entry: "ui/panel.html", location: "side-pane" }] },
      },
      rootPath: "/plugins/demo",
    });
    assert.equal(parsed.tools, undefined, JSON.stringify(manifest));
    assert.ok(parsed.ui, "ui 段不应被 tools 段的非法拖累");
    assert.deepEqual(
      parsed.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity]),
      [[code, "warning"]],
    );
  }
  const escapedUi = parsePluginExtensionDeclarations({
    manifest: {
      ui: { panels: [{ id: "panel-a", title: "Panel A", entry: "../x.html", location: "side-pane" }] },
    },
    rootPath: "/plugins/demo",
  });
  assert.equal(escapedUi.ui, undefined);
  assert.equal(escapedUi.diagnostics[0]?.code, "plugin_ui_declaration_invalid");
});

test("场景 5：条目非法（坏名称、空描述、重名、坏 timeout/permissions、未知 location）→ 只丢该条目 + warning", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      tools: {
        runtime: "node-esm",
        entry: "a.js",
        tools: [
          { name: "Good-One", description: "bad name" },
          { name: "nodescription", description: "   " },
          { name: "keep", description: "kept" },
          { name: "keep", description: "duplicate" },
          { name: "bad_timeout", description: "x", timeoutMs: 0 },
          { name: "bad_perm", description: "x", permissions: ["Net_Fetch"] },
          "not-an-object",
        ],
      },
      ui: {
        panels: [
          { id: "Panel_Bad", title: "bad id", entry: "a.html", location: "side-pane" },
          { id: "no-title", title: "", entry: "a.html", location: "side-pane" },
          { id: "keep", title: "Kept", entry: "a.html", location: "side-pane" },
          { id: "keep", title: "Dup", entry: "a.html", location: "side-pane" },
          { id: "bad-loc", title: "x", entry: "a.html", location: "modal" },
        ],
      },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(
    parsed.tools?.tools.map((tool) => tool.name),
    ["keep"],
  );
  assert.deepEqual(
    parsed.ui?.panels.map((panel) => panel.id),
    ["keep"],
  );
  const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);
  assert.equal(codes.filter((code) => code === "plugin_tool_declaration_invalid").length, 6);
  assert.equal(codes.filter((code) => code === "plugin_ui_panel_declaration_invalid").length, 4);
  assert.ok(parsed.diagnostics.every((diagnostic) => diagnostic.severity === "warning"));
});

test("区块 3：location 按挂载点注册表裁决（U3-4）——扩枚举的新槽位合法，未注册槽位仍拒", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      ui: {
        panels: [
          { id: "a", title: "A", entry: "a.html", location: "sidebar-item", icon: "note" },
          { id: "b", title: "B", entry: "b.html", location: "composer-strip" },
          { id: "c", title: "C", entry: "c.html", location: "top-bar-strip" },
          { id: "d", title: "D", entry: "d.html", location: "session-left-rail" },
          { id: "e", title: "E", entry: "e.html", location: "draft-capsule" },
          { id: "f", title: "F", entry: "f.html", location: "draft-shortcut" },
          {
            id: "g",
            title: "G",
            entry: "g.html",
            location: "floating",
            scope: "draft",
          },
          { id: "bad", title: "X", entry: "x.html", location: "status-bar" },
          { id: "bad-icon", title: "Y", entry: "y.html", location: "sidebar-item", icon: "Note!" },
        ],
      },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(
    parsed.ui?.panels.map((panel) => panel.location),
    [
      "sidebar-item",
      "composer-strip",
      "top-bar-strip",
      "session-left-rail",
      "draft-capsule",
      "draft-shortcut",
      "floating",
    ],
  );
  assert.equal(parsed.ui?.panels[0].icon, "note");
  assert.equal(
    parsed.diagnostics.filter((diagnostic) => diagnostic.code === "plugin_ui_panel_declaration_invalid")
      .length,
    2,
  );
});

test("场景 6：清单不含两段 → 无新诊断，字段保持缺省", () => {
  const diagnostics: Array<{ code: string }> = [];
  const manifest = { name: "demo" } as Record<string, unknown>;
  const parsed = applyPluginExtensionDeclarations(manifest as never, {
    diagnostics,
    manifest,
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(diagnostics, []);
  assert.equal("tools" in manifest, false);
  assert.equal("ui" in manifest, false);
  assert.equal(parsed, undefined);
});

test("applyPluginExtensionDeclarations：非法段从清单上摘掉，合法段写回校验后的值并补 pluginId", () => {
  const diagnostics: Array<{ code: string; pluginId?: string }> = [];
  const manifest = {
    name: "demo",
    tools: { runtime: "node-esm", entry: "../escape.js", tools: [{ name: "a", description: "d" }] },
  } as Record<string, unknown>;
  applyPluginExtensionDeclarations(manifest as never, {
    diagnostics,
    manifest,
    pluginId: "demo@extension",
    rootPath: "/plugins/demo",
  });
  assert.equal("tools" in manifest, false);
  assert.equal(diagnostics[0]?.pluginId, "demo@extension");
});

test("场景 1/3（发现部分）：discoverNodePluginsSync 的 components 含 tool 分组，停用插件同样枚举", () => {
  const storageRoot = createTempStorageRoot("manifest-extensions");
  writePlugin(storageRoot, {
    manifest: { name: "demo", version: "1.0.0", tools: validTools },
    source: "extension",
  });
  try {
    const enabled = discoverNodePluginsSync(discoverRequest(storageRoot, { "demo@extension": true }));
    const disabled = discoverNodePluginsSync(discoverRequest(storageRoot));
    for (const outcome of [enabled, disabled]) {
      const toolGroup = outcome.plugins[0]?.components.find((group) => group.kind === "tool");
      assert.deepEqual(
        toolGroup?.items.map((item) => item.name),
        ["greet", "echo_2"],
      );
    }
    assert.equal(enabled.plugins[0]?.enabled, true);
    assert.equal(disabled.plugins[0]?.enabled, false);
    const declarationDiagnostics = enabled.diagnostics.filter((diagnostic) =>
      diagnostic.code.includes("declaration"),
    );
    assert.deepEqual(declarationDiagnostics, []);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 7：官方插件（browser-use）清单加入合法 tools 段 → 枚举出 tool 分组、无运行时副作用，移除后复原", () => {
  const storageRoot = createTempStorageRoot("official-with-tools");
  const officialRoot = join(storageRoot.path, "bundled", "browser-use");
  writePluginAt(officialRoot, {
    manifest: {
      name: "browser-use",
      version: "0.5.1",
      tools: validTools,
    },
  });
  try {
    const withTools = discoverNodePluginsSync({
      ...discoverRequest(storageRoot),
      officialPluginRoots: [officialRoot],
      officialPluginsEnabledByDefault: new Set(["browser-use@zcode-plugins-official"]),
    });
    const pluginWithTools = withTools.plugins.find((p) => p.id === "browser-use@zcode-plugins-official");
    assert.ok(pluginWithTools);
    assert.equal(pluginWithTools.source, "official");
    assert.equal(pluginWithTools.enabled, true);
    assert.deepEqual(
      pluginWithTools.components.find((g) => g.kind === "tool")?.items.map((i) => i.name),
      ["greet", "echo_2"],
    );
    assert.deepEqual(withTools.diagnostics.filter((d) => d.code.includes("declaration")), []);

    // 移除 tools 段后完全复原
    writeFileSync(
      join(officialRoot, ".zcode-plugin", "plugin.json"),
      JSON.stringify({ name: "browser-use", version: "0.5.1" }, null, 2),
    );
    const restored = discoverNodePluginsSync({
      ...discoverRequest(storageRoot),
      officialPluginRoots: [officialRoot],
      officialPluginsEnabledByDefault: new Set(["browser-use@zcode-plugins-official"]),
    });
    const pluginRestored = restored.plugins.find((p) => p.id === "browser-use@zcode-plugins-official");
    assert.ok(pluginRestored);
    assert.equal(pluginRestored.enabled, true);
    assert.equal(pluginRestored.components.find((g) => g.kind === "tool"), undefined);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 14（配置层）：用户配置残留 extraKnownMarketplaces → 忽略不报错，其余插件配置照常生效", () => {
  const storageRoot = createTempStorageRoot("config-strip-marketplaces");
  const userConfigPath = join(storageRoot.path, "config.json");
  writeFileSync(
    userConfigPath,
    JSON.stringify(
      {
        plugins: {
          dirs: ["/tmp/local-plugin"],
          enabledPlugins: { "demo@extension": true },
          extraKnownMarketplaces: {
            "personal-market": { source: { path: "/tmp/market", source: "directory" } },
          },
          options: { "demo@extension": { token: "abc" } },
        },
      },
      null,
      2,
    ),
  );
  try {
    const result = createConfig({
      skipProjectConfig: true,
      userConfigPath,
      workingDirectory: storageRoot.path,
    });
    assert.deepEqual(result.config.plugins.extraKnownMarketplaces, {});
    assert.deepEqual(result.config.plugins.dirs, ["/tmp/local-plugin"]);
    assert.equal(result.config.plugins.enabledPlugins["demo@extension"], true);
    assert.deepEqual(result.config.plugins.options["demo@extension"], { token: "abc" });
  } finally {
    storageRoot.cleanup();
  }
});

function discoverRequest(
  storageRoot: { path: string },
  enabledPlugins: Record<string, boolean> = {},
) {
  return {
    config: {
      dirs: [],
      enabled: true,
      enabledPlugins,
      extraKnownMarketplaces: {},
      options: {},
      suppressedBuiltins: [],
    },
    storageRoot: storageRoot.path,
    workingDirectory: storageRoot.path,
  };
}

test("区块 3：面板 scope 展示范围词表（U3-4 scope）——合法值透传，词表外拒载该条目", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      ui: {
        panels: [
          { id: "a", title: "A", entry: "a.html", location: "session-left-rail", scope: "session" },
          { id: "b", title: "B", entry: "b.html", location: "session-right-rail", scope: "draft" },
          { id: "c", title: "C", entry: "c.html", location: "sidebar-item", scope: "always" },
          { id: "bad-scope", title: "X", entry: "x.html", location: "sidebar-item", scope: "popup" },
        ],
      },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(
    parsed.ui?.panels.map((panel) => [panel.id, panel.scope]),
    [
      ["a", "session"],
      ["b", "draft"],
      ["c", "always"],
    ],
  );
  assert.equal(
    parsed.diagnostics.filter((diagnostic) => diagnostic.code === "plugin_ui_panel_declaration_invalid")
      .length,
    1,
  );
});

test("区块 3：面板 layout 排布词表（U3-4 layout）——stack / exclusive 透传，词表外拒载该条目", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      ui: {
        panels: [
          { id: "a", title: "A", entry: "a.html", location: "session-left-rail", layout: "stack" },
          { id: "b", title: "B", entry: "b.html", location: "session-left-rail", layout: "exclusive" },
          { id: "c", title: "C", entry: "c.html", location: "session-right-rail" },
          { id: "bad-layout", title: "X", entry: "x.html", location: "sidebar-item", layout: "float" },
          // layout 仅适用于侧边轨槽位：合法值声明在别的槽位同样拒载。
          { id: "misplaced", title: "Y", entry: "y.html", location: "composer-strip", layout: "stack" },
        ],
      },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(
    parsed.ui?.panels.map((panel) => [panel.id, panel.layout]),
    [
      ["a", "stack"],
      ["b", "exclusive"],
      ["c", undefined],
    ],
  );
  assert.equal(
    parsed.diagnostics.filter((diagnostic) => diagnostic.code === "plugin_ui_panel_declaration_invalid")
      .length,
    2,
  );
});

test("区块 3：面板 appearance 外观词表——bare / window 仅悬浮窗槽位可用，其他槽位声明即拒载", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      ui: {
        panels: [
          {
            id: "a",
            title: "A",
            entry: "a.html",
            location: "floating",
            scope: "draft",
            appearance: "bare",
          },
          {
            id: "b",
            title: "B",
            entry: "b.html",
            location: "floating",
            scope: "draft",
            appearance: "window",
          },
          { id: "c", title: "C", entry: "c.html", location: "floating", scope: "draft" },
          { id: "bad-value", title: "X", entry: "x.html", location: "floating", scope: "draft", appearance: "glass" },
          // appearance 仅适用于悬浮窗槽位：合法值声明在别的槽位同样拒载。
          { id: "misplaced", title: "Y", entry: "y.html", location: "sidebar-item", appearance: "bare" },
        ],
      },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(
    parsed.ui?.panels.map((panel) => [panel.id, panel.appearance]),
    [
      ["a", "bare"],
      ["b", "window"],
      ["c", undefined],
    ],
  );
  assert.equal(
    parsed.diagnostics.filter((diagnostic) => diagnostic.code === "plugin_ui_panel_declaration_invalid")
      .length,
    2,
  );
});

test("区块 3：ui.logo 插件 logo——根内图片路径透传；越界 / 非图片 / 非字符串只丢 logo 不影响面板", () => {
  const good = parsePluginExtensionDeclarations({
    manifest: { ui: { logo: "./ui/logo.svg", panels: [{ id: "a", title: "A", entry: "a.html", location: "sidebar-item" }] } },
    rootPath: "/plugins/demo",
  });
  assert.equal(good.ui?.logo, "ui/logo.svg");
  assert.equal(good.ui?.panels.length, 1);

  const escaping = parsePluginExtensionDeclarations({
    manifest: { ui: { logo: "../secret.png", panels: [{ id: "a", title: "A", entry: "a.html", location: "sidebar-item" }] } },
    rootPath: "/plugins/demo",
  });
  assert.equal(escaping.ui?.logo, undefined);
  assert.equal(escaping.ui?.panels.length, 1);

  const notImage = parsePluginExtensionDeclarations({
    manifest: { ui: { logo: "ui/logo.html", panels: [{ id: "a", title: "A", entry: "a.html", location: "sidebar-item" }] } },
    rootPath: "/plugins/demo",
  });
  assert.equal(notImage.ui?.logo, undefined);
  assert.equal(notImage.ui?.panels.length, 1);
  assert.equal(
    notImage.diagnostics.filter((diagnostic) => diagnostic.code === "plugin_ui_declaration_invalid").length,
    1,
  );
});

test("区块 3：session-context-menu 槽位合法；menuEmptyLabel 仅该槽位可声明，其他槽位声明即拒载该条目", () => {
  const parsed = parsePluginExtensionDeclarations({
    manifest: {
      ui: {
        panels: [
          {
            id: "menu",
            title: "关联地址",
            entry: "ui/manager.html",
            location: "session-context-menu",
            menuEmptyLabel: "新增",
            menuEmptyLabelI18n: { "en-US": "Add" },
          },
          { id: "mgr", title: "管理", entry: "ui/manager.html", location: "settings-section" },
          { id: "bad-slot", title: "X", entry: "x.html", location: "side-pane", menuEmptyLabel: "新增" },
        ],
      },
    },
    rootPath: "/plugins/demo",
  });
  assert.deepEqual(
    parsed.ui?.panels.map((panel) => panel.id),
    ["menu", "mgr"],
  );
  const menuPanel = parsed.ui?.panels[0];
  assert.equal(menuPanel?.location, "session-context-menu");
  assert.equal(
    menuPanel && "menuEmptyLabel" in menuPanel ? menuPanel.menuEmptyLabel : undefined,
    "新增",
  );
  assert.equal(
    parsed.diagnostics.filter((diagnostic) => diagnostic.code === "plugin_ui_panel_declaration_invalid").length,
    1,
  );
});
