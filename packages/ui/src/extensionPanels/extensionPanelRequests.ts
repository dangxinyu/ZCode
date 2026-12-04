// ============================================================
// 区块 3：扩展面板 side-pane 打开请求的进程内事件（spec U3-6）。
// 挂载点入口（设置详情卡、未来的侧边栏条目）与 side-pane 宿主（useAppPanels）
// 分属不同组件树，用最小事件解耦，不做 props 钻孔；订阅方唯一（useAppPanels）。
// ============================================================

interface ExtensionPanelSidePaneOpenRequest {
  pluginId: string;
  pluginName: string;
  panelId: string;
  title: string;
  entry: string;
  permissions: readonly import("@zcode/shared").ExtensionUiPermission[];
  rootPath: string;
}

type Listener = (request: ExtensionPanelSidePaneOpenRequest) => void;

const listeners = new Set<Listener>();

export function requestOpenExtensionPanelSidePane(
  request: ExtensionPanelSidePaneOpenRequest,
): void {
  for (const listener of listeners) listener(request);
}

export function subscribeOpenExtensionPanelSidePane(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
