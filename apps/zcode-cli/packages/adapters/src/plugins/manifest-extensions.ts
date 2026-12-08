import { join, resolve } from "node:path";
import { z } from "zod";
import type {
  PluginDiagnostic,
  PluginManifest,
  PluginToolDeclaration,
  PluginToolsDeclaration,
  PluginUiDeclaration,
  PluginUiPanelDeclaration,
} from "@zcode/contracts";
// 区块 3：location 改按挂载点注册表裁决（U3-4）——清单校验只判 id 合法性，
// 词表 / 槽位可用性裁决仍在挂载运行时阶段，职责不合并。
import {
  EXTENSION_PANEL_APPEARANCE_MOUNT_POINTS,
  EXTENSION_PANEL_BROWSER_KIND_MOUNT_POINTS,
  EXTENSION_PANEL_LAYOUT_MOUNT_POINTS,
  EXTENSION_PANEL_MENU_LABEL_MOUNT_POINTS,
  isExtensionPanelAppearance,
  isExtensionPanelKind,
  isExtensionPanelLayout,
  isExtensionPanelMountPointId,
  isExtensionPanelScope,
  resolvePanelAssetMime,
} from "@zcode/shared";
import type {
  ExtensionPanelAppearance,
  ExtensionPanelKind,
  ExtensionPanelLayout,
  ExtensionPanelScope,
} from "@zcode/shared";
import { isRecord, resolveInside } from "./helpers.js";

// 段级结构用 Zod、条目级校验手工做：spec 要求「条目非法只丢该条目」（P5），
// 而数组元素失败会让整段 safeParse 不通过，所以 Zod 只把数组元素当 loose record 看待。
// 本包用字面量维护 schema、不引用 shared 的 zod 实例（双实例约束，见 config-file-loading.md）。

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const PANEL_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const ICON_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const PERMISSION_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MANIFEST_RELATIVE_PATH = join(".zcode-plugin", "plugin.json");

// 条目只要求「数组非空」：连元素是不是对象都交给条目级校验，非对象元素按非法条目丢弃。
const toolsSegmentSchema = z.object({
  runtime: z.enum(["node-esm"]),
  entry: z.string(),
  tools: z.array(z.unknown()).min(1),
});
const uiSegmentSchema = z.object({
  panels: z.array(z.unknown()).min(1),
  // 插件 logo（Dock / 设置页展示）：插件根内的图片相对路径。
  logo: z.unknown().optional(),
});

export interface PluginExtensionDeclarations {
  tools?: PluginToolsDeclaration;
  ui?: PluginUiDeclaration;
  diagnostics: PluginDiagnostic[];
}

export interface ParsePluginExtensionDeclarationsInput {
  manifest: Record<string, unknown>;
  rootPath: string;
}

/**
 * 解析并校验清单的 `tools` / `ui` 扩展声明段。
 * - 段级非法（结构不对、未知 runtime、entry 越界 / 非相对路径、空数组）→ 只丢该段 + warning（P4 / P6）。
 * - 条目级非法 → 只丢该条目 + warning，同段其余条目保留；重名保留首个（P5 / P7）。
 * - `entry` 只校验路径形态，不打开、不要求文件存在（P3：区块 1 只有声明语义）。
 * 两段互相独立，一段失败不影响另一段。
 */
export function parsePluginExtensionDeclarations(
  input: ParsePluginExtensionDeclarationsInput,
): PluginExtensionDeclarations {
  const diagnostics: PluginDiagnostic[] = [];
  const result: PluginExtensionDeclarations = { diagnostics };
  if (input.manifest.tools !== undefined) {
    const tools = parseToolsSegment(input.manifest.tools, input.rootPath, diagnostics);
    if (tools) result.tools = tools;
  }
  if (input.manifest.ui !== undefined) {
    const ui = parseUiSegment(input.manifest.ui, input.rootPath, diagnostics);
    if (ui) result.ui = ui;
  }
  return result;
}

export interface ApplyPluginExtensionDeclarationsInput {
  diagnostics: PluginDiagnostic[];
  manifest: Record<string, unknown>;
  /** 清单文件路径，写进诊断的 path；缺省按 `<root>/.zcode-plugin/plugin.json` 推导。 */
  manifestPath?: string;
  /** 诊断归属的插件 id；发现阶段已知时传入，便于 UI 把诊断挂到具体插件。 */
  pluginId?: string;
  rootPath: string;
}

