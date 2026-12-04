// 区块 2：扩展工具注册层单测（node:test，`npx tsx --test` 直跑）。
// 对应 spec：apps/zcode-cli/packages/core/specs/plugin-in-process-tools.md 验收场景 1、2、8 + E2-7 / E2-8。
import assert from "node:assert/strict";
import test from "node:test";
import {
  EXTENSION_TOOL_MAX_TIMEOUT_MS,
  type ExtensionToolDescriptor,
  type ExtensionToolPort,
} from "@zcode/contracts";
import { createToolRegistry, type ToolRegistry } from "../src/tool/registry.js";
import {
  extensionToolRegisteredName,
  reconcileExtensionTools,
  registerExtensionTools,
} from "../src/tool/extension-tools.js";
import type { ToolEntry } from "../src/tool/types.js";

function descriptor(overrides: Partial<ExtensionToolDescriptor> = {}): ExtensionToolDescriptor {
  return {
    pluginId: "demo@extension",
    pluginName: "demo",
    toolName: "greet",
    description: "greet description",
    timeoutMs: 30_000,
    permissions: [],
    ...overrides,
  };
}

function fakePort(
  descriptors: readonly ExtensionToolDescriptor[],
  impls: Record<string, (input: unknown, context: { signal: AbortSignal }) => unknown> = {},
): ExtensionToolPort {
  return {
    listTools: () => descriptors,
    invoke: async (request, options) => {
      const impl = impls[request.toolName];
      if (!impl) throw new Error(`not loaded: ${request.toolName}`);
      return await impl(request.input, {
        signal: options.signal ?? new AbortController().signal,
      });
    },
  };
}

test("命名：ext__<plugin>__<tool>，非 [A-Za-z0-9_-] 折叠为 _", () => {
  assert.equal(
    extensionToolRegisteredName(descriptor({ pluginName: "demo", toolName: "greet" })),
    "ext__demo__greet",
  );
  assert.equal(
    extensionToolRegisteredName(descriptor({ pluginName: "a.b/c", toolName: "x" })),
    "ext__a_b_c__x",
  );
});

test("元数据映射：fs-read → readOnly/low/workspace；net+process → high/system；空 → medium/system", () => {
  const registry = createToolRegistry();
  const result = registerExtensionTools(
    registry,
    fakePort([
      descriptor({ toolName: "reader", permissions: ["fs-read"] }),
      descriptor({ toolName: "runner", permissions: ["net", "process"] }),
      descriptor({ toolName: "mystery", permissions: [] }),
      descriptor({ toolName: "envreader", permissions: ["fs-read", "env-read"] }),
    ]),
  );
  assert.deepEqual(result.registered, [
    "ext__demo__reader",
    "ext__demo__runner",
    "ext__demo__mystery",
    "ext__demo__envreader",
  ]);
  assert.equal(result.skipped.length, 0);

  const reader = registry.getMetadata("ext__demo__reader");
  assert.equal(reader?.readOnly, true);
  assert.equal(reader?.riskLevel, "low");
  assert.equal(reader?.sideEffectScope, "workspace");

  const runner = registry.getMetadata("ext__demo__runner");
  assert.equal(runner?.readOnly, false);
  assert.equal(runner?.riskLevel, "high");
  assert.equal(runner?.sideEffectScope, "system");

  // 未声明 permissions = 未知能力，保守默认（可推翻决策 2）。
  const mystery = registry.getMetadata("ext__demo__mystery");
  assert.equal(mystery?.readOnly, false);
  assert.equal(mystery?.riskLevel, "medium");
  assert.equal(mystery?.sideEffectScope, "system");

  // 纯读组混声明仍 readOnly。
  const envreader = registry.getMetadata("ext__demo__envreader");
  assert.equal(envreader?.readOnly, true);
  assert.equal(envreader?.sideEffectScope, "system");
});

test("权限确认与超时：needsApproval 恒 true、permission=extension、maxMs 兜底上限", () => {
  const registry = createToolRegistry();
  registerExtensionTools(
    registry,
    fakePort([descriptor({ toolName: "greet", timeoutMs: 30_000 })]),
  );
  const entry = registry.get("ext__demo__greet") as ToolEntry;
  assert.equal(entry.metadata.needsApproval, true);
  assert.equal(entry.permission.permission, "extension");
  assert.equal(entry.permission.needsApproval, true);
  assert.equal(entry.timeout.defaultMs, 30_000);
  assert.equal(entry.timeout.maxMs, EXTENSION_TOOL_MAX_TIMEOUT_MS);
  assert.equal(entry.timeout.allowCallOverride, false);
  assert.equal(entry.cancellation.supported, true);
  assert.equal(entry.cancellation.cleanup, "bestEffort");
});

test("调用链：handler → port.invoke，abort signal 与目录透传到模块", async () => {
  const registry = createToolRegistry();
  let observed: { signal: AbortSignal | undefined; input: unknown } = {
    signal: undefined,
    input: undefined,
  };
  const controller = new AbortController();
  registerExtensionTools(
    registry,
    fakePort([descriptor()], {
      greet: (input, context) => {
        observed = { signal: context.signal, input };
        return { echoed: input };
      },
    }),
  );
  const entry = registry.get("ext__demo__greet") as ToolEntry;
  const output = await entry.handler({ hi: 1 }, {
    abortSignal: controller.signal,
    workingDirectory: "/wd",
    workspaceRoot: "/ws",
  } as Parameters<ToolEntry["handler"]>[1]);
  assert.deepEqual(output, { echoed: { hi: 1 } });
  assert.equal(observed.signal, controller.signal);
  assert.deepEqual(observed.input, { hi: 1 });
});

