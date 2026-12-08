import { create } from "zustand";
import type { ExtensionPanelKind, ExtensionUiPermission } from "@zcode/shared";

// 区块 3：插件全页面板（sidebar-item / header-action 的点击归宿）的活跃页状态。
// 唯一所有者 = 本 store；侧栏条目与头部按钮直接读写（无 props 钻孔），
// 浮层宿主 ExtensionPanelPageOverlay 订阅渲染。同一面板重复 open = 原子替换。
// kind:"browser" 的页面由 ExtensionBrowserPageOverlay 承接（宿主网页承载区复合宿主，
// 见 extensionBrowserSurfaceStore），普通浮层按 kind 跳过。

export interface ExtensionPanelPageRequest {
  /** `${pluginId}::${panelId}`，按钮 active 态比对键。 */
  key: string;
  pluginId: string;
  pluginName: string;
  panelId: string;
  title: string;
  entry: string;
  permissions: readonly ExtensionUiPermission[];
  rootPath: string;
  icon?: string;
  /** 面板类型（清单 kind，缺省 general）：browser 走复合宿主路由（spec U3-19）。 */
  kind?: ExtensionPanelKind;
  /**
   * 调用来源上下文（会话右键菜单等入口）：
   * 原样并入面板 host-info 的 context（source / taskId / taskTitle），面板据此定位自己
   * 被哪个会话唤起。缺省 = 无调用上下文（普通入口打开）。
   */
  invocationContext?: Record<string, string>;
}

export function extensionPanelPageKey(pluginId: string, panelId: string): string {
  return `${pluginId}::${panelId}`;
}

interface ExtensionPanelPageState {
  active: ExtensionPanelPageRequest | null;
  open: (request: Omit<ExtensionPanelPageRequest, "key">) => void;
  close: () => void;
}

export const useExtensionPanelPageStore = create<ExtensionPanelPageState>((set) => ({
  active: null,
  open: (request) =>
    set({
      active: {
        ...request,
        key: extensionPanelPageKey(request.pluginId, request.panelId),
      },
    }),
  close: () => set({ active: null }),
}));
