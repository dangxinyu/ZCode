import { useEffect } from "react";
import type { IPluginManagementService } from "@zcode/services";
import type { ExtensionUiPermission } from "@zcode/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import { useExtensionPanelDialogStore } from "@/extensionPanels/extensionPanelDialogStore.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { logger } from "@/logger.js";

// 区块 3（会话右键菜单槽位）：「打开面板 / 新增」兜底条目的弹窗宿主。
// Dialog 内挂同一个沙箱容器 ExtensionPanelContainer（桥握手 / 能力面与全页浮层同轨），
// invocationContext（source / taskId / taskTitle）并入 host-info context。
// 插件停用 / 卸载时弹窗立即关闭（U3-7 同语义，与全页浮层的活跃页守卫同型）。

const log = logger;

export function ExtensionPanelDialogLayer({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath?: string;
  workspaceIdentity?: string;
}) {
  const active = useExtensionPanelDialogStore((state) => state.active);
  const close = useExtensionPanelDialogStore((state) => state.close);
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const plugins = usePluginManagementStore((state) => state.plugins);

  useEffect(() => {
    if (!active) return;
    const stillMounted = plugins.some(
      (plugin) =>
        plugin.id === active.pluginId &&
        // P9 通路（spec 决策 9）：随包内置 UI 面板插件（web-browser，U3-19）与 extension 同权。
        (plugin.source === "extension" || plugin.source === "official") &&
        plugin.enabled &&
        plugin.ui?.panels.some((panel) => panel.id === active.panelId),
    );
    if (!stillMounted) {
      log.info(
        `[extension-panel] close dialog (plugin ${active.pluginName} disabled or removed) panel=${active.panelId}`,
      );
      close();
    }
  }, [active, close, plugins]);

  if (!active || !workspacePath) return null;
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return (
    <div data-testid="extension-panel-dialog-layer">
      <ExtensionPanelDialog
        key={active.key}
        request={active}
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        pluginService={pluginService}
        onClose={close}
      />
    </div>
  );
}

function ExtensionPanelDialog({
  request,
  workspacePath,
  workspaceIdentity,
  pluginService,
  onClose,
}: {
  request: {
    pluginId: string;
    pluginName: string;
    panelId: string;
    title: string;
    entry: string;
    permissions: readonly ExtensionUiPermission[];
    rootPath: string;
    icon?: string;
    invocationContext?: Record<string, string>;
  };
  workspacePath: string;
  workspaceIdentity?: string;
  pluginService: IPluginManagementService;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(openState) => void (openState || onClose())}>
      <DialogContent className="flex h-[440px] w-[560px] max-w-[calc(100vw-2rem)] flex-col gap-3 p-4">
        <DialogHeader className="flex-row items-center gap-2 space-y-0">
          <ExtensionPanelGlyph icon={request.icon} className="size-4 text-foreground-subtle" />
          <DialogTitle className="min-w-0 truncate text-ui-base font-medium">
            {request.title}
          </DialogTitle>
          <span className="min-w-0 truncate text-ui-caption text-foreground-subtle">
            {request.pluginName}
          </span>
        </DialogHeader>
        <div className="min-h-0 flex-1">
          <ExtensionPanelContainer
            pluginId={request.pluginId}
            pluginName={request.pluginName}
            panelId={request.panelId}
            title={request.title}
            entry={request.entry}
            permissions={request.permissions}
            rootPath={request.rootPath}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            pluginService={pluginService}
            invocationContext={request.invocationContext}
            onClose={onClose}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
