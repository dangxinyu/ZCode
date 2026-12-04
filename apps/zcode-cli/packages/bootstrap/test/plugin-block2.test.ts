// 区块 2：进程内工具端到端集成测试（node:test，`npx tsx --test` 直跑）。
// 对应 spec：apps/zcode-cli/packages/core/specs/plugin-in-process-tools.md 验收场景 1、4、7、9。
// 全链路：extensions 放插件 → 发现 → 启用 → 加载 → 注册 → 真实调用 → 停用 → 移除 → 卸载 → 清空。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createToolRegistry,
  reconcileExtensionTools,
  registerExtensionTools,
  type ToolRegistry,
} from "@zcode/core";
import {
  loadExtensionToolRuntime,
  removeExtensionPluginRoot,
} from "@zcode/adapters/plugins";
import type { ExtensionToolPort, PluginLoadOutcome } from "@zcode/contracts";
import { resolveZCodePlugins } from "../src/plugins.js";

const TOOL_MODULE_SOURCE = `export const tools = {
  greet: {
    async execute(input) {
      return { message: \`hello \${String(input?.name ?? "world")}\` };
    },
  },
  slow: {
    async execute() {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { done: true };
    },
  },
};
`;

const DEMO_MANIFEST = {
  description: "Demo in-process extension tools",
  name: "demo-tools",
  version: "1.0.0",
  tools: {
    runtime: "node-esm",
    entry: "tools.mjs",
    tools: [
      { name: "greet", description: "greet someone", permissions: ["fs-read"] },
      { name: "slow", description: "a slow tool", timeoutMs: 600_000 },
    ],
  },
};

const OFFICIAL_MANIFEST = {
  description: "Official plugin carrying a tools declaration (P9: parsed, never executed)",
  name: "official-demo",
  version: "1.0.0",
  tools: {
    runtime: "node-esm",
    entry: "tools.mjs",
    tools: [{ name: "official_greet", description: "should never load" }],
  },
};

function createTempDir(prefix: string): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(tmpdir(), `zcode-block2-${prefix}-`));
  return { path, cleanup: () => rmSync(path, { force: true, recursive: true }) };
}

function writePluginDir(rootPath: string, manifest: unknown, files: Record<string, string>): void {
  mkdirSync(join(rootPath, ".zcode-plugin"), { recursive: true });
  writeFileSync(join(rootPath, ".zcode-plugin", "plugin.json"), JSON.stringify(manifest, null, 2));
  for (const [relativePath, contents] of Object.entries(files)) {
    mkdirSync(join(rootPath, relativePath, ".."), { recursive: true });
    writeFileSync(join(rootPath, relativePath), contents);
  }
}

interface Fixture {
  cleanup: () => void;
  demoRoot: string;
  officialRoot: string;
  /** 按给定启用集重新写用户配置。 */
  setEnabled(enabledIds: string[]): void;
  storageRoot: string;
  userConfigPath: string;
  tmpPath: string;
}

function createFixture(prefix: string): Fixture {
  const tmp = createTempDir(prefix);
  const storageRoot = join(tmp.path, "plugins");
  const demoRoot = join(storageRoot, "extensions", "demo-tools");
  const officialRoot = join(tmp.path, "official", "official-demo");
  writePluginDir(demoRoot, DEMO_MANIFEST, { "tools.mjs": TOOL_MODULE_SOURCE });
  writePluginDir(officialRoot, OFFICIAL_MANIFEST, {});
  const userConfigPath = join(tmp.path, "config.json");
  const setEnabled = (enabledIds: string[]): void => {
    const enabledPlugins: Record<string, boolean> = {};
    for (const id of enabledIds) enabledPlugins[id] = true;
    writeFileSync(
      userConfigPath,
      JSON.stringify({ plugins: { enabledPlugins } }),
    );
  };
  setEnabled([]);
  return {
    cleanup: tmp.cleanup,
    demoRoot,
    officialRoot,
    setEnabled,
    storageRoot,
    tmpPath: tmp.path,
    userConfigPath,
  };
}

function discover(fixture: Fixture): PluginLoadOutcome {
  return resolveZCodePlugins({
    officialPluginRoots: [fixture.officialRoot],
    pluginStorageRoot: fixture.storageRoot,
    userConfigPath: fixture.userConfigPath,
    workingDirectory: fixture.tmpPath,
  });
}

const EMPTY_PORT: ExtensionToolPort = {
  listTools: () => [],
  invoke: async () => {
    throw new Error("empty port");
  },
};

/** 真实调用已注册的扩展工具（走 handler → port → 模块 execute 的完整链）。 */
async function invokeTool(
  registry: ToolRegistry,
  name: string,
  input: unknown,
  workingDirectory: string,
): Promise<unknown> {
  const entry = registry.get(name);
  assert.ok(entry, `tool ${name} should be registered`);
  const handler = entry.handler as (input: unknown, context: unknown) => Promise<unknown>;
  return await handler(input, {
    abortSignal: new AbortController().signal,
    workingDirectory,
    workspaceRoot: workingDirectory,
  });
}

