// 区块 2：进程内工具加载器单测（node:test，`npx tsx --test` 直跑）。
// 对应 spec：apps/zcode-cli/packages/core/specs/plugin-in-process-tools.md 验收场景 1–7。
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { PluginConfig } from "@zcode/contracts";
import { discoverNodePluginsSync } from "../src/plugins/index.js";
import {
  EXTENSION_TOOL_IMPORT_TIMEOUT_MS,
  loadExtensionToolRuntime,
} from "../src/plugins/extension-tool-loader.js";
import { createTempStorageRoot, writePlugin, type TempStorageRoot } from "./plugin-test-fixtures.js";

// ESM 工具模块：Node 按 URL 缓存，每个用例用独立 storage root 天然隔离。
function toolModuleSource(toolNames: string[]): string {
  const entries = toolNames
    .map(
      (name) => `  ${name}: { async execute(input) { return { tool: "${name}", input }; } },`,
    )
    .join("\n");
  return `export const tools = {\n${entries}\n};\n`;
}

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

function discoverPlugins(storageRoot: TempStorageRoot, enabledPluginIds: string[] = []) {
  const enabledPlugins: Record<string, boolean> = {};
  for (const id of enabledPluginIds) enabledPlugins[id] = true;
  return discoverNodePluginsSync({
    config: config({ enabledPlugins }),
    storageRoot: storageRoot.path,
    workingDirectory: storageRoot.path,
  }).plugins;
}

async function load(storageRoot: TempStorageRoot, enabledPluginIds: string[] = []) {
  return await loadExtensionToolRuntime({
    plugins: discoverPlugins(storageRoot, enabledPluginIds),
  });
}

function manifestWithTools(tools: Record<string, unknown>, entry = "tools.mjs") {
  return {
    description: "Extension tools demo",
    name: "demo-tools",
    version: "1.0.0",
    tools: {
      entry,
      runtime: "node-esm",
      tools: Object.entries(tools).map(([name, extra]) => ({
        description: `${name} description`,
        name,
        ...(extra as Record<string, unknown>),
      })),
    },
  };
}

test("场景 1：合格插件产出描述符，缺省超时 30s，port.invoke 调到模块 execute 并携带上下文", async () => {
  const storageRoot = createTempStorageRoot("loader-happy");
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["greet", "echo"]) },
    manifest: manifestWithTools({ greet: {}, echo: {} }),
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(runtime.diagnostics.length, 0);
    assert.equal(runtime.descriptors.length, 2);
    const greet = runtime.descriptors.find((d) => d.toolName === "greet");
    assert.ok(greet);
    assert.equal(greet.pluginId, "demo-tools@extension");
    assert.equal(greet.pluginName, "demo-tools");
    assert.equal(greet.timeoutMs, 30_000);
    assert.deepEqual(greet.permissions, []);
    assert.ok(runtime.port);
    const output = await runtime.port.invoke(
      { pluginId: "demo-tools@extension", toolName: "greet", input: { hi: 1 } },
      { workingDirectory: "/tmp/wd", workspaceRoot: "/tmp" },
    );
    assert.deepEqual(output, { tool: "greet", input: { hi: 1 } });
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 2：权限映射——fs-read 纯读档，net+process 保守档（映射在 core，loader 只透传词表）", async () => {
  const storageRoot = createTempStorageRoot("loader-permissions");
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["reader", "runner"]) },
    manifest: manifestWithTools({
      reader: { permissions: ["fs-read"] },
      runner: { permissions: ["net", "process"] },
    }),
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(runtime.diagnostics.length, 0);
    const reader = runtime.descriptors.find((d) => d.toolName === "reader");
    const runner = runtime.descriptors.find((d) => d.toolName === "runner");
    assert.deepEqual(reader?.permissions, ["fs-read"]);
    assert.deepEqual(runner?.permissions, ["net", "process"]);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 3：词表外权限拒载该工具 + 诊断；其余工具照常；全部被拒不 import 模块", async () => {
  const storageRoot = createTempStorageRoot("loader-unknown-perm");
  writePlugin(storageRoot, {
    // entry 故意缺失：若 loader 误 import 会产生 runtime_unavailable，与断言冲突。
    files: {},
    manifest: manifestWithTools(
      { bad: { permissions: ["fs-rw"] }, worse: { permissions: ["nope"] } },
      "missing.mjs",
    ),
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension"]);
    const codes = runtime.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("plugin_tools_permission_unknown"));
    assert.ok(!codes.includes("plugin_tools_runtime_unavailable"));
    assert.equal(runtime.descriptors.length, 0);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 3b：同插件词表外权限只拒该条目，合法条目照常产出", async () => {
  const storageRoot = createTempStorageRoot("loader-mixed-perm");
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["good"]) },
    manifest: manifestWithTools({ bad: { permissions: ["fs-rw"] }, good: {} }),
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(runtime.descriptors.length, 1);
    assert.equal(runtime.descriptors[0]?.toolName, "good");
    assert.ok(
      runtime.diagnostics.some((d) => d.code === "plugin_tools_permission_unknown"),
    );
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 4：timeoutMs 缺省 30s 无诊断；超上限 clamp 到 300s + timeout_clamped 诊断", async () => {
  const storageRoot = createTempStorageRoot("loader-timeout");
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["slow", "normal"]) },
    manifest: manifestWithTools({ slow: { timeoutMs: 600_000 }, normal: {} }),
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension"]);
    const slow = runtime.descriptors.find((d) => d.toolName === "slow");
    const normal = runtime.descriptors.find((d) => d.toolName === "normal");
    assert.equal(slow?.timeoutMs, 300_000);
    assert.equal(normal?.timeoutMs, 30_000);
    assert.equal(
      runtime.diagnostics.filter((d) => d.code === "plugin_tools_timeout_clamped").length,
      1,
    );
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 5：entry 缺失 → 整插件 runtime_unavailable，其它插件不受影响", async () => {
  const storageRoot = createTempStorageRoot("loader-missing-entry");
  writePlugin(storageRoot, {
    files: {},
    manifest: manifestWithTools({ greet: {} }, "missing.mjs"),
    source: "extension",
  });
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["alive"]) },
    manifest: { ...manifestWithTools({ alive: {} }), name: "alive-tools" },
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension", "alive-tools@extension"]);
    assert.equal(
      runtime.diagnostics.filter((d) => d.code === "plugin_tools_runtime_unavailable").length,
      1,
    );
    assert.deepEqual(runtime.descriptors.map((d) => d.pluginName), ["alive-tools"]);
    assert.ok(runtime.port);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 6：模块缺声明工具的 execute / 多出未声明条目 → 条目级 runtime_invalid", async () => {
  const storageRoot = createTempStorageRoot("loader-invalid-exports");
  writePlugin(storageRoot, {
    files: {
      "tools.mjs":
        "export const tools = {\n  declared: { notExecute: true },\n  extra: { async execute() { return 1; } },\n};\n",
    },
    manifest: manifestWithTools({ declared: {} }),
    source: "extension",
  });
  try {
    const runtime = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(runtime.descriptors.length, 0);
    assert.equal(
      runtime.diagnostics.filter((d) => d.code === "plugin_tools_runtime_invalid").length >= 2,
      true,
    );
    assert.ok(!runtime.port);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 7：信任边界——非 extension 来源（inline）同清单启用也不加载", async () => {
  const storageRoot = createTempStorageRoot("loader-trust");
  const inlineRoot = writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["greet"]) },
    manifest: { ...manifestWithTools({ greet: {} }), name: "inline-demo" },
    source: "inline",
  });
  try {
    const inlineRuntime = await loadExtensionToolRuntime({
      plugins: discoverNodePluginsSync({
        config: config({
          dirs: [inlineRoot],
          enabledPlugins: { "inline-demo@inline": true },
        }),
        storageRoot: storageRoot.path,
        workingDirectory: storageRoot.path,
      }).plugins,
    });
    assert.equal(inlineRuntime.descriptors.length, 0);
    assert.ok(!inlineRuntime.port);
    assert.equal(inlineRuntime.diagnostics.length, 0);
  } finally {
    storageRoot.cleanup();
  }
});

