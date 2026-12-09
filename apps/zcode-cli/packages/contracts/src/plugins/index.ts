import type { CustomCommandRoot } from "../commands/index.js";
import type { HookEventName, HookMatcherConfig } from "../hooks/index.js";
import type { McpServerConfig } from "../interfaces/mcp.port.js";
import type { SkillRoot } from "../skills/index.js";
import type { ExecutionContext, TraceContext } from "../tracing/tracer.js";
// 区块 3：挂载点 id 真源在 shared（UI 只能依赖 shared；contracts → shared 为既有依赖方向）。
import type {
  ExtensionPanelAppearance,
  ExtensionPanelKind,
  ExtensionPanelLayout,
  ExtensionPanelMountPointId,
  ExtensionPanelScope,
} from "@zcode/shared";

export const ZCODE_OFFICIAL_PLUGIN_MARKETPLACE = "zcode-plugins-official";
export const ZCODE_INLINE_PLUGIN_MARKETPLACE = "inline";
export const ZCODE_PLUGIN_HOST_COMMAND = "__zcode-plugin-host";
/**
 * 隐藏子命令：dynamic workflow 的沙箱子进程入口（`__zcode-dwf-child <entry path>`；argv 末位是
 * harness 写好的入口文件路径，payload 不过命令行）。
 *
 * 与 {@link ZCODE_PLUGIN_HOST_COMMAND} 同族、同机制：SEA 单文件二进制不解释 Node CLI 旗标，
 * 于是 harness 默认的 `node --max-old-space-size=… <entry>` spawn 在 SEA 下会把旗标交给严格
 * parseArgs 而必然失败。SEA 下改为自 re-exec 本二进制并由 `run.ts` 在 parseArgs **之前**分派。
 * 常量放在 contracts 而非 dynamic-workflow-runtime：后者刻意不依赖 contracts（app-free 证明），
 * 由 bootstrap 在 SEA 判定后把它作为 argsPrefix 递给 harness。
 */
export const ZCODE_DWF_CHILD_COMMAND = "__zcode-dwf-child";

export function isOfficialMarketplaceId(id: string): boolean {
  return id === ZCODE_OFFICIAL_PLUGIN_MARKETPLACE;
}

/**
 * 扩展插件通道（`<pluginStorageRoot>/extensions/<name>/` 目录发现）。
 * 作用域规则沿用现状：official → system，其余（含 extension）→ user。
 */
export type PluginSource = "official" | "inline" | "cache" | "extension";

/** 扩展声明的 marketplace 段：扩展插件 id 固定为 `<name>@extension`。 */
export const ZCODE_EXTENSION_PLUGIN_MARKETPLACE = "extension";
/** 扩展插件在 plugin storage root 下的目录名（每个子目录一个插件）。 */
export const ZCODE_EXTENSION_PLUGINS_DIR = "extensions";
export type PluginDiagnosticSeverity = "warning" | "error";

export type PluginDiagnosticCode =
  | "plugin_root_not_found"
  | "plugin_manifest_not_found"
  | "plugin_manifest_invalid"
  | "plugin_component_path_invalid"
  | "plugin_unsupported_component"
  | "plugin_skill_root_empty"
  | "plugin_mcp_read_failed"
  | "plugin_mcp_invalid"
  | "plugin_mcp_server_disabled"
  | "plugin_hook_read_failed"
  | "plugin_hook_invalid"
  | "plugin_hook_unsupported_event"
  | "plugin_dependency_invalid"
  | "plugin_dependency_missing"
  | "plugin_dependency_cycle"
  | "plugin_dependency_cross_marketplace"
  | "plugin_marketplace_invalid"
  | "plugin_marketplace_declaration_reserved"
  | "plugin_git_unavailable"
  | "plugin_archive_fetch_failed"
  | "plugin_marketplace_source_unsupported"
  | "plugin_validation_deferred"
  | "plugin_variable_missing"
  | "plugin_duplicate_id"
  | "plugin_not_found"
  | "plugin_ambiguous_name"
  | "plugin_tools_declaration_invalid"
  | "plugin_tool_declaration_invalid"
  | "plugin_ui_declaration_invalid"
  | "plugin_ui_panel_declaration_invalid"
  // 区块 2：进程内工具运行时阶段（spec core/specs/plugin-in-process-tools.md），全部 warning。
  | "plugin_tools_runtime_unavailable"
  | "plugin_tools_runtime_invalid"
  // 区块 4：entry import 超过加载预算仍未 resolve（放弃式超时，spec plugin-lifecycle L9）。
  | "plugin_tools_runtime_timeout"
  | "plugin_tools_permission_unknown"
  | "plugin_tools_timeout_clamped"
  | "plugin_tools_name_conflict";

