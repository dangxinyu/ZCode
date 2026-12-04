import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import type { ExtensionPanelMountPointId, ExtensionUiPermission } from "@zcode/shared";
import { useExtensionPanelHydration } from "@/hooks/useExtensionPanelHydration.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import {
  extensionPanelPageKey,
  useExtensionPanelPageStore,
} from "@/extensionPanels/extensionPanelPageStore.js";

// 区块 3（第三批）：图标入口按钮的通用实现——sidebar-top-action / sidebar-bottom-action /
// settings-nav-item 三处共用「图标按钮 → 开插件全页面板」同一语义（与 header-action 同型）。
// 设置导航条目走文字按钮形态（设置导航是文字列表），由 ExtensionSettingsNavItems 提供。

function useOpenExtensionPanelPage() {
  const open = useExtensionPanelPageStore((state) => state.open);
  return open;
}

function ExtensionIconEntryActions({
  location,
  workspacePath,
  workspaceIdentity,
  testId,
  className,
}: {
  location: Extract<ExtensionPanelMountPointId, "sidebar-top-action" | "sidebar-bottom-action">;
  workspacePath: string;
  workspaceIdentity?: string;
  testId: string;
  className?: string;
}) {
  useExtensionPanelHydration({ workspacePath, workspaceIdentity });
  const items = useExtensionPanels(location);
  const active = useExtensionPanelPageStore((state) => state.active);
  const close = useExtensionPanelPageStore((state) => state.close);
  const open = useOpenExtensionPanelPage();
  if (items.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)} data-testid={testId}>
      {items.map((item) => {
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
    </div>
  );
}

export function ExtensionSidebarTopActions({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  return (
    <ExtensionIconEntryActions
      location="sidebar-top-action"
      workspacePath={workspacePath}
      workspaceIdentity={workspaceIdentity}
      testId="extension-sidebar-top-actions"
      className="px-2"
    />
  );
}

export function ExtensionSidebarBottomActions({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  return (
    <ExtensionIconEntryActions
      location="sidebar-bottom-action"
      workspacePath={workspacePath}
      workspaceIdentity={workspaceIdentity}
      testId="extension-sidebar-bottom-actions"
      className="px-2 pb-1"
    />
  );
}

export function ExtensionSettingsNavItems({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  useExtensionPanelHydration({ workspacePath, workspaceIdentity });
  const items = useExtensionPanels("settings-nav-item");
  const active = useExtensionPanelPageStore((state) => state.active);
  const close = useExtensionPanelPageStore((state) => state.close);
  const open = useOpenExtensionPanelPage();
  if (items.length === 0) return null;
  return (
    <div
      className="mt-4 space-y-1 border-t border-border/50 pt-3"
      data-testid="extension-settings-nav-items"
    >
      {items.map((item) => {
        const key = extensionPanelPageKey(item.pluginId, item.panelId);
        const isActive = active?.key === key;
        return (
          <Button
            key={key}
            type="button"
            variant="ghost"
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
            data-icon="inline-start"
            aria-pressed={isActive}
            data-plugin-id={item.pluginId}
            size="lg"
            className={cn(
              "w-full justify-start gap-2 text-foreground hover:bg-surface-hover hover:text-foreground",
              isActive && "bg-selected text-foreground",
            )}
          >
            <ExtensionPanelGlyph icon={item.icon} className="size-4" />
            {item.title}
          </Button>
        );
      })}
    </div>
  );
}