/**
 * `readManifest` 的写回入口：把校验后的声明段写回清单，非法段从清单上摘掉，
 * 诊断追加到调用方的列表（补 manifest 路径与 pluginId）。返回校验后的两段（都缺省时为 undefined）。
 */
export function applyPluginExtensionDeclarations(
  manifest: PluginManifest,
  input: ApplyPluginExtensionDeclarationsInput,
): Pick<PluginExtensionDeclarations, "tools" | "ui"> | undefined {
  const parsed = parsePluginExtensionDeclarations(input);
  for (const diagnostic of parsed.diagnostics) {
    input.diagnostics.push({
      ...diagnostic,
      path: diagnostic.path ?? join(input.rootPath, MANIFEST_RELATIVE_PATH),
      ...(input.pluginId ? { pluginId: input.pluginId } : {}),
    });
  }
  if (parsed.tools) manifest.tools = parsed.tools;
  else delete manifest.tools;
  if (parsed.ui) manifest.ui = parsed.ui;
  else delete manifest.ui;
  if (!parsed.tools && !parsed.ui) return undefined;
  return {
    ...(parsed.tools ? { tools: parsed.tools } : {}),
    ...(parsed.ui ? { ui: parsed.ui } : {}),
  };
}

function parseToolsSegment(
  value: unknown,
  rootPath: string,
  diagnostics: PluginDiagnostic[],
): PluginToolsDeclaration | undefined {
  const parsed = toolsSegmentSchema.safeParse(value);
  if (!parsed.success) {
    pushSegmentDiagnostic(diagnostics, "plugin_tools_declaration_invalid", "Plugin tools declaration must be an object with runtime \"node-esm\", a relative entry and a non-empty tools array");
    return undefined;
  }
  const entry = resolveEntry(parsed.data.entry, rootPath);
  if (!entry) {
    pushSegmentDiagnostic(diagnostics, "plugin_tools_declaration_invalid", `Plugin tools entry must be a relative path inside the plugin root: ${parsed.data.entry}`);
    return undefined;
  }
  const tools = collectUnique(
    parsed.data.tools,
    "plugin_tool_declaration_invalid",
    diagnostics,
    parseToolDeclaration,
  );
  if (tools.length === 0) {
    pushSegmentDiagnostic(diagnostics, "plugin_tools_declaration_invalid", "Plugin tools declaration has no valid tools");
    return undefined;
  }
  return { entry, runtime: parsed.data.runtime, tools };
}