test("场景 9 E2E：发现 → 启用 → 注册 → 调用 → 停用 → 移除 → 卸载 → 清空", async () => {
  const fixture = createFixture("e2e");
  try {
    // —— 启用：扩展插件 + 官方（带 tools 声明段）——
    fixture.setEnabled(["demo-tools@extension", "official-demo@zcode-plugins-official"]);
    const outcome = discover(fixture);
    const demo = outcome.plugins.find((plugin) => plugin.id === "demo-tools@extension");
    const official = outcome.plugins.find(
      (plugin) => plugin.id === "official-demo@zcode-plugins-official",
    );
    assert.ok(demo);
    assert.equal(demo.source, "extension");
    assert.equal(demo.enabled, true);
    // 区块 1 声明投影随元数据下发（P9：官方同样投影，但运行时资格不同）。
    assert.equal(demo.tools?.tools.length, 2);
    assert.equal(official?.tools?.tools.length, 1);

    // —— 加载：只有 extension 且 enabled 的插件进描述符；官方声明段不接运行时（E2-1）——
    const enabled = await loadExtensionToolRuntime({ plugins: outcome.plugins });
    assert.deepEqual(enabled.descriptors.map((d) => [d.pluginId, d.toolName]), [
      ["demo-tools@extension", "greet"],
      ["demo-tools@extension", "slow"],
    ]);
    // 场景 4：超上限 clamp + 诊断。
    const slow = enabled.descriptors.find((d) => d.toolName === "slow");
    assert.equal(slow?.timeoutMs, 300_000);
    assert.ok(
      enabled.diagnostics.some(
        (d) =>
          d.code === "plugin_tools_timeout_clamped" &&
          d.pluginId === "demo-tools@extension",
      ),
    );
    assert.ok(enabled.port);

    // —— 注册（唯一路径）与真实调用 ——
    const registry = createToolRegistry();
    const registered = registerExtensionTools(registry, enabled.port!);
    assert.deepEqual(registered.registered.sort(), ["ext__demo-tools__greet", "ext__demo-tools__slow"]);
    assert.equal(registered.skipped.length, 0);
    // 模型可见面：名称 + 清单描述（区块 1 P3：描述只来自清单）。
    const contract = registry.toContracts().find((c) => c.name === "ext__demo-tools__greet");
    assert.equal(contract?.description, "greet someone");
    assert.equal(registry.getMetadata("ext__demo-tools__greet")?.readOnly, true);
    const output = await invokeTool(registry, "ext__demo-tools__greet", { name: "zcode" }, fixture.tmpPath);
    assert.deepEqual(output, { message: "hello zcode" });
    const slowOutput = await invokeTool(registry, "ext__demo-tools__slow", {}, fixture.tmpPath);
    assert.deepEqual(slowOutput, { done: true });

    // —— 停用（冷应用，E2-8）：新构建不再产出描述符，reconcile 注销 ——
    fixture.setEnabled(["official-demo@zcode-plugins-official"]);
    const disabled = await loadExtensionToolRuntime({ plugins: discover(fixture).plugins });
    assert.equal(disabled.descriptors.length, 0);
    assert.ok(!disabled.port);
    const removed = reconcileExtensionTools(registry, disabled.port ?? EMPTY_PORT);
    assert.deepEqual(removed.removed.sort(), ["ext__demo-tools__greet", "ext__demo-tools__slow"]);
    assert.equal(registry.has("ext__demo-tools__greet"), false);
    assert.equal(registry.has("ext__demo-tools__slow"), false);

    // —— 重新启用：reconcile 注册回来（幂等重建）——
    fixture.setEnabled(["demo-tools@extension", "official-demo@zcode-plugins-official"]);
    const reEnabled = await loadExtensionToolRuntime({ plugins: discover(fixture).plugins });
    assert.ok(reEnabled.port);
    const reRegistered = reconcileExtensionTools(registry, reEnabled.port!);
    assert.deepEqual(reRegistered.removed, []);
    assert.deepEqual(reRegistered.registered.sort(), ["ext__demo-tools__greet", "ext__demo-tools__slow"]);

    // —— 卸载（目录即安装）：目录删除后 reconcile 清空，官方不受影响 ——
    assert.equal(
      removeExtensionPluginRoot({ rootPath: fixture.demoRoot, storageRoot: fixture.storageRoot }),
      true,
    );
    const afterUninstall = await loadExtensionToolRuntime({ plugins: discover(fixture).plugins });
    assert.equal(afterUninstall.descriptors.length, 0);
    const finalPass = reconcileExtensionTools(registry, afterUninstall.port ?? EMPTY_PORT);
    assert.deepEqual(finalPass.removed.sort(), ["ext__demo-tools__greet", "ext__demo-tools__slow"]);
    assert.equal(
      registry.list().some((name) => name.startsWith("ext__")),
      false,
    );
    // 官方插件全程在场（声明段照常投影，只是从未注册）。
    assert.ok(discover(fixture).plugins.some((plugin) => plugin.id === "official-demo@zcode-plugins-official"));
  } finally {
    fixture.cleanup();
  }
});

test("场景 5/6 E2E：坏入口与非法导出只丢该插件并产出诊断，合格插件照常", async () => {
  const fixture = createFixture("broken");
  const brokenRoot = join(fixture.storageRoot, "extensions", "broken-tools");
  writePluginDir(
    brokenRoot,
    {
      description: "broken entry",
      name: "broken-tools",
      version: "1.0.0",
      tools: {
        runtime: "node-esm",
        entry: "missing.mjs",
        tools: [{ name: "greet", description: "will not load" }],
      },
    },
    {},
  );
  fixture.setEnabled(["broken-tools@extension", "demo-tools@extension"]);
  try {
    const runtime = await loadExtensionToolRuntime({ plugins: discover(fixture).plugins });
    assert.ok(
      runtime.diagnostics.some(
        (d) => d.code === "plugin_tools_runtime_unavailable" && d.pluginId === "broken-tools@extension",
      ),
    );
    assert.deepEqual(
      runtime.descriptors.map((d) => d.pluginId),
      ["demo-tools@extension", "demo-tools@extension"],
    );
  } finally {
    fixture.cleanup();
  }
});
