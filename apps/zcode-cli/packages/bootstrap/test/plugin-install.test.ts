// plugins/install 协议操作测试（node:test，`npx tsx --test` 直跑）。
// 对应 spec plugin-manifest-extensions.md G 节：校验→复制→缺省停用→重复安装拒绝→非法清单拒绝。
// storage 根来自 `~/.zcode/cli`（`~` 经 os.homedir() 取 $HOME），因此用例期间把 HOME 指进沙箱。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installPlugin } from "../src/zcode-protocol/plugins.js";

const TOOL_MODULE = `export const tools = {\n  greet: { async execute(input) { return { hi: input }; } },\n};\n`;

interface Sandbox {
  cleanup: () => void;
  sourcePath: string;
  workspacePath: string;
}

function createSandbox(prefix: string): Sandbox {
  const home = mkdtempSync(join(tmpdir(), `zc-plugin-install-${prefix}-`));
  const workspacePath = join(home, "ws");
  mkdirSync(workspacePath, { recursive: true });
  const sourcePath = join(home, "src", "demo-tools");
  mkdirSync(join(sourcePath, ".zcode-plugin"), { recursive: true });
  writeFileSync(
    join(sourcePath, ".zcode-plugin", "plugin.json"),
    JSON.stringify({
      description: "install probe",
      name: "demo-tools",
      version: "1.0.0",
      tools: {
        runtime: "node-esm",
        entry: "tools.mjs",
        tools: [{ name: "greet", description: "greet" }],
      },
    }),
  );
  writeFileSync(join(sourcePath, "tools.mjs"), TOOL_MODULE);
  return {
    cleanup: () => rmSync(home, { force: true, recursive: true }),
    sourcePath,
    workspacePath,
  };
}

const context = { deps: { env: {} } } as Parameters<typeof installPlugin>[0];

test("plugins/install：合法目录装进 extensions 且缺省停用；重复安装拒绝", async () => {
  const sandbox = createSandbox("happy");
  const prevHome = process.env.HOME;
  process.env.HOME = join(sandbox.sourcePath, "..", "..");
  try {
    const params = {
      workspace: { workspacePath: sandbox.workspacePath, workspaceKey: sandbox.workspacePath },
      sourcePath: sandbox.sourcePath,
    };
    const result = await installPlugin(context, params);
    assert.ok(result.plugin, "expected installed plugin info");
    assert.equal(result.plugin.id, "demo-tools@extension");
    assert.equal(result.plugin.source, "extension");
    assert.equal(result.plugin.enabled, false);
    assert.ok(result.plugin.rootPath.includes(join(".zcode", "cli", "plugins", "extensions", "demo-tools")));

    // 重复安装：adapter 拒绝抛协议错误，已装副本不变。
    await assert.rejects(installPlugin(context, params), /already installed/);
  } finally {
    process.env.HOME = prevHome;
    sandbox.cleanup();
  }
});

test("plugins/install：无清单目录拒绝安装，diagnostics 带 error 且不落盘", async () => {
  const sandbox = createSandbox("invalid");
  const prevHome = process.env.HOME;
  process.env.HOME = join(sandbox.sourcePath, "..", "..");
  try {
    const emptyDir = join(sandbox.sourcePath, "..", "empty-src");
    mkdirSync(emptyDir, { recursive: true });
    const result = await installPlugin(context, {
      workspace: { workspacePath: sandbox.workspacePath, workspaceKey: sandbox.workspacePath },
      sourcePath: emptyDir,
    });
    assert.ok(!result.plugin, "manifest-less source must not install");
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.severity === "error"),
      `expected error diagnostics, got ${JSON.stringify(result.diagnostics)}`,
    );
  } finally {
    process.env.HOME = prevHome;
    sandbox.cleanup();
  }
});
