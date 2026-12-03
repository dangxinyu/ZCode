import {
  EXTENSION_TOOL_MAX_TIMEOUT_MS,
  EXTENSION_TOOL_NAME_PREFIX,
  type ExtensionToolDescriptor,
  type ExtensionToolPermission,
  type ExtensionToolPort,
  type JsonSchema,
  type ModelToolSideEffectScope,
  type RiskLevel,
} from "@zcode/contracts";
import { toModelVisibleMcpNamePart } from "../mcp/name.js";
import type { ToolRegistry } from "./registry.js";
import { createToolRuleNameSet } from "./tool-visibility.js";
import type { ToolEntry } from "./types.js";

// 区块 2：扩展插件进程内工具的注册唯一路径（spec core/specs/plugin-in-process-tools.md）。
// 命名、冲突裁决（E2-7）、权限→元数据映射（E2-6）、超时与取消（E2-9 / E2-10）都在这里；
// 模块加载与信任裁决在 adapters 的 extension-tool-loader，core 只面对 ExtensionToolPort。

const EXTENSION_PLUGIN_ID_SUFFIX = "@extension";
const EXTENSION_TOOL_INPUT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: true,
} satisfies JsonSchema;
const EXTENSION_TOOL_OUTPUT_JSON_SCHEMA = { type: "object" } satisfies JsonSchema;
// 清单未声明 permissions = 未知能力，按保守默认（E2-6 可推翻决策 2）。
const UNKNOWN_PERMISSION_PROFILE = {
  readOnly: false,
  riskLevel: "medium",
  sideEffectScope: "system",
} as const satisfies ToolRiskProfile;

interface ToolRiskProfile {
  readOnly: boolean;
  riskLevel: RiskLevel;
  sideEffectScope: ModelToolSideEffectScope;
}

const PERMISSION_PROFILES: Record<
  ExtensionToolPermission,
  ToolRiskProfile
> = {
  "env-read": { readOnly: true, riskLevel: "low", sideEffectScope: "system" },
  "fs-read": { readOnly: true, riskLevel: "low", sideEffectScope: "workspace" },
  "fs-write": { readOnly: false, riskLevel: "medium", sideEffectScope: "workspace" },
  net: { readOnly: false, riskLevel: "medium", sideEffectScope: "network" },
  process: { readOnly: false, riskLevel: "high", sideEffectScope: "system" },
};

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2, critical: 3 };
const SCOPE_ORDER: Record<ModelToolSideEffectScope, number> = {
  none: 0,
  session: 1,
  workspace: 2,
  git: 3,
  network: 4,
  system: 5,
  userInteraction: 6,
};

export interface ExtensionToolRegisterOptions {
  allowedTools?: readonly string[];
  disallowedTools?: readonly string[];
}

export type ExtensionToolSkipReason = "allowlist" | "conflict" | "untrusted-source";

export interface ExtensionToolSkip {
  name: string;
  pluginId: string;
  reason: ExtensionToolSkipReason;
}

export interface RegisterExtensionToolsResult {
  registered: string[];
  skipped: ExtensionToolSkip[];
}

export interface ReconcileExtensionToolsResult {
  registered: string[];
  removed: string[];
}

/**
 * 扩展工具进入 ToolRegistry 的唯一入口（E2-7），由会话运行时 initializeRuntimeTooling 调用。
 * fail-closed：目标名已被占用（内建 / MCP / 其它扩展）→ 后到者跳过，绝不覆盖；
 * 非 extension 来源的描述符拒载（对 loader 的纵深防御，E2-1）。
 */
export function registerExtensionTools(
  registry: ToolRegistry,
  port: ExtensionToolPort,
  options: ExtensionToolRegisterOptions = {},
): RegisterExtensionToolsResult {
  const allowed = options.allowedTools ? new Set(options.allowedTools) : undefined;
  const disallowed = createToolRuleNameSet(options.disallowedTools);
  const registered: string[] = [];
  const skipped: ExtensionToolSkip[] = [];

  for (const descriptor of port.listTools()) {
    const name = extensionToolRegisteredName(descriptor);
    if (!isTrustedExtensionDescriptor(descriptor)) {
      skipped.push({ name, pluginId: descriptor.pluginId, reason: "untrusted-source" });
      continue;
    }
    if (allowed && !allowed.has(name)) {
      skipped.push({ name, pluginId: descriptor.pluginId, reason: "allowlist" });
      continue;
    }
    if (disallowed?.has(name)) {
      skipped.push({ name, pluginId: descriptor.pluginId, reason: "allowlist" });
      continue;
    }
    if (registry.has(name)) {
      // 冲突裁决：先注册者胜。调用方把 skipped 折进 plugin_tools_name_conflict 诊断。
      skipped.push({ name, pluginId: descriptor.pluginId, reason: "conflict" });
      continue;
    }
    registry.register(createExtensionToolEntry(descriptor, name, port));
    registered.push(name);
  }
  return { registered, skipped };
}

/**
 * 以 `port.listTools()` 为目标集重建注册表里的扩展工具（E2-8 的幂等重建入口）。
 * 区块 2 只在 App 构建路径与测试使用；区块 4 的热应用（启停 / 卸载协议点）直接复用：
 * 重建 Port 后调本函数即可，注册层零改动。
 * 顺序敏感：先注销目标集之外的旧 `ext__` 条目，再注册目标集——这样两个插件经 sanitize
 * 折叠出的同名工具可以在重建时完成交接（旧主先退场，新主再入场）。
 */
