// 扩展插件本地导入安装单测（node:test，`npx tsx --test` 直跑）。
// 对应 spec plugin-manifest-extensions.md G 节（P28 / P29 / P30）。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discoverNodePluginsSync } from "../src/plugins/index.js";
import { installExtensionPluginRoot } from "../src/plugins/extension-plugins.js";
import { createTempStorageRoot, type TempStorageRoot } from "./plugin-test-fixtures.js";

const TOOL_MODULE = `export const tools = {\n  greet: { async execute() { return { hi: 1 }; } },\n};\n`;

function writeManifest(rootPath: string, name: string): void {
  mkdirSync(join(rootPath, ".zcode-plugin"), { recursive: true });
  writeFileSync(
    join(rootPath, ".zcode-plugin", "plugin.json"),
    JSON.stringify({
      description: "install probe",
      name,
      version: "1.0.0",
      tools: {
        runtime: "node-esm",
        entry: "tools.mjs",
        tools: [{ name: "greet", description: "greet" }],
      },
    }),
  );
  writeFileSync(join(rootPath, "tools.mjs"), TOOL_MODULE);
}

function createSourceDir(prefix: string, name: string): { cleanup: () => void; path: string } {
  const path = mkdtempSync(join(tmpdir(), `zc-install-src-${prefix}-`));
  writeManifest(path, name);
  return { path, cleanup: () => rmSync(path, { force: true, recursive: true }) };
}

test("安装：校验后的目录复制进 extensions，发现通道立即可见且缺省停用", async () => {
  const storageRoot: TempStorageRoot = createTempStorageRoot("install-happy");
  const source = createSourceDir("happy", "demo-tools");
  try {
    const installed = await installExtensionPluginRoot({
      sourcePath: source.path,
      storageRoot: storageRoot.path,
      name: "demo-tools",
    });
    // 复制落点 = <storageRoot>/extensions/<name>，且不是移动（源仍在）。
    assert.equal(installed.rootPath, join(storageRoot.path, "extensions", "demo-tools"));
    assert.ok(existsSync(join(installed.rootPath, "tools.mjs")));
    assert.equal(readFileSync(join(installed.rootPath, "tools.mjs"), "utf8"), TOOL_MODULE);
    assert.ok(existsSync(source.path));
    // 发现通道按同一约定立即可见；未写 enabledPlugins = 缺省停用（P30）。
    const outcome = discoverNodePluginsSync({
      config: {
        dirs: [],
        enabled: true,
        enabledPlugins: {},
        extraKnownMarketplaces: {},
        options: {},
        suppressedBuiltins: [],
      },
      storageRoot: storageRoot.path,
      workingDirectory: storageRoot.path,
    });
    const plugin = outcome.plugins.find((candidate) => candidate.id === "demo-tools@extension");
    assert.ok(plugin);
    assert.equal(plugin.source, "extension");
    assert.equal(plugin.enabled, false);
    assert.equal(plugin.tools?.tools.length, 1);
  } finally {
    source.cleanup();
    storageRoot.cleanup();
  }
});

test("拒绝：目标已存在（重复安装）绝不覆盖", async () => {
  const storageRoot = createTempStorageRoot("install-dup");
  const source = createSourceDir("dup", "demo-tools");
  try {
    await installExtensionPluginRoot({
      sourcePath: source.path,
      storageRoot: storageRoot.path,
      name: "demo-tools",
    });
    // 改动源目录后重复安装：若误覆盖，已装副本会被换掉——这里必须拒绝。
    writeFileSync(join(source.path, "tools.mjs"), "export const tools = {};\n");
    await assert.rejects(
      installExtensionPluginRoot({
        sourcePath: source.path,
        storageRoot: storageRoot.path,
        name: "demo-tools",
      }),
      /already installed/,
    );
    assert.equal(
      readFileSync(join(storageRoot.path, "extensions", "demo-tools", "tools.mjs"), "utf8"),
      TOOL_MODULE,
    );
  } finally {
    source.cleanup();
    storageRoot.cleanup();
  }
});

test("拒绝：name 带路径分隔符或以点开头（防穿越纵深防御）", async () => {
  const storageRoot = createTempStorageRoot("install-traversal");
  const source = createSourceDir("traversal", "demo-tools");
  try {
    for (const name of ["../escape", "a/b", ".hidden"]) {
      await assert.rejects(
        installExtensionPluginRoot({
          sourcePath: source.path,
          storageRoot: storageRoot.path,
          name,
        }),
        /Invalid extension plugin name/,
      );
    }
    assert.equal(existsSync(join(storageRoot.path, "extensions")), false);
  } finally {
    source.cleanup();
    storageRoot.cleanup();
  }
});

test("拒绝：源目录不存在", async () => {
  const storageRoot = createTempStorageRoot("install-missing");
  try {
    await assert.rejects(
      installExtensionPluginRoot({
        sourcePath: join(storageRoot.path, "not-there"),
        storageRoot: storageRoot.path,
        name: "demo-tools",
      }),
      /does not exist/,
    );
  } finally {
    storageRoot.cleanup();
  }
});
