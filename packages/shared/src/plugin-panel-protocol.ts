import { z } from "zod";

// ============================================================
// 扩展插件 · 区块 3：UI 沙箱面板桥协议与挂载点注册表。
// spec: packages/ui/specs/plugin-ui-sandbox.md（U3-4 / U3-10 / U3-13）。
// 唯一真源在本文件：UI 只能依赖 @zcode/shared，contracts（清单校验）经既有
// contracts → shared 依赖引用，adapters / bootstrap / ui 三侧共用同一常量。
// ============================================================

// ── 挂载点注册表：宿主声明的槽位通用资源（P15），插件清单 location 只能引用表内 id。
// 新增槽位 = 扩枚举 + 宿主新增一个容器组件；清单结构与既有插件零改动。──

export const EXTENSION_PANEL_MOUNT_POINT_IDS = [
  "side-pane",
  "settings-section",
  "sidebar-item",
  "composer-strip",
  // v1 第二批落地：头部动作按钮（用户 2026-12-03 圈选的小图标入口位）。
  "header-action",
  // v1 第三批落地（用户 2026-12-03「为了自由」全量确认）：设置导航条目、侧栏上下
  // 图标入口、会话左右留白挂件轨。
  "settings-nav-item",
  "sidebar-top-action",
  "sidebar-bottom-action",
  "session-left-rail",
  "session-right-rail",
  // 顶部 Dock：当前会话可用插件的开关（ExtensionSessionDock），面板投影不直接挂在此槽位。
  "top-bar-strip",
  // 会话右键菜单槽位：任务列表项右键 / 头部「更多」菜单里的插件条目（含二级子菜单）。
  // 菜单本身不挂沙箱 iframe——条目内容由插件经 plugin-data 存储的菜单文档驱动（见
  // pluginPanelSessionMenuDocSchema），点击「打开面板」类条目才以全页浮层挂载面板容器。
  "session-context-menu",
  // 新建任务页专属（与 composer-strip 独立——不同位置可以是不同功能，用户拍板）：
  // 问候语下方与「编排任务」标识同排的胶囊；输入框下方与快捷入口同排的芯片。
  "draft-capsule",
  "draft-shortcut",
  // 悬浮窗：叠在界面之上、可拖动可拉伸的小窗（位置不占布局）；新建任务页与会话页共用，
  // 由 scope 决定出现在哪边（draft 全局一份 / session 会话级一份）。
  "floating",
] as const;
export type ExtensionPanelMountPointId = (typeof EXTENSION_PANEL_MOUNT_POINT_IDS)[number];

export interface ExtensionPanelMountPoint {
  id: ExtensionPanelMountPointId;
  /** 承载端：desktop=桌面 app；web-mobile=Web / 手机 Web。 */
  surfaces: readonly ("desktop" | "web-mobile")[];
  /** 容器形态：tab=Side Pane 标签；detail=设置详情卡；page=主导航全页面板；strip=条带；action=图标动作按钮（点击开插件页）；rail=留白常驻挂件轨；menu=菜单条目（点击执行动作，不在槽位挂 iframe）。 */
  lifecycle: "tab" | "detail" | "page" | "strip" | "action" | "rail" | "floating" | "menu";
}

