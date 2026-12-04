import { useEffect } from "react";
import { XIcon } from "lucide-react";
import type { IPluginManagementService } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import { useExtensionPanelPageStore } from "@/extensionPanels/extensionPanelPageStore.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

// 区块 3：插件全页面板浮层宿主（sidebar-item / header-action 的点击归宿，spec U3-6）。
// 渲染在 workspace conversation frame 内（relative 容器的 absolute inset 覆盖层），
// 覆盖会话区但保留左侧主导航——与知识库主区视图同款的空间语义。
// props 注入：由 WorkspaceShellLayout 提供 workspaceAbsPath / workspaceIdentity，
// 服务经 useWorkspaceServicesResolution 解析（UI 不直触 Repo/协议）。

const log = logger;

export function ExtensionPanelPageOverlay({
  workspacePath,
  workspaceIdentity,
  reservesHelpButton = false,
}: {
  workspacePath?: string;
  workspaceIdentity?: string;
  /**
   * 设置页把「帮助」按钮绝对定位在内容区右上角（z-50，40×40，距右 10px）并盖在本浮层
   * （z-30）之上；开启后标题栏右侧让出该区域，关闭按钮排在帮助按钮左边，两者都可点。
   */
  reservesHelpButton?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const active = useExtensionPanelPageStore((state) => state.active);
  const close = useExtensionPanelPageStore((state) => state.close);
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const plugins = usePluginManagementStore((state) => state.plugins);

  // 修复依据（U3-7）：全页面板的 active 状态此前没有所有者盯插件投影——插件被停用 / 卸载后
  // 槽位容器随投影消失，但浮层会带着沙箱 iframe 残留。这里以同一份 pluginManagementStore
  // 投影为事实源：活跃页对应的插件不再「extension 来源且启用」时立即关闭（无第二状态）。
  useEffect(() => {
    if (!active) return;
    const stillMounted = plugins.some(
      (plugin) =>
        plugin.id === active.pluginId &&
        plugin.source === "extension" &&
        plugin.enabled &&
        plugin.ui?.panels.some((panel) => panel.id === active.panelId),
    );
    if (!stillMounted) {
      log.info(
        `[extension-panel] close page (plugin ${active.pluginName} disabled or removed) panel=${active.panelId}`,
      );
      close();
    }
  }, [active, close, plugins]);

  if (!active || !workspacePath) return null;
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return (
    <div
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background"
      data-testid="extension-panel-page"
    >
      <div
        className={cn(
          "flex h-10 shrink-0 items-center gap-2 border-b border-border px-3",
          reservesHelpButton && "pr-14",
        )}
      >
        <ExtensionPanelGlyph icon={active.icon} className="size-4 text-foreground-subtle" />
        <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
          {active.title}
        </span>
        <span className="text-ui-caption text-foreground-subtle">{active.pluginName}</span>
        <div className="ml-auto">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage({ id: "extensionPanels.closePage" })}
            data-testid="extension-panel-page-close"
            onClick={() => {
              log.info(
                `[extension-panel] close page plugin=${active.pluginName} panel=${active.panelId}`,
              );
              close();
            }}
          >
            <XIcon className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <ExtensionPanelContainer
          pluginId={active.pluginId}
          pluginName={active.pluginName}
          panelId={active.panelId}
          title={active.title}
          entry={active.entry}
          permissions={active.permissions}
          rootPath={active.rootPath}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          pluginService={pluginService}
          onClose={close}
        />
      </div>
    </div>
  );
}