function parseUiSegment(
  value: unknown,
  rootPath: string,
  diagnostics: PluginDiagnostic[],
): PluginUiDeclaration | undefined {
  const parsed = uiSegmentSchema.safeParse(value);
  if (!parsed.success) {
    pushSegmentDiagnostic(diagnostics, "plugin_ui_declaration_invalid", "Plugin ui declaration must be an object with a non-empty panels array");
    return undefined;
  }
  // 面板 entry 越界按 P6 整段丢弃（诊断码用段级），其余条目问题只丢该条目。
  for (const rawPanel of parsed.data.panels) {
    if (!isRecord(rawPanel) || typeof rawPanel.entry !== "string") continue;
    if (!resolveInside(rootPath, rawPanel.entry.trim().replace(/^\.\//, ""))) {
      pushSegmentDiagnostic(
        diagnostics,
        "plugin_ui_declaration_invalid",
        `Plugin ui panel entry must be a relative path inside the plugin root: ${rawPanel.entry}`,
      );
      return undefined;
    }
  }
  const panels = collectUnique(
    parsed.data.panels,
    "plugin_ui_panel_declaration_invalid",
    diagnostics,
    (record) => parsePanelDeclaration(record, rootPath),
  );
  if (panels.length === 0) {
    pushSegmentDiagnostic(diagnostics, "plugin_ui_declaration_invalid", "Plugin ui declaration has no valid panels");
    return undefined;
  }
  // logo 非法只丢 logo 并告警，不影响面板挂载；路径越界或非图片扩展名都不收（与面板资源同一白名单）。
  let logo: string | undefined;
  const rawLogo = (value as Record<string, unknown>).logo;
  if (rawLogo !== undefined) {
    const logoPath = typeof rawLogo === "string" ? resolveEntry(rawLogo, rootPath) : undefined;
    // 资源白名单含 html / js / css，logo 额外要求 MIME 必须是图片。
    const logoMime = logoPath ? resolvePanelAssetMime(logoPath) : undefined;
    if (!logoPath || !logoMime?.startsWith("image/")) {
      pushSegmentDiagnostic(
        diagnostics,
        "plugin_ui_declaration_invalid",
        `Plugin ui logo must be an image path inside the plugin root: ${String(rawLogo)}`,
      );
    } else {
      logo = logoPath;
    }
  }
  return { panels, ...(logo ? { logo } : {}) };
}

function parseToolDeclaration(record: Record<string, unknown>): PluginToolDeclaration | undefined {
  const name = record.name;
  const description = record.description;
  if (typeof name !== "string" || !TOOL_NAME_PATTERN.test(name)) return undefined;
  if (typeof description !== "string" || description.trim().length === 0) return undefined;
  if (record.timeoutMs !== undefined && !isPositiveInteger(record.timeoutMs)) return undefined;
  if (record.permissions !== undefined && !isPermissionList(record.permissions)) return undefined;
  return {
    name,
    description: description.trim(),
    ...(record.timeoutMs !== undefined ? { timeoutMs: record.timeoutMs as number } : {}),
    ...(record.permissions ? { permissions: [...(record.permissions as string[])] } : {}),
  };
}

function parsePanelDeclaration(
  record: Record<string, unknown>,
  rootPath: string,
): PluginUiPanelDeclaration | undefined {
  const id = record.id;
  const title = record.title;
  if (typeof id !== "string" || !PANEL_ID_PATTERN.test(id)) return undefined;
  if (typeof title !== "string" || title.trim().length === 0) return undefined;
  // 未知 location 的面板条目拒绝（挂载点注册表是宿主声明的槽位资源，U3-4）。
  if (typeof record.location !== "string" || !isExtensionPanelMountPointId(record.location)) {
    return undefined;
  }
  if (typeof record.entry !== "string") return undefined;
  const entry = resolveEntry(record.entry, rootPath);
  if (!entry) return undefined;
  if (record.titleI18n !== undefined && !isStringRecord(record.titleI18n)) return undefined;
  if (record.permissions !== undefined && !isPermissionList(record.permissions)) return undefined;
  // 排布：仅侧边轨槽位适用（并排语义只存在于左右轨）；词表外或声明在别的槽位 → 拒载该条目。
  if (
    record.layout !== undefined &&
    (!(EXTENSION_PANEL_LAYOUT_MOUNT_POINTS as readonly string[]).includes(record.location) ||
      typeof record.layout !== "string" ||
      !isExtensionPanelLayout(record.layout))
  ) {
    return undefined;
  }
  // 展示范围：词表外拒载（scope 决定宿主是否挂载，fail-closed 同 location 策略）。
  if (
    record.scope !== undefined &&
    (typeof record.scope !== "string" || !isExtensionPanelScope(record.scope))
  ) {
    return undefined;
  }
  // 外观：仅悬浮窗槽位适用；词表外或声明在别的槽位 → 拒载该条目。
  if (
    record.appearance !== undefined &&
    (!(EXTENSION_PANEL_APPEARANCE_MOUNT_POINTS as readonly string[]).includes(record.location) ||
      typeof record.appearance !== "string" ||
      !isExtensionPanelAppearance(record.appearance))
  ) {
    return undefined;
  }
  // 面板类型：browser（网页承载区由宿主渲染）仅全页面板槽位适用；词表外或声明在
  // 别的槽位 → 拒载该条目（fail-closed 同 scope/appearance 策略）。
  if (
    record.kind !== undefined &&
    (!(EXTENSION_PANEL_BROWSER_KIND_MOUNT_POINTS as readonly string[]).includes(record.location) ||
      typeof record.kind !== "string" ||
      !isExtensionPanelKind(record.kind))
  ) {
    return undefined;
  }
  // 图标 id：只校验 kebab 形态（区块 3 图标入口槽位）；词表外 id 由 UI 投影回退，不拒载。
  if (record.icon !== undefined && (typeof record.icon !== "string" || !ICON_ID_PATTERN.test(record.icon))) {
    return undefined;
  }
  // 菜单兜底条目文案：仅会话右键菜单槽位适用（其他槽位没有「打开面板」兜底条目语义，声明即拒载）。
  if (
    (record.menuEmptyLabel !== undefined || record.menuEmptyLabelI18n !== undefined) &&
    !(EXTENSION_PANEL_MENU_LABEL_MOUNT_POINTS as readonly string[]).includes(record.location)
  ) {
    return undefined;
  }
  if (record.menuEmptyLabel !== undefined && (typeof record.menuEmptyLabel !== "string" || record.menuEmptyLabel.trim().length === 0)) {
    return undefined;
  }
  if (record.menuEmptyLabelI18n !== undefined && !isStringRecord(record.menuEmptyLabelI18n)) {
    return undefined;
  }
  return {
    id,
    location: record.location,
    entry,
    title: title.trim(),
    ...(record.icon !== undefined ? { icon: record.icon } : {}),
    ...(record.scope !== undefined ? { scope: record.scope as ExtensionPanelScope } : {}),
    ...(record.layout !== undefined ? { layout: record.layout as ExtensionPanelLayout } : {}),
    ...(record.appearance !== undefined
      ? { appearance: record.appearance as ExtensionPanelAppearance }
      : {}),
    ...(record.kind !== undefined ? { kind: record.kind as ExtensionPanelKind } : {}),
    ...(record.menuEmptyLabel !== undefined
      ? { menuEmptyLabel: record.menuEmptyLabel.trim() }
      : {}),
    ...(record.menuEmptyLabelI18n
      ? { menuEmptyLabelI18n: { ...(record.menuEmptyLabelI18n as Record<string, string>) } }
      : {}),
    ...(record.titleI18n ? { titleI18n: { ...(record.titleI18n as Record<string, string>) } } : {}),
    ...(record.permissions ? { permissions: [...(record.permissions as string[])] } : {}),
  };
}

/**
 * 条目级隔离：逐条解析，非法条目丢弃并发 warning（消息里带上条目的 name/id 便于定位）；
 * 同名重复保留首个。解析器抛错也只影响该条目。
 */
function collectUnique<T extends { name: string } | { id: string }>(
  records: unknown[],
  code: PluginDiagnostic["code"],
  diagnostics: PluginDiagnostic[],
  parse: (record: Record<string, unknown>) => T | undefined,
): T[] {
  const items: T[] = [];
  const seen = new Set<string>();
  for (const rawRecord of records) {
    if (!isRecord(rawRecord)) {
      diagnostics.push({ code, message: "Invalid declaration entry ignored: not an object", severity: "warning" });
      continue;
    }
    const record = rawRecord;
    const key = typeof record.name === "string" ? record.name : typeof record.id === "string" ? record.id : "";
    let item: T | undefined;
    try {
      item = parse(record);
    } catch {
      item = undefined;
    }
    const identity = item ? ("name" in item ? item.name : item.id) : key;
    if (!item) {
      diagnostics.push({
        code,
        message: `Invalid declaration entry ignored: ${identity || "(missing name)"}`,
        severity: "warning",
      });
      continue;
    }
    if (seen.has(identity)) {
      diagnostics.push({
        code,
        message: `Duplicate declaration name ignored, keeping the first: ${identity}`,
        severity: "warning",
      });
      continue;
    }
    seen.add(identity);
    items.push(item);
  }
  return items;
}

function pushSegmentDiagnostic(
  diagnostics: PluginDiagnostic[],
  code: PluginDiagnostic["code"],
  message: string,
): void {
  diagnostics.push({ code, message, severity: "warning" });
}

/** 相对路径且落在插件根内（不能指向插件根自身）才通过；去掉 `./` 前缀后返回规范化的相对路径。 */
function resolveEntry(rawPath: string, rootPath: string): string | undefined {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return undefined;
  const normalized = trimmed.replace(/^\.\//, "");
  if (normalized.length === 0) return undefined;
  const resolved = resolveInside(rootPath, normalized);
  if (!resolved || resolved === resolve(rootPath)) return undefined;
  return normalized;
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isPermissionList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && PERMISSION_PATTERN.test(item))
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}
