import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  EXTENSION_TOOL_DEFAULT_TIMEOUT_MS,
  EXTENSION_TOOL_MAX_TIMEOUT_MS,
  EXTENSION_TOOL_PERMISSIONS,
  type ExtensionToolContext,
  type ExtensionToolDescriptor,
  type ExtensionToolImplementation,
  type ExtensionToolInvokeOptions,
  type ExtensionToolInvokeRequest,
  type ExtensionToolModule,
  type ExtensionToolPermission,
  type ExtensionToolPort,
  type Logger,
  type PluginDiagnostic,
  type PluginDiagnosticCode,
  type PluginMetadata,
  type PluginToolDeclaration,
} from "@zcode/contracts";
import { isRecord } from "./helpers.js";

// 区块 2：进程内工具加载与信任裁决（spec core/specs/plugin-in-process-tools.md）。
// 唯一裁决点（E2-1）：只有 source === "extension" 且 enabled 的插件才 import 模块；
// 官方 / inline / cache 的声明段只展示不执行。权限词表裁决也在这里（E2-6）。

export interface ExtensionToolRuntime {
  /** 0 个合格工具时缺席；port 冻结于本次加载（E2-3），不随后续启停变化。 */
  port?: ExtensionToolPort;
  descriptors: ExtensionToolDescriptor[];
  diagnostics: PluginDiagnostic[];
}

/** 区块 4：单个插件 entry `import()` 的加载预算（放弃式，L9 / L10）。 */
export const EXTENSION_TOOL_IMPORT_TIMEOUT_MS = 5_000;

export interface LoadExtensionToolRuntimeInput {
  plugins: readonly PluginMetadata[];
  logger?: Logger;
  /** 测试注入用；缺省 EXTENSION_TOOL_IMPORT_TIMEOUT_MS。 */
  importTimeoutMs?: number;
}

/**
 * 加载全部合格扩展插件的工具模块，产出可注入会话运行时的 `ExtensionToolPort`。
 * 单插件失败（权限全拒、import 失败、导出非法）只丢该插件 + warning 诊断（条目隔离的插件级版），
 * 不影响其它插件，也不抛错——App 启动不得被插件代码拖垮（E2-12）。
 */
