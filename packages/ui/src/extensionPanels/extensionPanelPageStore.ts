import { create } from "zustand";
import type { ExtensionUiPermission } from "@zcode/shared";

// 区块 3：插件全页面板（sidebar-item / header-action 的点击归宿）的活跃页状态。
// 唯一所有者 = 本 store；侧栏条目与头部按钮直接读写（无 props 钻孔），
// 浮层宿主 ExtensionPanelPageOverlay 订阅渲染。同一面板重复 open = 原子替换。

interface ExtensionPanelPageRequest {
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
