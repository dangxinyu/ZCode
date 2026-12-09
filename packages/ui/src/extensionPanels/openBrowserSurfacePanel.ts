import { EXTENSION_PANEL_KINDS } from "@zcode/shared";
import {
  extensionPanelPageKey,
  useExtensionPanelPageStore,
} from "@/extensionPanels/extensionPanelPageStore.js";
import { toExtensionUiPermissions } from "@/hooks/useExtensionPanels.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import {
  setActiveBrowserSurfaceTab,
  useExtensionBrowserSurfaceStore,
} from "@/extensionPanels/extensionBrowserSurfaceStore.js";

// U3-19 绑定回流：会话侧（状态胶囊气泡）跳回浏览器页签的唯一入口。
// 已开过浏览器浮层 → 原样复用常驻面板请求 open（同 key 幂等），再激活目标页签；
// 从未开过 → 从插件投影里现场构造 kind:"browser" 面板的 open 请求。
// 返回 false = 找不到可打开的 browser 面板（插件被停用等），调用方静默即可。
export function openBrowserSurfacePanel(tabId?: string): boolean {
  const page = useExtensionPanelPageStore.getState();
  const surface = useExtensionBrowserSurfaceStore.getState();
  let request = surface.residentPanel;
  if (!request) {
    const plugins = usePluginManagementStore.getState().plugins;
    for (const plugin of plugins) {
      // P9 通路（spec 决策 9）：随包内置 UI 面板插件（web-browser，U3-19）与 extension 同权。
      if (
        (plugin.source !== "extension" && plugin.source !== "official") ||
        !plugin.enabled ||
        !plugin.ui
      ) {
        continue;
      }
      for (const panel of plugin.ui.panels) {
        const kind =
          panel.kind && (EXTENSION_PANEL_KINDS as readonly string[]).includes(panel.kind)
            ? panel.kind
            : "general";
        if (kind !== "browser") continue;
        request = {
          key: extensionPanelPageKey(plugin.id, panel.id),
          pluginId: plugin.id,
          pluginName: plugin.name,
          panelId: panel.id,
          title: panel.title,
          entry: panel.entry,
          permissions: toExtensionUiPermissions(panel.permissions ?? []),
          rootPath: plugin.rootPath,
          ...(panel.icon !== undefined ? { icon: panel.icon } : {}),
          kind: "browser",
        };
        break;
      }
      if (request) break;
    }
  }
  if (!request) return false;
  if (page.active?.key !== request.key) {
    page.open(request);
  }
  if (tabId) {
    setActiveBrowserSurfaceTab(tabId);
  }
  return true;
}