export interface PluginUserConfigOption {
  default?: string | number | boolean;
  description?: string;
  title?: string;
  required?: boolean;
  sensitive?: boolean;
  type?: "string" | "number" | "boolean" | "directory" | "file";
}

export type PluginOptionValue = string | number | boolean;
export type PluginOptionValues = Record<string, PluginOptionValue>;

export type PluginMarketplaceSourceConfig =
  | { source: "url"; headers?: Record<string, string>; url: string }
  | { path?: string; ref?: string; repo: string; source: "github"; sparsePaths?: string[] }
  | { path?: string; ref?: string; source: "git"; sparsePaths?: string[]; url: string }
  | { package: string; source: "npm" }
  | { source: "file"; path: string }
  | { source: "directory"; path: string };

export interface PluginMarketplaceConfig {
  source: PluginMarketplaceSourceConfig;
}

export interface PluginHookDetail {
  args?: string[];
  async?: boolean;
  command: string;
  event: HookEventName;
  matcher?: string;
  runnable: boolean;
  shell?: true | string;
  sourcePath: string;
  statusMessage?: string;
  timeout?: number;
  timeoutMs?: number;
  type: "command" | "process";
}

/**
 * 详情 UI 的组件分组类型，顺序与展示一致：agent / command / skill / hook / ui / mcp / tool。
 * `ui` 与 `tool` 是扩展声明段（`manifest.ui` / `manifest.tools`）枚举出的组件，区块 1 只声明、
 * 不接运行时（运行时分别由区块 3 / 区块 2 接入）。
 */
export type PluginComponentKind = "agent" | "command" | "skill" | "hook" | "ui" | "mcp" | "tool";

export interface PluginComponentItem {
  name: string;
  /** 来自组件 frontmatter / manifest 的描述；缺失时省略，绝不伪造。 */
  description?: string;
}

export interface PluginComponentGroup {
  kind: PluginComponentKind;
  items: PluginComponentItem[];
}

/**
 * 商店信息（Store Listing）：市场目录条目携带的展示性元数据，描述"如何在商店里呈现"，
 * 不影响插件功能。字段全部可选，缺失时 UI 按降级矩阵处理（字母头像 / 隐藏区块 / 省略信息行）。
 */
export interface PluginStoreListing {
  /** 卡片/详情显示名，缺失回退插件 name slug。 */
  displayName?: string;
  displayNameI18n?: Record<string, string>;
  /** 目录条目描述的多语言版本（description 本体已有独立字段）。 */
  descriptionI18n?: Record<string, string>;
  /** icon 图片：https URL 或内置插件的本地资源路径。 */
  icon?: string;
  category?: string;
  author?: string;
  authorUrl?: string;
  homepage?: string;
  privacyPolicy?: string;
  termsOfService?: string;
  /** 详情页 hero 横幅图。 */
  heroImage?: string;
  /** 详情页示例提示词胶囊；点击后新建会话预填。 */
  examplePrompts?: string[];
  examplePromptsI18n?: Record<string, string[]>;
  /**
   * 需要付费套餐才好用：目录条目声明 `requiresPaidPlan: true`，商店卡片与详情页
   * 标题右侧展示提示图标。表达「使用条件」，不代表插件本身是收费商品，
   * 因此不参与安装门禁与计费；命名不绑定具体套餐商品名，套餐改名不会让字段过期。
   */
  requiresPaidPlan?: boolean;
}

// ============================================================
// 扩展声明段（Extension Declaration）：清单 `tools` / `ui` 两段。
// 区块 1 只有声明语义（读取 / 校验 / 枚举）；entry 只是路径，区块 1 不打开它。
// ============================================================

/** 扩展代码运行时；区块 2 可扩枚举。 */
export type PluginExtensionRuntime = "node-esm";

/** `manifest.tools` 里的单个工具条目（动作类扩展）。 */
export interface PluginToolDeclaration {
  /** /^[a-z][a-z0-9_]{0,63}$/，插件内唯一。 */
  name: string;
  /** 必填非空：详情页不伪造描述，区块 2 的模型也靠它决定何时调用。 */
  description: string;
  /** 正整数；缺省值由区块 2 定。 */
  timeoutMs?: number;
  /** kebab-case；词表由区块 2 的 spec 定义，区块 1 只约束格式。 */
  permissions?: string[];
}

export interface PluginToolsDeclaration {
  runtime: PluginExtensionRuntime;
  /** 插件根内相对路径。 */
  entry: string;
  /** 至少 1 项。 */
  tools: PluginToolDeclaration[];
}

