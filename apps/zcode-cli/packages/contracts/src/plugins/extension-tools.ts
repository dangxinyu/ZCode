// ============================================================
// Extension Tools — 扩展插件的进程内工具契约（区块 2）
// spec：apps/zcode-cli/packages/core/specs/plugin-in-process-tools.md
//
// 信任边界（E2-1 / E2-5）：进程内模块拥有 Node 全部能力，permissions 是声明性
// 风险标注而非沙箱；逐调用的硬门是注册层的 needsApproval=true 走标准权限确认。
// ============================================================

/** 扩展工具权限词表（E2-6）；词表外声明在运行时阶段拒绝加载 + 诊断。 */
export const EXTENSION_TOOL_PERMISSIONS = ["fs-read", "fs-write", "net", "process", "env-read"] as const;

export type ExtensionToolPermission = (typeof EXTENSION_TOOL_PERMISSIONS)[number];

/** `timeoutMs` 缺省值（与 MCP 工具缺省一致）。 */
export const EXTENSION_TOOL_DEFAULT_TIMEOUT_MS = 30_000;
/** `timeoutMs` 上限；声明超限被 clamp + 诊断（E2-9）。 */
export const EXTENSION_TOOL_MAX_TIMEOUT_MS = 300_000;
/** 模型可见名前缀：`ext__<pluginName>__<toolName>`，宿主保留命名空间（E2-7）。 */
export const EXTENSION_TOOL_NAME_PREFIX = "ext__";

/** 模块 execute 收到的执行上下文；signal 来自会话中断（E2-10），模块应当监听但不强制。 */
export interface ExtensionToolContext {
  signal: AbortSignal;
  workingDirectory: string;
  workspaceRoot: string;
}

/** 工具模块内单个工具的最小实现契约（E2-4）。 */
export interface ExtensionToolImplementation {
  execute(input: unknown, context: ExtensionToolContext): unknown | Promise<unknown>;
}

/** `runtime: "node-esm"` 入口模块的具名导出契约。 */
export interface ExtensionToolModule {
  tools: Record<string, ExtensionToolImplementation>;
}

/** 一个已通过声明校验与权限裁决、等待注册的工具描述符。 */
export interface ExtensionToolDescriptor {
  /** `<name>@extension`。 */
  pluginId: string;
  /** manifest name（未 sanitize）。 */
  pluginName: string;
  /** 清单声明的裸名（插件内唯一，区块 1 P7）。 */
  toolName: string;
  description: string;
  /** 已解析缺省 / clamp 后的值。 */
  timeoutMs: number;
  permissions: readonly ExtensionToolPermission[];
}

export interface ExtensionToolInvokeRequest {
  pluginId: string;
  toolName: string;
  input: unknown;
}

export interface ExtensionToolInvokeOptions {
  signal?: AbortSignal;
  workingDirectory: string;
  workspaceRoot: string;
}

/**
 * 已加载工具模块的运行时端口。由 adapters loader 在 App 构建期构造并冻结（E2-3），
 * bootstrap 注入会话运行时 deps；core 只经此端口注册与调用，不接触模块加载。
 */
export interface ExtensionToolPort {
  /** 冻结视图：Port 构建后不变；同步返回，注册路径无需异步。 */
  listTools(): readonly ExtensionToolDescriptor[];
  /** 未加载的 pluginId/toolName 组合 reject。 */
  invoke(request: ExtensionToolInvokeRequest, options: ExtensionToolInvokeOptions): Promise<unknown>;
}