export const EXTENSION_PANEL_MOUNT_POINTS: readonly ExtensionPanelMountPoint[] = [
  { id: "side-pane", surfaces: ["desktop", "web-mobile"], lifecycle: "tab" },
  {
    id: "settings-section",
    surfaces: ["desktop", "web-mobile"],
    lifecycle: "detail",
  },
  {
    id: "sidebar-item",
    surfaces: ["desktop", "web-mobile"],
    lifecycle: "page",
  },
  {
    id: "composer-strip",
    surfaces: ["desktop", "web-mobile"],
    lifecycle: "strip",
  },
  {
    id: "header-action",
    surfaces: ["desktop", "web-mobile"],
    lifecycle: "action",
  },
  {
    id: "settings-nav-item",
    surfaces: ["desktop", "web-mobile"],
    lifecycle: "action",
  },
  { id: "sidebar-top-action", surfaces: ["desktop"], lifecycle: "action" },
  { id: "sidebar-bottom-action", surfaces: ["desktop"], lifecycle: "action" },
  { id: "session-left-rail", surfaces: ["desktop"], lifecycle: "rail" },
  { id: "session-right-rail", surfaces: ["desktop"], lifecycle: "rail" },
  { id: "session-context-menu", surfaces: ["desktop", "web-mobile"], lifecycle: "menu" },
  { id: "top-bar-strip", surfaces: ["desktop"], lifecycle: "strip" },
  { id: "draft-capsule", surfaces: ["desktop", "web-mobile"], lifecycle: "strip" },
  { id: "draft-shortcut", surfaces: ["desktop", "web-mobile"], lifecycle: "strip" },
  { id: "floating", surfaces: ["desktop", "web-mobile"], lifecycle: "floating" },
];

export function isExtensionPanelMountPointId(value: string): value is ExtensionPanelMountPointId {
  return (EXTENSION_PANEL_MOUNT_POINT_IDS as readonly string[]).includes(value);
}

// ── UI 权限词表：独立于区块 2 工具词表；授予的是面板消息桥能力面（spec U3-13）。
// 词表外声明 → 挂载运行时拒载该面板（对齐区块 2 条目隔离）；未声明 → 零能力静态面板。──

export const EXTENSION_UI_PERMISSIONS = [
  "tools",
  "plugin-data",
  "open-external",
  "panel-control",
  "workspace-context",
] as const;
export type ExtensionUiPermission = (typeof EXTENSION_UI_PERMISSIONS)[number];

// ── 桥协议常量（可推翻决策 9 的数值落点）──

/** 协议版本：握手 `ready` / `host-info` 双向携带，不一致宿主回 error，面板自行降级。 */
export const PLUGIN_PANEL_PROTOCOL_VERSION = 1;

/**
 * 图标入口槽位（sidebar-item / header-action）的宿主内置图标词表：插件清单 `icon`
 * 声明此处的 id，宿主映射到自家图标体系渲染（不开放任意图标文件，保证视觉一致，
 * spec：header-action 设计决策）。词表外 id 在 UI 投影侧回退 puzzle。
 */
export const EXTENSION_PANEL_ICONS = [
  "puzzle",
  "note",
  "folder",
  "terminal",
  "star",
  "clock",
  "wrench",
  "book",
  "list",
  "bot",
  "activity",
  "tag",
] as const;
export type ExtensionPanelIcon = (typeof EXTENSION_PANEL_ICONS)[number];

/** 头部动作按钮数量上限：头部是全局导航区，防插件刷屏（header-action 设计约束）。 */
export const EXTENSION_PANEL_HEADER_ACTION_MAX = 5;
/** 面板加载超时：`ready` 未按时到达即失败占位并销毁 iframe（U3-2）。 */
export const PLUGIN_PANEL_LOAD_TIMEOUT_MS = 10_000;
/** 面板↔宿主单条请求宿主侧超时（tool/invoke 以工具自身 timeoutMs 为准）。 */
export const PLUGIN_PANEL_REQUEST_TIMEOUT_MS = 60_000;
/** 每端口并发在途请求上限，超出直接 error（U3-12）。 */
export const PLUGIN_PANEL_MAX_INFLIGHT_REQUESTS = 8;
/** plugin-data 单插件文档总量上限（`<dataPath>/ui-panel.json`）。 */
export const PLUGIN_PANEL_DATA_MAX_BYTES = 64 * 1024;
/** 面板单资源大小上限（panelAsset / zcode-ext-panel:// 共用）。 */
export const PLUGIN_PANEL_ASSET_MAX_BYTES = 2 * 1024 * 1024;
/** 面板内容源授权 TTL（桌面 zcode-ext-panel:// registry，参照 media preview）。 */
export const PLUGIN_PANEL_SOURCE_AUTHORIZATION_TTL_MS = 30 * 60 * 1000;