export async function loadExtensionToolRuntime(
  input: LoadExtensionToolRuntimeInput,
): Promise<ExtensionToolRuntime> {
  const diagnostics: PluginDiagnostic[] = [];
  const descriptors: ExtensionToolDescriptor[] = [];
  const implementations = new Map<string, ExtensionToolImplementation>();

  for (const plugin of input.plugins) {
    if (plugin.source !== "extension" || !plugin.enabled) continue;
    const declaration = plugin.tools;
    if (!declaration) continue;

    const accepted = acceptDeclaredTools(plugin, declaration.tools, diagnostics);
    if (accepted.length === 0) {
      // 全部条目被拒（词表外权限等）时不 import 模块：加载即执行，能少执行一次就少一次。
      input.logger?.warn("Extension plugin has no loadable tools; module not imported", {
        pluginId: plugin.id,
      });
      continue;
    }

    let loadedModule: unknown;
    try {
      loadedModule = await importExtensionToolModule(
        join(plugin.rootPath, declaration.entry),
        input.importTimeoutMs ?? EXTENSION_TOOL_IMPORT_TIMEOUT_MS,
      );
    } catch (error) {
      pushPluginDiagnostic(
        diagnostics,
        error instanceof Error && error.message.includes("import timed out")
          ? "plugin_tools_runtime_timeout"
          : "plugin_tools_runtime_unavailable",
        plugin,
        declaration.entry,
        `Failed to import extension tools entry: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      input.logger?.warn("Failed to import extension tools entry", {
        pluginId: plugin.id,
        entry: declaration.entry,
      });
      continue;
    }
    if (!isRecord(loadedModule) || !isRecord(loadedModule.tools)) {
      pushPluginDiagnostic(
        diagnostics,
        "plugin_tools_runtime_invalid",
        plugin,
        declaration.entry,
        "Extension tools module must export a tools record",
      );
      continue;
    }
    const module = loadedModule as unknown as ExtensionToolModule;

    let loadedCount = 0;
    for (const acceptedTool of accepted) {
      const implementation: unknown = module.tools[acceptedTool.toolName];
      if (!isRecord(implementation) || typeof implementation.execute !== "function") {
        pushPluginDiagnostic(
          diagnostics,
          "plugin_tools_runtime_invalid",
          plugin,
          declaration.entry,
          `Declared tool "${acceptedTool.toolName}" is missing a callable execute() in the module`,
        );
        continue;
      }
      implementations.set(
        pluginKey(plugin.id, acceptedTool.toolName),
        implementation as unknown as ExtensionToolImplementation,
      );
      descriptors.push(acceptedTool.descriptor);
      loadedCount += 1;
    }
    // manifest 是权威清单（区块 1 P3）：模块里多出的条目只警告，不注册。
    const declaredNames = new Set(declaration.tools.map((tool) => tool.name));
    for (const moduleName of Object.keys(module.tools)) {
      if (!declaredNames.has(moduleName)) {
        pushPluginDiagnostic(
          diagnostics,
          "plugin_tools_runtime_invalid",
          plugin,
          declaration.entry,
          `Undeclared module tool ignored: ${moduleName}`,
        );
      }
    }
    if (loadedCount === 0) {
      input.logger?.warn("Extension plugin exported no usable tools", { pluginId: plugin.id });
    }
  }

  const port = descriptors.length > 0
    ? createExtensionToolPort(implementations, descriptors)
    : undefined;
  return {
    ...(port ? { port } : {}),
    descriptors,
    diagnostics,
  };
}

/**
 * 区块 4 L7：URL 带 entry 内容的 sha-256 作 cache-busting。Node 按 URL 缓存 ESM 模块，
 * 同目录换内容后裸 URL 会一直命中旧实例；entry 变了 hash 变 → 新 URL → 新实例，
 * 内容不变则复用。已知边界：entry 相对 import 的同插件依赖文件不参与 hash，仍走缓存。
 * 区块 4 L9：import 加放弃式超时——只能放弃迟迟不 resolve 的加载（顶层 await 挂起），
 * 模块顶层同步死循环会占住事件循环，进程内无法防护（L10，如实标注）。
 */
async function importExtensionToolModule(entryPath: string, timeoutMs: number): Promise<unknown> {
  const digest = createHash("sha256").update(await readFile(entryPath)).digest("hex");
  const url = new URL(pathToFileURL(entryPath).href);
  url.searchParams.set("v", digest.slice(0, 16));
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      import(url.href),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Extension tools entry import timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface AcceptedExtensionTool {
  descriptor: ExtensionToolDescriptor;
  toolName: string;
}

/**
 * 权限词表（E2-6）与超时 clamp（E2-9）的条目级裁决；词表外权限拒绝该条目，同插件其余条目照常。
 */
function acceptDeclaredTools(
  plugin: PluginMetadata,
  tools: readonly PluginToolDeclaration[],
  diagnostics: PluginDiagnostic[],
): AcceptedExtensionTool[] {
  const accepted: AcceptedExtensionTool[] = [];
  for (const tool of tools) {
    // 区块 1 只约束 kebab-case 格式，词表裁决在这里（E2-6）。
    const knownPermissions: ExtensionToolPermission[] = [];
    const unknownPermissions: string[] = [];
    for (const permission of tool.permissions ?? []) {
      if (isKnownPermission(permission)) knownPermissions.push(permission);
      else unknownPermissions.push(permission);
    }
    if (unknownPermissions.length > 0) {
      pushPluginDiagnostic(
        diagnostics,
        "plugin_tools_permission_unknown",
        plugin,
        tool.name,
        `Tool "${tool.name}" declared permissions outside the vocabulary and was not loaded: ${unknownPermissions.join(", ")}`,
      );
      continue;
    }
    let timeoutMs = tool.timeoutMs ?? EXTENSION_TOOL_DEFAULT_TIMEOUT_MS;
    if (timeoutMs > EXTENSION_TOOL_MAX_TIMEOUT_MS) {
      pushPluginDiagnostic(
        diagnostics,
        "plugin_tools_timeout_clamped",
        plugin,
        tool.name,
        `Tool "${tool.name}" timeoutMs ${timeoutMs} clamped to ${EXTENSION_TOOL_MAX_TIMEOUT_MS}`,
      );
      timeoutMs = EXTENSION_TOOL_MAX_TIMEOUT_MS;
    }
    accepted.push({
      toolName: tool.name,
      descriptor: {
        pluginId: plugin.id,
        pluginName: plugin.name,
        toolName: tool.name,
        description: tool.description,
        timeoutMs,
        permissions: knownPermissions,
      },
    });
  }
  return accepted;
}

function isKnownPermission(permission: string): permission is ExtensionToolPermission {
  return (EXTENSION_TOOL_PERMISSIONS as readonly string[]).includes(permission);
}

function createExtensionToolPort(
  implementations: ReadonlyMap<string, ExtensionToolImplementation>,
  descriptors: readonly ExtensionToolDescriptor[],
): ExtensionToolPort {
  return {
    listTools: () => descriptors,
    async invoke(
      request: ExtensionToolInvokeRequest,
      options: ExtensionToolInvokeOptions,
    ): Promise<unknown> {
      const implementation = implementations.get(pluginKey(request.pluginId, request.toolName));
      if (!implementation) {
        throw new Error(
          `Extension tool is not loaded: ${request.pluginId}/${request.toolName}`,
        );
      }
      const context: ExtensionToolContext = {
        signal: options.signal ?? new AbortController().signal,
        workingDirectory: options.workingDirectory,
        workspaceRoot: options.workspaceRoot,
      };
      // async 函数体把同步抛错归一为 rejection；executor 统一 catch（E2-12）。
      return await implementation.execute(request.input, context);
    },
  };
}

function pluginKey(pluginId: string, toolName: string): string {
  return `${pluginId}::${toolName}`;
}

function pushPluginDiagnostic(
  diagnostics: PluginDiagnostic[],
  code: PluginDiagnosticCode,
  plugin: PluginMetadata,
  subject: string,
  message: string,
): void {
  diagnostics.push({
    code,
    message,
    // subject 是定位线索（entry 相对路径 / 工具名），不是文件路径；带 pluginId 供 UI 归属。
    path: subject,
    pluginId: plugin.id,
    severity: "warning",
  });
}
