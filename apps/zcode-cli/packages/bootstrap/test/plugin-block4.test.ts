// 区块 4：分发与生命周期端到端集成测试（node:test，`npx tsx --test` 直跑）。
// 对应 spec：bootstrap/specs/plugin-lifecycle.md 验收场景 1 / 2 / 4 / 5。
// 全程走协议处理函数：安装 → 启用 → 热应用 → 升级（同目录替换）→ 热停用 → 卸载 → 数据清理。
// 会话记录用真实 ToolRegistry + core 的 reconcileExtensionTools 作垫片（AgentRuntime 的
// reconcileExtensionTools 只是它的三行包装，签名由 tsc 保证）。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createToolRegistry, reconcileExtensionTools, type ToolRegistry } from "@zcode/core";
import type { ExtensionToolPort } from "@zcode/contracts";
import {
  installPlugin,
  reconcilePlugins,
  setPluginEnabled,
  uninstallPlugin,
  upgradePlugin,
} from "../src/zcode-protocol/plugins.js";

function toolModule(version: number): string {
  return `export const tools = {\n  greet: { async execute() { return { version: ${version} }; } },\n};\n`;
}

function writeSource(path: string, name: string, version: number): void {
  mkdirSync(join(path, ".zcode-plugin"), { recursive: true });
  writeFileSync(
    join(path, ".zcode-plugin", "plugin.json"),
    JSON.stringify({
      description: "lifecycle probe",
      name,
      version: `${version}.0.0`,
      tools: {
        runtime: "node-esm",
        entry: "tools.mjs",
        tools: [{ name: "greet", description: "greet" }],
      },
    }),
  );
  writeFileSync(join(path, "tools.mjs"), toolModule(version));
}

interface Sandbox {
  cleanup: () => void;
  home: string;
  pluginRoot: string;
  restoreHome: () => void;
  sourcePath: (version: number) => string;
  workspacePath: string;
}

function createSandbox(): Sandbox {
  const home = mkdtempSync(join(tmpdir(), "zc-block4-"));
  const workspacePath = join(home, "ws");
  mkdirSync(workspacePath, { recursive: true });
  writeSource(join(home, "src-v1", "demo-tools"), "demo-tools", 1);
  writeSource(join(home, "src-v2", "demo-tools"), "demo-tools", 2);
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  return {
    cleanup: () => rmSync(home, { force: true, recursive: true }),
    home,
    pluginRoot: join(home, ".zcode", "cli", "plugins"),
    restoreHome: () => {
      process.env.HOME = prevHome;
    },
    sourcePath: (version) => join(home, `src-v${version}`, "demo-tools"),
    workspacePath,
  };
}

/** 会话记录垫片：捕获 reconcile 时的 Port，并落到真实注册表。 */
interface SessionProbe {
  lastPort: ExtensionToolPort | undefined;
  registry: ToolRegistry;
}

function createContext(probes: SessionProbe[]): Parameters<typeof installPlugin>[0] {
  const sessions = new Map<string, never>();
  for (const [index] of probes.entries()) {
    const probe = probes[index];
    (sessions as Map<string, unknown>).set(`s${index}`, {
      app: {
        runtime: {
          reconcileExtensionTools: (port?: ExtensionToolPort) => {
            probe.lastPort = port;
            return reconcileExtensionTools(probe.registry, port ?? EMPTY_PORT);
          },
        },
      },
    });
  }
  return { deps: { env: {} }, sessions } as unknown as Parameters<typeof installPlugin>[0];
}

const EMPTY_PORT: ExtensionToolPort = {
  listTools: () => [],
  invoke: async () => {
    throw new Error("empty port");
  },
};

async function callGreet(probe: SessionProbe): Promise<unknown> {
  const entry = probe.registry.get("ext__demo-tools__greet");
  assert.ok(entry, "expected ext__demo-tools__greet to be registered");
  return await entry.handler(
    {},
    { abortSignal: new AbortController().signal, workingDirectory: "/", workspaceRoot: "/" },
  );
}