/** 桌面授权文件协议（独立源 → 站点隔离 → 独立 renderer 进程，spec U3-1/U3-3）。 */
export const EXTENSION_PANEL_SCHEME = "zcode-ext-panel";

/** 面板展示范围词表（spec U3-4 scope 字段）：面板声明它应出现在哪类会话视图。 */
export const EXTENSION_PANEL_SCOPES = ["always", "session", "draft"] as const;
export type ExtensionPanelScope = (typeof EXTENSION_PANEL_SCOPES)[number];
export function isExtensionPanelScope(value: string): value is ExtensionPanelScope {
  return (EXTENSION_PANEL_SCOPES as readonly string[]).includes(value);
}

/**
 * 面板排布词表（spec U3-4 layout 字段）：同一槽位里多个插件面板能否并排。
 * - `stack`（缺省）：可以与其他插件并排，直接堆叠显示；
 * - `exclusive`：必须独占该槽位，同槽位的其他 exclusive 面板互斥（同一时刻只显示一个）。
 */
export const EXTENSION_PANEL_LAYOUTS = ["stack", "exclusive"] as const;
export type ExtensionPanelLayout = (typeof EXTENSION_PANEL_LAYOUTS)[number];
/** layout 字段仅适用于这两个侧边轨槽位（其余槽位没有「并排」语义，声明即拒载）。 */
export const EXTENSION_PANEL_LAYOUT_MOUNT_POINTS = [
  "session-left-rail",
  "session-right-rail",
] as const satisfies readonly ExtensionPanelMountPointId[];
/**
 * 新建任务页与会话页共用的悬浮窗槽位：scope 在这里才有实际意义（其他槽位靠各自的宿主只在
 * 对应页面渲染来区分）。draft = 只在新建任务页（全局一份，按工作区）；session = 只在会话内
 * （会话级一份）；always = 两边都有、各管各的。
 */
export const EXTENSION_PANEL_SCOPED_MOUNT_POINTS = [
  "floating",
] as const satisfies readonly ExtensionPanelMountPointId[];
export function isExtensionPanelLayout(value: string): value is ExtensionPanelLayout {
  return (EXTENSION_PANEL_LAYOUTS as readonly string[]).includes(value);
}

/**
 * 悬浮窗外观词表（spec 第 21 条 appearance 字段）：
 * - `window`（缺省）：宿主画标题栏 / 边框，可拖动可拉伸，自动出现一个；
 * - `bare`：无边框，实例由插件通过桥创建 / 关闭 / 移动。
 */
export const EXTENSION_PANEL_APPEARANCES = ["window", "bare"] as const;
export type ExtensionPanelAppearance = (typeof EXTENSION_PANEL_APPEARANCES)[number];
/** appearance 仅适用于悬浮窗槽位（其他槽位没有「窗口外壳」语义，声明即拒载）。 */
export const EXTENSION_PANEL_APPEARANCE_MOUNT_POINTS = [
  "floating",
] as const satisfies readonly ExtensionPanelMountPointId[];
export function isExtensionPanelAppearance(value: string): value is ExtensionPanelAppearance {
  return (EXTENSION_PANEL_APPEARANCES as readonly string[]).includes(value);
}

// ── session-context-menu 槽位：菜单文档（plugin-data 存储契约）──
// 插件把菜单条目写进自己的 plugin-data，宿主按 key 读取后渲染子菜单（槽位本身不挂 iframe）：
// - 会话条目：key = `${panelId}:${taskId}`，只在该会话的菜单出现；
// - 全局条目：key = `${panelId}`，对所有会话生效（渲染在会话条目之前）。
// 读取失败 / 校验不过按「无条目」处理：菜单仍渲染宿主兜底的「打开面板」条目，坏数据不打断原生菜单。

