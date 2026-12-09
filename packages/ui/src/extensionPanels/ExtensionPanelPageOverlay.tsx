import { useEffect } from "react";
import { XIcon } from "lucide-react";
import type { IPluginManagementService } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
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
}: {
  workspacePath?: string;
  workspaceIdentity?: string;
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
  // 投影为事实源：活跃页对应的插件不再「extension/official 来源且启用」时立即关闭（无第二状态）。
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
        `[extension-panel] close page (plugin ${active.pluginName} disabled or removed) panel=${active.panelId}`,
      );
      close();
    }
  }, [active, close, plugins]);

  if (!active || !workspacePath || active.kind === "browser") return null;
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return (
    <div
      // 修复依据：设置页（Mac 窄窗口 max-lg）顶部有 64px 的 [app-region:drag] 窗口拖拽条，
      // Electron 的拖拽区不会被上层的普通元素抵消（只有 no-drag 能开洞），浮层标题栏的
      // 关闭按钮会整个落在拖拽条里被吞掉点击。与 DialogContent 同款：浮层整体 no-drag。
      className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background [app-region:no-drag]"
      data-testid="extension-panel-page"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <ExtensionPanelGlyph icon={active.icon} className="size-4 text-foreground-subtle" />
        <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
          {active.title}
        </span>
        <span className="text-ui-caption text-foreground-subtle">{active.pluginName}</span>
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
          invocationContext={active.invocationContext}
          onClose={close}
        />
      </div>
      {/* 关闭按钮不放在顶条：设置页顶部两行（拖拽避让条 + 面包屑行）都是窗口拖拽区，
          顶条里的按钮点击会被吞（用户实测 Dev 版依旧点不动，根因未彻查明）。
          按用户拍板改挂在内容区右上角（标题行下方 48px 起）——那里没有任何拖拽区。
          会盖住插件文档右上角一小块，插件布局需避开该角。 */}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={intl.formatMessage({ id: "extensionPanels.closePage" })}
        data-testid="extension-panel-page-close"
        className="absolute top-12 right-3 z-10 hover:bg-surface-hover [app-region:no-drag]"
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
  );
}