/** `manifest.ui.panels[]` 里的单个面板条目（界面类扩展）。 */
export interface PluginUiPanelDeclaration {
  /** /^[a-z][a-z0-9-]{0,63}$/，插件内唯一。 */
  id: string;
  /** 必填非空。 */
  title: string;
  titleI18n?: Record<string, string>;
  /** 插件根内相对路径，区块 3 约定为 HTML 文档。 */
  entry: string;
  /** 面板挂载位置：挂载点注册表 id（shared EXTENSION_PANEL_MOUNT_POINTS；区块 3 治理 U3-4）。 */
  location: ExtensionPanelMountPointId;
  /** 展示范围（词表 EXTENSION_PANEL_SCOPES）：always（缺省）/ session / draft。 */
  scope?: ExtensionPanelScope;
  /** 排布（词表 EXTENSION_PANEL_LAYOUTS）：stack 可并排（缺省）/ exclusive 必须独占该槽位。 */
  layout?: ExtensionPanelLayout;
  /** 悬浮窗外观（词表 EXTENSION_PANEL_APPEARANCES）：window 带宿主外壳（缺省）/ bare 无边框多实例。 */
  appearance?: ExtensionPanelAppearance;
  /**
   * 图标入口槽位（sidebar-item / header-action）的宿主内置图标 id（shared
   * EXTENSION_PANEL_ICONS）；只校验格式，词表外 id 由 UI 投影回退，不拒载面板。
   */
  icon?: string;
  /**
   * 面板类型（词表 EXTENSION_PANEL_KINDS）：general（缺省，普通沙箱面板）/ browser
   * （浏览器面板：插件面板只出 chrome，网页像素由宿主网页承载区渲染，需声明
   * browser-control 权限）。仅 sidebar-item / header-action 可声明，其他槽位即拒载。
   */
  kind?: ExtensionPanelKind;
  /**
   * 会话右键菜单槽位（session-context-menu）的兜底条目文案：菜单文档缺失 / 为空时
   * 子菜单里仍渲染这一条（点击打开本面板）。仅该槽位可声明，其他槽位声明即拒载。
   */
  menuEmptyLabel?: string;
  menuEmptyLabelI18n?: Record<string, string>;
  /** 词表由区块 3 的 spec 定义，区块 1 只约束格式。 */
  permissions?: string[];
}

export interface PluginUiDeclaration {
  /** 至少 1 项。 */
  panels: PluginUiPanelDeclaration[];
  /** 插件 logo（插件根内的图片相对路径）：Dock 图标位与设置页展示。 */
  logo?: string;
}

export interface PluginManifest {
  agents?: unknown;
  author?: unknown;
  channels?: unknown;
  commands?: unknown;
  dependencies?: unknown;
  description?: string;
  homepage?: string;
  hooks?: unknown;
  keywords?: unknown;
  license?: string;
  lspServers?: unknown;
  mcpServers?: unknown;
  name: string;
  outputStyles?: unknown;
  repository?: string;
  settings?: unknown;
  skills?: unknown;
  /** 扩展声明段：动作类扩展；经校验后由 loader 写回，非法时段为 undefined。 */
  tools?: PluginToolsDeclaration;
  /** 扩展声明段：界面类扩展；经校验后由 loader 写回，非法时段为 undefined。 */
  ui?: PluginUiDeclaration;
  userConfig?: Record<string, PluginUserConfigOption>;
  version?: string;
}

export interface PluginConfig {
  dirs: string[];
  enabled: boolean;
  enabledPlugins: Record<string, boolean>;
  /**
   * 市场订阅已下线（P17）：该字段只作类型占位，加载与解析层必须彻底忽略残留值
   * （按未知字段处理——不报错、不生效），由这些市场安装的存量插件不再被发现。
   */
  extraKnownMarketplaces: Record<string, PluginMarketplaceConfig>;
  options: Record<string, PluginOptionValues>;
  suppressedBuiltins: string[];
}