/** 会话条目 key 的拼接约定（宿主与插件双端共同引用，禁止各自手拼漂移）。 */
export function extensionSessionMenuDataKey(panelId: string, taskId: string): string {
  return `${panelId}:${taskId}`;
}

/** 菜单条目单层最大数量（每层独立计数；总量另设上限防深树刷屏）。 */
export const EXTENSION_SESSION_MENU_MAX_ITEMS_PER_LEVEL = 32;
/** 菜单文档全树条目总量上限。 */
export const EXTENSION_SESSION_MENU_MAX_ITEMS_TOTAL = 64;
/** 子菜单嵌套层级上限（含根层；「层级不限」在 UI 上仍要有个防环/防炸的硬界）。 */
export const EXTENSION_SESSION_MENU_MAX_DEPTH = 5;
export const EXTENSION_SESSION_MENU_LABEL_MAX = 120;
export const EXTENSION_SESSION_MENU_URL_MAX = 2048;
export const EXTENSION_SESSION_MENU_ITEM_ID_MAX = 128;

/** 子菜单条目：url 存在 = 链接（宿主用默认浏览器打开）；children 非空 = 分组（递归子菜单）。 */
export const pluginPanelSessionMenuItemSchema: z.ZodType<PluginPanelSessionMenuItem> = z.lazy(
  () =>
    z
      .object({
        id: z.string().min(1).max(EXTENSION_SESSION_MENU_ITEM_ID_MAX),
        label: z.string().min(1).max(EXTENSION_SESSION_MENU_LABEL_MAX),
        url: z.string().min(1).max(EXTENSION_SESSION_MENU_URL_MAX).optional(),
        children: z.array(pluginPanelSessionMenuItemSchema).optional(),
      })
      .strict(),
);

export interface PluginPanelSessionMenuItem {
  id: string;
  label: string;
  url?: string;
  children?: PluginPanelSessionMenuItem[];
}

export const pluginPanelSessionMenuDocSchema = z
  .object({
    version: z.literal(1),
    items: z.array(pluginPanelSessionMenuItemSchema).max(EXTENSION_SESSION_MENU_MAX_ITEMS_PER_LEVEL),
  })
  .strict();
export type PluginPanelSessionMenuDoc = z.infer<typeof pluginPanelSessionMenuDocSchema>;

/** menuEmptyLabel 字段仅适用于会话右键菜单槽位（其他槽位没有「菜单兜底条目」语义，声明即拒载）。 */
export const EXTENSION_PANEL_MENU_LABEL_MOUNT_POINTS = [
  "session-context-menu",
] as const satisfies readonly ExtensionPanelMountPointId[];


function unusedIsExtensionPanelLayout(value: string): value is ExtensionPanelLayout {
  return (EXTENSION_PANEL_LAYOUTS as readonly string[]).includes(value);
}

export const PLUGIN_PANEL_METHODS = {
  toolInvoke: "tool/invoke",
  pluginDataGet: "plugin-data/get",
  pluginDataSet: "plugin-data/set",
  hostContext: "host/context",
  closePanel: "host/close-panel",
  resizePanel: "host/resize-panel",
  openExternal: "host/open-external",
  floatingOpen: "host/floating-open",
  floatingClose: "host/floating-close",
  floatingMove: "host/floating-move",
  floatingResize: "host/floating-resize",
  floatingFocus: "host/floating-focus",
} as const;
export type PluginPanelMethod = (typeof PLUGIN_PANEL_METHODS)[keyof typeof PLUGIN_PANEL_METHODS];

/** 方法 → 所需权限（词表 ↔ 能力面的唯一映射，spec U3-13 表格）。 */
export const PLUGIN_PANEL_METHOD_PERMISSIONS: Record<PluginPanelMethod, ExtensionUiPermission> = {
  "tool/invoke": "tools",
  "plugin-data/get": "plugin-data",
  "plugin-data/set": "plugin-data",
  "host/context": "workspace-context",
  "host/close-panel": "panel-control",
  "host/resize-panel": "panel-control",
  "host/floating-open": "panel-control",
  "host/floating-close": "panel-control",
  "host/floating-move": "panel-control",
  "host/floating-resize": "panel-control",
  "host/floating-focus": "panel-control",
  "host/open-external": "open-external",
};

