// 区块 1（声明段 / 扩展插件通道 / 市场订阅下线）bootstrap 与协议层单测。
// 对应 spec：apps/zcode-cli/packages/adapters/specs/plugin-manifest-extensions.md 验收场景 11、16、17、20。
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS as SHARED_DEFAULT_ENABLED } from "@zcode/shared";
import { buildPluginReferenceCatalog } from "@zcode/core";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS as BOOTSTRAP_DEFAULT_ENABLED } from "../src/app/official-plugin-definitions.js";
import { resolveZCodePlugins } from "../src/plugins.js";
import { ZCodeProtocolAgentServer } from "../src/zcode-protocol/server.js";

function createTempDir(prefix: string): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(tmpdir(), `zcode-block1-${prefix}-`));
  return { path, cleanup: () => rmSync(path, { force: true, recursive: true }) };
}

test("场景 20：packages/shared 默认启用官方插件名单与 bootstrap 声明逐一对应（P13）", () => {
  assert.deepEqual([...SHARED_DEFAULT_ENABLED].sort(), [...BOOTSTRAP_DEFAULT_ENABLED].sort());
});

test("场景 11：扩展插件与官方插件同名启用时，buildPluginReferenceCatalog 标记 conflictingPluginIds fail-closed", () => {
  const tmp = createTempDir("conflict");
  const storageRoot = join(tmp.path, "plugins");
  const officialRoot = join(tmp.path, "official", "demo");
  const extensionRoot = join(storageRoot, "extensions", "demo");
  mkdirSync(join(officialRoot, ".zcode-plugin"), { recursive: true });
  mkdirSync(join(officialRoot, "skills", "shared"), { recursive: true });
  writeFileSync(
    join(officialRoot, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }),
  );
  writeFileSync(join(officialRoot, "skills", "shared", "SKILL.md"), "---\nname: shared\n---\n");

  mkdirSync(join(extensionRoot, ".zcode-plugin"), { recursive: true });
  mkdirSync(join(extensionRoot, "skills", "shared"), { recursive: true });
  writeFileSync(
    join(extensionRoot, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }),
  );
  writeFileSync(join(extensionRoot, "skills", "shared", "SKILL.md"), "---\nname: shared\n---\n");

  const userConfigPath = join(tmp.path, "config.json");
  writeFileSync(
    userConfigPath,
    JSON.stringify({
      plugins: {
        enabledPlugins: {
          "demo@zcode-plugins-official": true,
          "demo@extension": true,
        },
      },
    }),
  );

  try {
    const outcome = resolveZCodePlugins({
      officialPluginRoots: [officialRoot],
      pluginStorageRoot: storageRoot,
      userConfigPath,
      workingDirectory: tmp.path,
    });
    const catalog = buildPluginReferenceCatalog(outcome.plugins);
    const officialEntry = catalog.plugins.find((entry) => entry.pluginId === "demo@zcode-plugins-official");
    const extensionEntry = catalog.plugins.find((entry) => entry.pluginId === "demo@extension");
    assert.ok(officialEntry);
    assert.ok(extensionEntry);
    assert.deepEqual(officialEntry.conflictingPluginIds, ["demo@extension"]);
    assert.deepEqual(extensionEntry.conflictingPluginIds, ["demo@zcode-plugins-official"]);
  } finally {
    tmp.cleanup();
  }
});

test("场景 16：调用已删市场协议命令返回 Method not found 错误且不崩溃", async () => {
  const server = new ZCodeProtocolAgentServer({
    createZCodeApp: () => {
      throw new Error("should not create app");
    },
  });
  const removedMethods = [
    // plugins/install 已于第 6 版以「扩展插件本地导入」新语义回归（spec G 节），不再属于已删市场命令。
    "plugins/update",
    "plugins/cancelOperation",
    "plugins/marketplace/add",
    "plugins/marketplace/remove",
    "plugins/marketplace/update",
  ];
  for (const [index, method] of removedMethods.entries()) {
    const response = await server.handleRequest({
      id: index + 1,
      method,
      params: {},
    });
    assert.ok("error" in response && response.error, `expected error for ${method}`);
    assert.equal(response.error.code, -32601);
    assert.match(response.error.message, /Method not found/);
  }
});

test("场景 17：全新环境（无 extensions、无 cache）官方插件照常播种并默认启用，扩展插件为空", () => {
  const tmp = createTempDir("fresh-env");
  const storageRoot = join(tmp.path, "plugins");
  const userConfigPath = join(tmp.path, "config.json");
  try {
    const outcome = resolveZCodePlugins({
      pluginStorageRoot: storageRoot,
      skipUserConfig: true,
      userConfigPath,
      workingDirectory: tmp.path,
    });
    const browserUse = outcome.plugins.find(
      (plugin) => plugin.id === "browser-use@zcode-plugins-official",
    );
    assert.ok(browserUse, "browser-use official plugin should be seeded in a fresh env");
    assert.equal(browserUse.source, "official");
    assert.equal(browserUse.enabled, true);
    assert.deepEqual(
      outcome.plugins.filter((plugin) => plugin.source === "extension"),
      [],
    );
  } finally {
    tmp.cleanup();
  }
});