test("区块 4：安装→启用→热应用→升级→热停用→卸载→数据清理 全程（两个会话进程视角）", async () => {
  const sandbox = createSandbox();
  const probes: SessionProbe[] = [{ lastPort: undefined, registry: createToolRegistry() }, {
    lastPort: undefined,
    registry: createToolRegistry(),
  }];
  const context = createContext(probes);
  const workspace = {
    workspacePath: sandbox.workspacePath,
    workspaceKey: sandbox.workspacePath,
  };
  try {
    const installed = await installPlugin(context, { workspace, sourcePath: sandbox.sourcePath(1) });
    assert.equal(installed.plugin?.id, "demo-tools@extension");
    assert.equal(installed.plugin?.enabled, false);

    await setPluginEnabled(context, { workspace, pluginId: "demo-tools@extension", enabled: true });
    const enabledResult = await reconcilePlugins(context, { workspace });
    assert.equal(enabledResult.appliedSessions, 2);
    assert.deepEqual((await callGreet(probes[0])) as { version: number }, { version: 1 });
    assert.deepEqual((await callGreet(probes[1])) as { version: number }, { version: 1 });

    // 升级：同目录替换，entry 内容变化 → 新模块实例；启停态保留。
    const upgraded = await upgradePlugin(context, {
      workspace,
      pluginId: "demo-tools@extension",
      sourcePath: sandbox.sourcePath(2),
    });
    assert.equal(upgraded.plugin?.version, "2.0.0");
    assert.equal(upgraded.plugin?.enabled, true, "upgrade must keep enabled state");
    await reconcilePlugins(context, { workspace });
    assert.deepEqual((await callGreet(probes[0])) as { version: number }, { version: 2 });

    // 热停用：两个会话注册表都清空。
    await setPluginEnabled(context, { workspace, pluginId: "demo-tools@extension", enabled: false });
    await reconcilePlugins(context, { workspace });
    assert.equal(probes[0].registry.has("ext__demo-tools__greet"), false);
    assert.equal(probes[1].registry.has("ext__demo-tools__greet"), false);

    // 卸载：目录与 dataPath 一起删除。
    const dataDir = join(sandbox.pluginRoot, "data", "demo-tools@extension");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "ui-panel.json"), "{}");
    const removed = await uninstallPlugin(context, { workspace, pluginId: "demo-tools@extension" });
    assert.ok(removed.removedPlugin);
    assert.equal(existsSync(join(sandbox.pluginRoot, "extensions", "demo-tools")), false);
    assert.equal(existsSync(dataDir), false, "uninstall must remove dataPath");
  } finally {
    sandbox.restoreHome();
    sandbox.cleanup();
  }
});

test("区块 4：升级 name 不符即拒绝且原目录不变；孤儿 data 在下一次启停时被清理", async () => {
  const sandbox = createSandbox();
  const context = createContext([]);
  const workspace = {
    workspacePath: sandbox.workspacePath,
    workspaceKey: sandbox.workspacePath,
  };
  try {
    await installPlugin(context, { workspace, sourcePath: sandbox.sourcePath(1) });
    const other = join(sandbox.home, "src-other", "other-tools");
    writeSource(other, "other-tools", 1);
    const mismatch = await upgradePlugin(context, {
      workspace,
      pluginId: "demo-tools@extension",
      sourcePath: other,
    }).catch((error: unknown) => error);
    assert.ok(mismatch instanceof Error, "name mismatch must be rejected");
    assert.ok(
      !existsSync(join(sandbox.pluginRoot, "extensions", "other-tools")),
      "mismatched upgrade must not install the other plugin",
    );
    assert.equal(
      readdirSync(join(sandbox.pluginRoot, "extensions", "demo-tools")).includes("tools.mjs"),
      true,
    );
    // 孤儿数据：extensions 里没有 ghost，data 里却有 ghost@extension。
    const orphan = join(sandbox.pluginRoot, "data", "ghost@extension");
    mkdirSync(orphan, { recursive: true });
    await setPluginEnabled(context, { workspace, pluginId: "demo-tools@extension", enabled: true });
    assert.equal(existsSync(orphan), false, "orphan extension data must be pruned");
  } finally {
    sandbox.restoreHome();
    sandbox.cleanup();
  }
});