test("场景 7b：停用的扩展插件不产出描述符；启用后产出", async () => {
  const storageRoot = createTempStorageRoot("loader-disabled");
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["greet"]) },
    manifest: manifestWithTools({ greet: {} }),
    source: "extension",
  });
  try {
    const disabled = await load(storageRoot);
    assert.equal(disabled.descriptors.length, 0);
    assert.ok(!disabled.port);
    const enabled = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(enabled.descriptors.length, 1);
  } finally {
    storageRoot.cleanup();
  }
});

// ── 区块 4：目录升级（entry sha-256 cache-busting）与加载防护（spec bootstrap/specs/plugin-lifecycle.md L6–L10）──

test("区块 4 场景 2：同目录替换 entry 内容后重新加载拿到新实现（ESM URL 缓存被 cache-busting 绕开）", async () => {
  const storageRoot = createTempStorageRoot("loader-upgrade");
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["greet"]).replace('"greet"', '"v1"') },
    manifest: manifestWithTools({ greet: {} }),
    source: "extension",
  });
  try {
    const first = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(
      ((await first.port!.invoke(
        { pluginId: "demo-tools@extension", toolName: "greet" },
        { workingDirectory: storageRoot.path, workspaceRoot: storageRoot.path },
      )) as { tool: string }).tool,
      "v1",
    );
    writeFileSync(
      join(storageRoot.path, "extensions", "demo-tools", "tools.mjs"),
      toolModuleSource(["greet"]).replace('"greet"', '"v2"'),
    );
    const second = await load(storageRoot, ["demo-tools@extension"]);
    assert.equal(
      ((await second.port!.invoke(
        { pluginId: "demo-tools@extension", toolName: "greet" },
        { workingDirectory: storageRoot.path, workspaceRoot: storageRoot.path },
      )) as { tool: string }).tool,
      "v2",
    );
  } finally {
    storageRoot.cleanup();
  }
});

test("区块 4 场景 3：entry 顶层 await 永不 resolve → import 超时诊断，其余插件照常，App 构建不被拖住", async () => {
  const storageRoot = createTempStorageRoot("loader-timeout");
  writePlugin(storageRoot, {
    files: { "tools.mjs": "await new Promise(() => {});\nexport const tools = { hung: { async execute() { return 1; } } };\n" },
    manifest: manifestWithTools({ hung: {} }),
    source: "extension",
  });
  writePlugin(storageRoot, {
    files: { "tools.mjs": toolModuleSource(["ok"]) },
    manifest: { ...manifestWithTools({ ok: {} }), name: "healthy-tools" },
    source: "extension",
  });
  try {
    const runtime = await loadExtensionToolRuntime({
      importTimeoutMs: 50,
      plugins: discoverPlugins(storageRoot, ["demo-tools@extension", "healthy-tools@extension"]),
    });
    assert.deepEqual(
      runtime.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.pluginId]),
      [["plugin_tools_runtime_timeout", "demo-tools@extension"]],
    );
    assert.deepEqual(runtime.descriptors.map((descriptor) => descriptor.pluginId), ["healthy-tools@extension"]);
    assert.equal(EXTENSION_TOOL_IMPORT_TIMEOUT_MS, 5_000);
  } finally {
    storageRoot.cleanup();
  }
});
