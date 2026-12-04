import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { EXTENSION_PANEL_HEADER_ACTION_MAX, type ExtensionUiPermission } from "@zcode/shared";
import { useExtensionPanelHydration } from "@/hooks/useExtensionPanelHydration.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import {
  extensionPanelPageKey,
  useExtensionPanelPageStore,
} from "@/extensionPanels/extensionPanelPageStore.js";

// 区块 3：头部动作按钮（header-action 槽位，用户圈选的顶部小图标入口位）。
// 数量上限 EXTENSION_PANEL_HEADER_ACTION_MAX，超出部分不渲染（头部是全局导航区，
// 不做溢出菜单——插件应把次要入口放 sidebar-item / side-pane）。
// 插入点：WorkspaceHeaderActionSection 的按钮组（刷新按钮之后）。

export function ExtensionHeaderActions({
  workspaceAbsPath,
  workspaceIdentity,
}: {
  workspaceAbsPath?: string;
  workspaceIdentity?: string;
}) {
  useExtensionPanelHydration({
    workspacePath: workspaceAbsPath,
    workspaceIdentity,
  });
  const items = useExtensionPanels("header-action");
  const active = useExtensionPanelPageStore((state) => state.active);
  const open = useExtensionPanelPageStore((state) => state.open);
  const close = useExtensionPanelPageStore((state) => state.close);
  if (items.length === 0) return null;
  return (
    <>
      {items.slice(0, EXTENSION_PANEL_HEADER_ACTION_MAX).map((item) => {
        const key = extensionPanelPageKey(item.pluginId, item.panelId);
        const isActive = active?.key === key;
        return (
          <Button
            key={key}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={item.title}
            title={item.title}
            aria-pressed={isActive}
            data-testid="extension-header-action"
            data-plugin-id={item.pluginId}
            className={cn("text-foreground-subtle", isActive && "bg-selected text-foreground")}
            onClick={() => {
              if (isActive) {
                close();
                return;
              }
              open({
                pluginId: item.pluginId,
                pluginName: item.pluginName,
                panelId: item.panelId,
                title: item.title,
                entry: item.entry,
                permissions: item.permissions as readonly ExtensionUiPermission[],
                rootPath: item.rootPath,
                icon: item.icon,
              });
            }}
          >
            <ExtensionPanelGlyph icon={item.icon} className="size-4" />
          </Button>
        );
      })}
    </>
  );
}