export function reconcileExtensionTools(
  registry: ToolRegistry,
  port: ExtensionToolPort,
  options: ExtensionToolRegisterOptions = {},
): ReconcileExtensionToolsResult {
  const allowed = options.allowedTools ? new Set(options.allowedTools) : undefined;
  const disallowed = createToolRuleNameSet(options.disallowedTools);
  const desired = new Map<string, ToolEntry>();
  const registered: string[] = [];

  for (const descriptor of port.listTools()) {
    if (!isTrustedExtensionDescriptor(descriptor)) continue;
    const name = extensionToolRegisteredName(descriptor);
    if (allowed && !allowed.has(name)) continue;
    if (disallowed?.has(name)) continue;
    if (desired.has(name)) continue;
    desired.set(name, createExtensionToolEntry(descriptor, name, port));
  }

  // 归属判定：前缀 + permission 标记双条件（isExtensionOwnedEntry）。只用前缀会把
  // 碰巧叫 ext__* 的外来条目误当成自己的，reconcile 会静默覆盖 / 注销它们。
  const currentExtensionOwned = registry.list().filter((name) =>
    isExtensionOwnedEntry(registry.get(name)),
  );
  const removed: string[] = [];
  for (const name of currentExtensionOwned) {
    if (!desired.has(name)) {
      registry.unregister(name);
      removed.push(name);
    }
  }
  for (const [name, entry] of desired) {
    const existing = registry.get(name);
    if (existing !== undefined && !isExtensionOwnedEntry(existing)) continue;
    // 覆盖自己此前注册的同名条目 = 同插件的合法更新；foreign 条目上面已跳过。
    registry.register(entry, { silentDuplicateWarning: true });
    registered.push(name);
  }
  return { registered, removed };
}

/**
 * 扩展工具条目的归属判定：`ext__` 前缀是宿主保留命名空间，`permission: "extension"` 是
 * registerExtensionTools 独有的写入标记；两者同时成立才视为本注册路径的条目。
 */
function isExtensionOwnedEntry(entry: unknown): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    (entry as ToolEntry).permission?.permission === "extension"
  );
}

export function extensionToolRegisteredName(descriptor: ExtensionToolDescriptor): string {
  return `${EXTENSION_TOOL_NAME_PREFIX}${toModelVisibleMcpNamePart(descriptor.pluginName)}__${toModelVisibleMcpNamePart(descriptor.toolName)}`;
}

function isTrustedExtensionDescriptor(descriptor: ExtensionToolDescriptor): boolean {
  return descriptor.pluginId.endsWith(EXTENSION_PLUGIN_ID_SUFFIX);
}

function resolveExtensionToolRiskProfile(
  permissions: readonly ExtensionToolPermission[],
): ToolRiskProfile {
  if (permissions.length === 0) return UNKNOWN_PERMISSION_PROFILE;
  let readOnly = true;
  let riskLevel: RiskLevel = "low";
  let sideEffectScope: ModelToolSideEffectScope = "none";
  for (const permission of permissions) {
    const profile = PERMISSION_PROFILES[permission];
    if (!profile) continue;
    readOnly = readOnly && profile.readOnly;
    if (RISK_ORDER[profile.riskLevel] > RISK_ORDER[riskLevel]) riskLevel = profile.riskLevel;
    if (SCOPE_ORDER[profile.sideEffectScope] > SCOPE_ORDER[sideEffectScope]) {
      sideEffectScope = profile.sideEffectScope;
    }
  }
  return { readOnly, riskLevel, sideEffectScope };
}

function createExtensionToolEntry(
  descriptor: ExtensionToolDescriptor,
  name: string,
  port: ExtensionToolPort,
): ToolEntry {
  const profile = resolveExtensionToolRiskProfile(descriptor.permissions);
  return {
    capability: `Extension tool from plugin ${descriptor.pluginId}: ${descriptor.toolName}`,
    inputSchema: EXTENSION_TOOL_INPUT_JSON_SCHEMA,
    outputSchema: EXTENSION_TOOL_OUTPUT_JSON_SCHEMA,
    metadata: {
      concurrentSafe: false,
      destructive: false,
      description: descriptor.description,
      name,
      needsApproval: true,
      readOnly: profile.readOnly,
      riskLevel: profile.riskLevel,
      sideEffectScope: profile.sideEffectScope,
      timeoutMs: descriptor.timeoutMs,
    },
    permission: {
      permission: "extension",
      reason: `Extension tool ${name} from plugin ${descriptor.pluginId} runs plugin code inside the CLI process`,
      riskLevel: profile.riskLevel,
      sideEffectScope: profile.sideEffectScope,
      needsApproval: true,
      patternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resultBudget: {
      maxInlineBytes: 100_000,
      maxModelBytes: 50_000,
      strategy: "truncate",
      preview: { direction: "head" },
    },
    timeout: {
      defaultMs: descriptor.timeoutMs,
      maxMs: EXTENSION_TOOL_MAX_TIMEOUT_MS,
      allowCallOverride: false,
    },
    cancellation: {
      supported: true,
      cleanup: "bestEffort",
      userVisibleMessage: `Extension tool ${name} was cancelled`,
    },
    trace: {
      required: true,
      propagateToAdapters: false,
      recordInput: "summary",
      recordOutput: "summary",
    },
    handler: async (input, context) => {
      return await port.invoke(
        { pluginId: descriptor.pluginId, toolName: descriptor.toolName, input },
        {
          signal: context.abortSignal,
          workingDirectory: context.workingDirectory,
          workspaceRoot: context.workspaceRoot,
        },
      );
    },
  };
}
