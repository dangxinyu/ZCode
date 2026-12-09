import { useMemo } from "react";
import {
  EXTENSION_UI_PERMISSIONS,
  EXTENSION_PANEL_APPEARANCES,
  EXTENSION_PANEL_KINDS,
  EXTENSION_PANEL_LAYOUTS,
  EXTENSION_PANEL_SCOPES,
  isExtensionPanelMountPointId,
  type ExtensionPanelAppearance,
  type ExtensionPanelKind,
  type ExtensionPanelLayout,
  type ExtensionPanelMountPointId,
  type ExtensionPanelScope,
  type ExtensionUiPermission,
} from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import {
  EXTENSION_SESSION_PANEL_LOCATIONS,
  useExtensionPanelSessionStore,
} from "@/extensionPanels/extensionPanelSessionStore.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";

// ============================================================
// 扩展插件 · 区块 3：面板挂载投影 hook（spec U3-4 / U3-7）。
// 唯一数据源 = pluginManagementStore 的 plugins 投影（无第二状态）：
// 只有 extension 来源且启用的插件面板参与挂载；停用 / 卸载后投影即时消失，
// 容器随之卸载（面板启停立即生效，U3-7，区别于工具的冷应用）。
// ============================================================

export interface ExtensionPanelProjection {
  pluginId: string;
  pluginName: string;
  rootPath: string;
  panelId: string;
  title: string;
  entry: string;
  location: ExtensionPanelMountPointId;
  permissions: readonly ExtensionUiPermission[];
  /** 图标入口槽位（sidebar-item / header-action）声明的宿主内置图标 id；缺席回退 puzzle。 */
  icon?: string;
  /** 展示范围（缺省 always）：session 仅会话视图挂载，draft 仅新建会话视图，always 两者。 */
  scope: ExtensionPanelScope;
  /** 排布（缺省 stack）：stack 可与其他插件并排；exclusive 必须独占该槽位。 */
  layout: ExtensionPanelLayout;
  /** 插件 logo（插件根内的图片相对路径）；无则回退宿主内置图标。 */
  logo?: string;
  /** 悬浮窗外观（缺省 window）：window 带宿主外壳 / bare 无边框多实例。 */
  appearance: ExtensionPanelAppearance;
  /** 面板类型（缺省 general）：browser 由复合浮层承接（宿主网页承载区 + 插件 chrome）。 */
  kind: ExtensionPanelKind;
  /** 会话右键菜单槽位的兜底条目文案（菜单文档缺失 / 为空时渲染）；缺席用宿主 i18n。 */
  menuEmptyLabel?: string;
  menuEmptyLabelI18n?: Record<string, string>;
}

export function resolveExtensionPanelTitle(
  panel: { title: string; titleI18n?: Record<string, string> },
  locale: string,
): string {
  return panel.titleI18n?.[locale] ?? panel.title;
}

const UI_PERMISSION_SET = new Set<string>(EXTENSION_UI_PERMISSIONS);

/** 协议投影的 permissions 是字符串数组；挂载前按词表过滤（词表外声明已在清单校验拒载）。 */
export function toExtensionUiPermissions(values: readonly string[]): ExtensionUiPermission[] {
  return values.filter((value): value is ExtensionUiPermission => UI_PERMISSION_SET.has(value));
}

export function useExtensionPanels(
  location: ExtensionPanelMountPointId,
): ExtensionPanelProjection[] {
  const plugins = usePluginManagementStore((state) => state.plugins);
  const globalHidden = useExtensionPanelSessionStore((state) => state.global);
  const { locale } = useZCodeIntl();
  return useMemo(() => {
    const projections: ExtensionPanelProjection[] = [];
    for (const plugin of plugins) {
      // P9 同源边界（与区块 2 E2-1 同型）：官方 / 存量插件的 ui 声明只展示不挂载。
      // 例外：随包内置的 UI 面板插件（web-browser，U3-19）已迁入 monorepo，走 spec 决策 9
      // 预留的「官方迁到声明段」通路——官方清单由本仓库自维护（官方缓存由 seed 原子落盘），
      // 信任面等同 extension；存量（source 非 extension/official）依旧不挂载。
      if (
        (plugin.source !== "extension" && plugin.source !== "official") ||
        !plugin.enabled ||
        !plugin.ui
      ) {
        continue;
      }
      for (const panel of plugin.ui.panels) {
        if (!isExtensionPanelMountPointId(panel.location) || panel.location !== location) continue;
        projections.push({
          pluginId: plugin.id,
          pluginName: plugin.name,
          rootPath: plugin.rootPath,
          panelId: panel.id,
          title: resolveExtensionPanelTitle(panel, locale),
          entry: panel.entry,
          location,
          permissions: toExtensionUiPermissions(panel.permissions ?? []),
          scope:
            panel.scope && (EXTENSION_PANEL_SCOPES as readonly string[]).includes(panel.scope)
              ? panel.scope
              : "always",
          layout:
            panel.layout && (EXTENSION_PANEL_LAYOUTS as readonly string[]).includes(panel.layout)
              ? panel.layout
              : "stack",
          appearance:
            panel.appearance &&
            (EXTENSION_PANEL_APPEARANCES as readonly string[]).includes(panel.appearance)
              ? panel.appearance
              : "window",
          kind:
            panel.kind && (EXTENSION_PANEL_KINDS as readonly string[]).includes(panel.kind)
              ? panel.kind
              : "general",
          ...(panel.icon !== undefined ? { icon: panel.icon } : {}),
          ...(plugin.ui.logo ? { logo: plugin.ui.logo } : {}),
          ...(panel.menuEmptyLabel !== undefined ? { menuEmptyLabel: panel.menuEmptyLabel } : {}),
          ...(panel.menuEmptyLabelI18n
            ? { menuEmptyLabelI18n: { ...panel.menuEmptyLabelI18n } }
            : {}),
        });
      }
    }
    // 全局开关（设置 → 扩展插件 → 界面部件）：非会话区槽位在这里直接过滤掉被关闭的面板，
    // 所有容器（侧栏条目 / 头部按钮 / 设置导航 / side-pane…）无需逐个接入即生效。
    // 会话区槽位（左右轨 / 输入框气泡 / 悬浮窗）不过滤——它们还要叠加会话层与独占裁决，
    // 由 extensionPanelSessionStore 的 resolveVisibleExtensionSessionPanels 统一处理。
    // 悬浮窗在新建任务页没有会话层，由悬浮层自己套全局开关。
    if (!(EXTENSION_SESSION_PANEL_LOCATIONS as readonly string[]).includes(location)) {
      return projections.filter(
        (panel) => globalHidden[extensionPanelPageKey(panel.pluginId, panel.panelId)] !== true,
      );
    }
    return projections;
  }, [globalHidden, locale, location, plugins]);
}