export interface PluginMetadata {
  /** manifest（plugin.json）里的作者名，规范化为字符串；商店信息缺失时作为详情页回退。 */
  author?: string;
  /**
   * 区块 1 校验写回后的 `tools` 声明段投影；仅描述，不构成运行时资格——
   * 进程内工具的信任裁决在 loader（source === "extension" && enabled）。
   */
  tools?: PluginToolsDeclaration;
  /**
   * 区块 3 校验写回后的 `ui` 声明段投影；仅描述。沙箱挂载与桥能力裁决在 UI 宿主
   * （权限词表校验 / 交集下发，spec U3-14），此处不构成运行时资格。
   */
  ui?: PluginUiDeclaration;
  authorUrl?: string;
  commandRootCount: number;
  /**
   * 权威的组件清单（名称 + 可选描述），由 loader 在解析阶段对插件根目录枚举得出，
   * 与启用态无关。详情 UI 直接展示，无需再在 UI 侧 join Skills/Commands/Agents。
   */
  components: PluginComponentGroup[];
  configuredOptions?: PluginOptionValues;
  dataPath: string;
  declaredMcpServerNames: string[];
  description?: string;
  enabled: boolean;
  /** manifest（plugin.json）homepage；商店信息缺失时作为详情页回退。 */
  homepage?: string;
  id: string;
  manifestPath: string;
  marketplace: string;
  mcpServerNames: string[];
  name: string;
  hookDetails: PluginHookDetail[];
  rootPath: string;
  skillCount: number;
  skillRootCount: number;
  source: PluginSource;
  userConfig?: Record<string, PluginUserConfigOption>;
  version?: string;
}

export interface PluginDiagnostic {
  code: PluginDiagnosticCode;
  message: string;
  path?: string;
  pluginId?: string;
  severity: PluginDiagnosticSeverity;
}

// ============================================================
// Plugin 对话引用（@ Plugin capability hint）的身份 catalog 契约。
// 语义：catalog 在 Session（App）创建时冻结，
// 只承载身份与能力"声明"；实际注入能力每轮与 live inventory 取交集。
// ============================================================

export interface PluginReferenceCatalogEntry {
  /** 稳定 Plugin ID：`${manifest.name}@${marketplace}`，canonical plugin:// 链接的唯一身份。 */
  pluginId: string;
  /** manifest name（Skill/MCP/Subagent runtime 名字空间的基），仅用于展示与 provenance 匹配，不具权威性。 */
  name: string;
  marketplace: string;
  /** catalog 冻结时刻的启用态；disabled 条目保留用于 `disabled_in_session` 诊断，不可被引用。 */
  enabled: boolean;
  /**
   * 与本条目共享 manifest.name 的其他 enabled Plugin stable IDs。
   * 非空即 V1 fail closed 冲突：Picker 禁选、runtime 按 ambiguous 跳过，
   * 禁止 last-write-wins 或 display name 猜测。
   */
  conflictingPluginIds: string[];
  /** 身份声明的 Skill qualified names（`${name}:${skill}`）；来自组件枚举，与 live 发现解耦。 */
  skillQualifiedNames: string[];
  /** 身份声明的 namespaced MCP server names（`plugin:${name}:${server}`）。 */
  mcpServerNames: string[];
  /** 身份声明的 canonical Subagent names（`${name}:${agent}`）；来自组件枚举。 */
  subagentNames: string[];
  /**
   * Plugin 根目录，仅供 runtime 对 live Skill/Subagent 做 provenance 回溯（rootPath 前缀判定）。
   * 禁止进入 provider reminder 或协议投影——路径不属于 identifiers-only 契约。
   */
  rootPath: string;
}

export interface PluginReferenceCatalog {
  plugins: PluginReferenceCatalogEntry[];
}

export interface PluginLoadOutcome {
  commandRoots: CustomCommandRoot[];
  diagnostics: PluginDiagnostic[];
  hooks: Partial<Record<HookEventName, HookMatcherConfig[]>>;
  mcpServers: Record<string, McpServerConfig>;
  /** 商店 listing 按完整 Plugin ID 关联，供 CLI/TUI 展示；不参与运行时身份判断。 */
  pluginListingsById?: Record<string, PluginStoreListing>;
  plugins: PluginMetadata[];
  skillRoots: SkillRoot[];
}

export interface PluginDiscoverRequest {
  config: PluginConfig;
  env?: Record<string, string | undefined>;
  // bootstrap 可以把"安全到默认就开"的 official plugin id 列表传进来,
  // 让用户不必先 `zcode plugins enable` 就能用 (例如纯内容型的 skill-creator)。
  // 默认空集合, 现有 plugin (含 ios-simulator/android-emulator 这种重负载) 行为不变。
  officialPluginsEnabledByDefault?: ReadonlySet<string>;
  officialPluginRoots?: string[];
  storageRoot: string;
  trace?: TraceContext;
  workingDirectory: string;
}

export interface PluginOperationOptions {
  context?: ExecutionContext;
  signal?: AbortSignal;
}

export interface PluginPort {
  discoverPlugins(
    request: PluginDiscoverRequest,
    options?: PluginOperationOptions,
  ): Promise<PluginLoadOutcome>;
}

// 区块 2：进程内工具契约（权限词表 / 模块契约 / ExtensionToolPort）。
export * from "./extension-tools.js";