test("冲突裁决：跨插件同名先到者胜；与既有非扩展工具同名跳过且原条目不变", () => {
  const registry = createToolRegistry();
  // 预置一个同名非扩展工具（模拟内建 / MCP 占位）。
  registry.register({
    capability: "builtin",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    metadata: {
      name: "ext__demo__greet",
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      riskLevel: "low",
      sideEffectScope: "none",
      needsApproval: false,
    },
    permission: { permission: "builtin", needsApproval: false, patternSources: ["none"], denyPriority: "beforeAsk" },
    resultBudget: { maxInlineBytes: 1, maxModelBytes: 1, strategy: "truncate" },
    timeout: { kind: "none" },
    cancellation: { supported: false, cleanup: "none", userVisibleMessage: "" },
    trace: { required: true, propagateToAdapters: false, recordInput: "none", recordOutput: "none" },
    handler: async () => ({ builtin: true }),
  });

  const result = registerExtensionTools(
    registry,
    fakePort([descriptor(), descriptor({ pluginId: "other@extension", pluginName: "demo" })]),
  );
  assert.deepEqual(result.registered, []);
  assert.deepEqual(
    result.skipped.map((skip) => skip.reason),
    ["conflict", "conflict"],
  );
  // 原条目未被覆盖。
  assert.equal((registry.get("ext__demo__greet") as ToolEntry).capability, "builtin");
});

test("信任边界与工具面：非 @extension 描述符拒载；allow/disallow 过滤", () => {
  const registry = createToolRegistry();
  const result = registerExtensionTools(
    registry,
    fakePort([
      descriptor({ pluginId: "demo@zcode-plugins-official", toolName: "officialTool" }),
      descriptor({ toolName: "kept" }),
      descriptor({ toolName: "blocked", pluginName: "demo2" }),
    ]),
    { disallowedTools: ["ext__demo2__blocked"] },
  );
  assert.deepEqual(result.registered, ["ext__demo__kept"]);
  assert.deepEqual(
    result.skipped.map((skip) => skip.reason),
    ["untrusted-source", "allowlist"],
  );
  assert.equal(registry.has("ext__demo__blocked"), false);

  const allowed = createToolRegistry();
  const allowedResult = registerExtensionTools(
    allowed,
    fakePort([descriptor({ toolName: "a" }), descriptor({ toolName: "b", pluginName: "p2" })]),
    { allowedTools: ["ext__p2__b"] },
  );
  assert.deepEqual(allowedResult.registered, ["ext__p2__b"]);
});

test("reconcile：注销目标集之外旧条目、保留无关工具、幂等、同名交接", () => {
  const registry = createToolRegistry();
  const v1 = fakePort([descriptor({ toolName: "greet" }), descriptor({ toolName: "old" })]);
  registerExtensionTools(registry, v1);
  registry.register({
    capability: "builtin",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    metadata: {
      name: "bash",
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      riskLevel: "low",
      sideEffectScope: "none",
      needsApproval: false,
    },
    permission: { permission: "builtin", needsApproval: false, patternSources: ["none"], denyPriority: "beforeAsk" },
    resultBudget: { maxInlineBytes: 1, maxModelBytes: 1, strategy: "truncate" },
    timeout: { kind: "none" },
    cancellation: { supported: false, cleanup: "none", userVisibleMessage: "" },
    trace: { required: true, propagateToAdapters: false, recordInput: "none", recordOutput: "none" },
    handler: async () => ({}),
  });

  // 停用 old：目标集只剩 greet。同名交接：new-demo 接管 greet。
  const v2 = fakePort([
    descriptor({ pluginId: "new-demo@extension", pluginName: "new-demo", toolName: "greet" }),
  ]);
  const first = reconcileExtensionTools(registry, v2);
  // 新插件接管后注册名不同：旧插件的 greet 与 old 一并注销。
  assert.deepEqual(first.removed.sort(), ["ext__demo__greet", "ext__demo__old"]);
  assert.deepEqual(first.registered, ["ext__new-demo__greet"]);
  assert.equal(registry.has("ext__demo__old"), false);
  assert.equal(registry.has("ext__new-demo__greet"), true);
  assert.equal(registry.has("bash"), true);

  // 幂等：同一目标集再来一次，零注销。
  const second = reconcileExtensionTools(registry, v2);
  assert.deepEqual(second.removed, []);
  assert.deepEqual(second.registered, ["ext__new-demo__greet"]);

  // 卸载全部：目标集空 → 扩展工具清空，bash 保留。
  const third = reconcileExtensionTools(registry, fakePort([]));
  assert.deepEqual(third.removed.sort(), ["ext__new-demo__greet"]);
  assert.equal(registry.has("bash"), true);
  assert.equal(registry.list().includes("bash"), true);
});

test("reconcile：与既有非扩展工具同名 → 跳过且原条目不变", () => {
  const registry = createToolRegistry();
  registry.register({
    capability: "mcp",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    metadata: {
      name: "ext__demo__greet",
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      riskLevel: "low",
      sideEffectScope: "none",
      needsApproval: false,
    },
    permission: { permission: "mcp", needsApproval: false, patternSources: ["none"], denyPriority: "beforeAsk" },
    resultBudget: { maxInlineBytes: 1, maxModelBytes: 1, strategy: "truncate" },
    timeout: { kind: "none" },
    cancellation: { supported: false, cleanup: "none", userVisibleMessage: "" },
    trace: { required: true, propagateToAdapters: false, recordInput: "none", recordOutput: "none" },
    handler: async () => ({ mcp: true }),
  });
  const result = reconcileExtensionTools(registry, fakePort([descriptor()]));
  assert.deepEqual(result.registered, []);
  assert.deepEqual(result.removed, []);
  assert.equal((registry.get("ext__demo__greet") as ToolEntry).capability, "mcp");
});