export const PLUGIN_PANEL_BRIDGE_EVENTS = [
  "theme-changed",
  "locale-changed",
  "capabilities-changed",
] as const;
export type PluginPanelBridgeEvent = (typeof PLUGIN_PANEL_BRIDGE_EVENTS)[number];

/** 桥错误码：宿主回给面板的 error.code 取值域。 */
export const PLUGIN_PANEL_ERROR_CODES = [
  "capability-denied",
  "tool-not-found",
  "bad-request",
  "timeout",
  "version-mismatch",
  "internal",
  /** 悬浮实例的目标部件没有挂载在当前页面（被开关关闭、不属于这个视图或工作区）。 */
  "not-mounted",
] as const;
export type PluginPanelErrorCode = (typeof PLUGIN_PANEL_ERROR_CODES)[number];

// ── 桥消息帧 schema（U3-10 五种 kind；宿主侧校验全部入站消息）──

export const pluginPanelReadyFrameSchema = z
  .object({
    kind: z.literal("ready"),
    protocolVersion: z.number().int().min(1),
  })
  .strict();
export type PluginPanelReadyFrame = z.infer<typeof pluginPanelReadyFrameSchema>;

export const pluginPanelRequestFrameSchema = z
  .object({
    kind: z.literal("request"),
    id: z.string().min(1),
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .strict();
export type PluginPanelRequestFrame = z.infer<typeof pluginPanelRequestFrameSchema>;

export const pluginPanelResponseFrameSchema = z
  .object({
    kind: z.literal("response"),
    id: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.object({ code: z.string(), message: z.string() }).strict().optional(),
  })
  .strict();
export type PluginPanelResponseFrame = z.infer<typeof pluginPanelResponseFrameSchema>;

export const pluginPanelHostInfoFrameSchema = z
  .object({
    kind: z.literal("host-info"),
    protocolVersion: z.number().int().min(1),
    capabilities: z.array(z.enum(EXTENSION_UI_PERMISSIONS)),
    theme: z.enum(["light", "dark"]),
    locale: z.string().min(1),
    /** 需 workspace-context 权限时含 workspaceRoot / workingDirectory；未授权时省略。 */
    context: z.record(z.string(), z.string()).optional(),
    /** 无边框悬浮实例文档专有：本实例 id（spec 第 21 条）。普通面板省略。 */
    instanceId: z.string().min(1).optional(),
  })
  .strict();
export type PluginPanelHostInfoFrame = z.infer<typeof pluginPanelHostInfoFrameSchema>;

export const pluginPanelEventFrameSchema = z
  .object({
    kind: z.literal("event"),
    event: z.enum(PLUGIN_PANEL_BRIDGE_EVENTS),
    payload: z.unknown().optional(),
  })
  .strict();
export type PluginPanelEventFrame = z.infer<typeof pluginPanelEventFrameSchema>;

/** 宿主侧按方法分发前的参数 schema（与能力面一一对应）。 */
export const pluginPanelToolInvokeParamsSchema = z
  .object({
    toolName: z.string().min(1),
    input: z.unknown().optional(),
  })
  .strict();
export type PluginPanelToolInvokeParams = z.infer<typeof pluginPanelToolInvokeParamsSchema>;

export const pluginPanelPluginDataGetParamsSchema = z.object({ key: z.string().min(1) }).strict();
export const pluginPanelPluginDataSetParamsSchema = z
  .object({ key: z.string().min(1), value: z.unknown() })
  .strict();
export const pluginPanelOpenExternalParamsSchema = z.object({ url: z.string().min(1) }).strict();
export const pluginPanelResizePanelParamsSchema = z
  .object({ width: z.number().int().positive() })
  .strict();

/** 无边框悬浮实例 id：插件自定义或宿主生成的形态约束。 */
export const PLUGIN_PANEL_FLOATING_INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const PLUGIN_PANEL_FLOATING_MAX_INSTANCES = 32;
export const pluginPanelFloatingOpenParamsSchema = z
  .object({
    panelId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    width: z.number().int().min(48).max(1200),
    height: z.number().int().min(48).max(1200),
    id: z.string().regex(PLUGIN_PANEL_FLOATING_INSTANCE_ID_PATTERN).optional(),
  })
  .strict();
export type PluginPanelFloatingOpenParams = z.infer<typeof pluginPanelFloatingOpenParamsSchema>;
export const pluginPanelFloatingCloseParamsSchema = z
  .object({ id: z.string().regex(PLUGIN_PANEL_FLOATING_INSTANCE_ID_PATTERN) })
  .strict();
export const pluginPanelFloatingMoveParamsSchema = z
  .object({
    id: z.string().regex(PLUGIN_PANEL_FLOATING_INSTANCE_ID_PATTERN),
    /** 相对位移：面板不知道自己在容器里的绝对坐标（宿主只渲染、不下发位置）。 */
    dx: z.number().finite(),
    dy: z.number().finite(),
  })
  .strict();

export const pluginPanelFloatingResizeParamsSchema = z
  .object({
    id: z.string().regex(PLUGIN_PANEL_FLOATING_INSTANCE_ID_PATTERN),
    /** 尺寸增量（px），同样不依赖面板知道自己的绝对尺寸。 */
    dw: z.number().finite(),
    dh: z.number().finite(),
    /**
     * 被拖动的角（缺省 se：右下角在动、左上角不动）。从左 / 上边缘拉伸时传 nw / sw / ne，
     * 宿主同步平移位置，对角保持不动——面板不知道自己的绝对坐标，自己做不了这一步。
     */
    anchor: z.enum(["se", "sw", "ne", "nw"]).optional(),
  })
  .strict();
export const pluginPanelFloatingFocusParamsSchema = z
  .object({ id: z.string().regex(PLUGIN_PANEL_FLOATING_INSTANCE_ID_PATTERN) })
  .strict();
export const PLUGIN_PANEL_FLOATING_MIN_SIZE = 48;
export const PLUGIN_PANEL_FLOATING_MAX_SIZE = 2400;

/** 主题 CSS 变量快照：宿主推给面板，随 host-info / theme-changed 携带（U3-16）。 */
export type PluginPanelThemeSnapshot = Record<string, string>;

// ── 面板资产静态规则：bootstrap panelAsset/get 与桌面 zcode-ext-panel:// handler
// 共用同一套白名单 / 上限 / CSP（唯一所有者，禁止两份漂移）。──

/** 面板资产 MIME 白名单：按扩展名判定，表外扩展名一律拒绝（U3-3）。 */
export const PANEL_ASSET_MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

export function resolvePanelAssetMime(relativePath: string): string | undefined {
  const dotIndex = relativePath.lastIndexOf(".");
  if (dotIndex <= 0) return undefined;
  return PANEL_ASSET_MIME_BY_EXTENSION[relativePath.slice(dotIndex).toLowerCase()];
}

/**
 * 桌面协议响应 CSP（U3-3）：v1 面板无网络直连（connect-src 'none'），
 * 需要网络数据必须走桥 tool/invoke；同 scheme 内相对子资源放行。
 */
export const EXTENSION_PANEL_CONTENT_SECURITY_POLICY = [
  "default-src zcode-ext-panel:",
  "script-src zcode-ext-panel: 'unsafe-inline'",
  "style-src zcode-ext-panel: 'unsafe-inline'",
  "img-src zcode-ext-panel: data: blob:",
  "font-src zcode-ext-panel: data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");
