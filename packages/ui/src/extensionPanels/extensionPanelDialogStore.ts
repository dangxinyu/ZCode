import { create } from "zustand";
import type { ExtensionUiPermission } from "@zcode/shared";

// 区块 3（会话右键菜单槽位）：菜单「打开面板 / 新增」兜底条目的弹窗宿主状态。
// 与全页浮层（extensionPanelPageStore）并列的轻量入口：右键菜单点「新增」应该是眼前
// 一个小弹窗，而不是把会话区整个盖掉。同一面板重复 open = 原子替换；
// invocationContext 原样并入面板 host-info 的 context（source / taskId / taskTitle）。

interface ExtensionPanelDialogRequest {
  /** `${pluginId}::${panelId}`，预留 active 态比对键（当前弹窗无按钮 active 语义）。 */
  key: string;
  pluginId: string;
  pluginName: string;
  panelId: string;
  title: string;
  entry: string;
  permissions: readonly ExtensionUiPermission[];
  rootPath: string;
  icon?: string;
  invocationContext?: Record<string, string>;
}

export function extensionPanelDialogKey(pluginId: string, panelId: string): string {
  return `${pluginId}::${panelId}`;
}

interface ExtensionPanelDialogState {
  active: ExtensionPanelDialogRequest | null;
  open: (request: Omit<ExtensionPanelDialogRequest, "key">) => void;
  close: () => void;
}

export const useExtensionPanelDialogStore = create<ExtensionPanelDialogState>((set) => ({
  active: null,
  open: (request) =>
    set({
      active: {
        ...request,
        key: extensionPanelDialogKey(request.pluginId, request.panelId),
      },
    }),
  close: () => set({ active: null }),
}));
