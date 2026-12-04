import type { IPluginManagementService } from "@zcode/services";
import { ExtensionPopoverEntry } from "@/extensionPanels/ExtensionPopoverEntry.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import {
  extensionPanelSessionKey,
  resolveVisibleExtensionSessionPanels,
  useEffectiveExtensionPanelHidden,
} from "@/extensionPanels/extensionPanelSessionStore.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";

// 区块 3：composer-strip 槽位（仅会话内）——状态胶囊同排的插件气泡，点击弹小窗。
// 触发器与小窗实现在 ExtensionPopoverEntry；会话级开关（顶部 Dock）与 exclusive 裁决
// 走 extensionPanelSessionStore。行宽不足时 label 最先折叠（fold id = extension）。

export function ExtensionComposerStrip({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  workspacePath?: string;
  workspaceIdentity?: string;
  /** 当前会话 id（null = 新建会话草稿）：会话级开关（顶部 Dock）分键用。 */
  sessionId?: string | null;
}) {
  // composer-strip 只属于会话内（用户拍板）：新建任务页有自己独立的 draft-capsule /
  // draft-shortcut 槽位，不同位置可以是不同功能，不再靠 scope 共用同一块面板。
  const items = useExtensionPanels("composer-strip");
  const isSession = sessionId !== null && sessionId !== undefined;
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const sessionKey = extensionPanelSessionKey(workspacePath ?? "", workspaceIdentity, sessionId);
  // 生效的关闭集合：会话自己保存过用会话的，否则用全局基线。
  const hiddenPanels = useEffectiveExtensionPanelHidden(sessionKey);
  // 会话级开关（顶部 Dock）：被熄灭的面板不出气泡；exclusive 气泡同样按裁决互斥。
  const visible = resolveVisibleExtensionSessionPanels(items, hiddenPanels);
  const visibleItems = items.filter((item) =>
    visible.has(extensionPanelPageKey(item.pluginId, item.panelId)),
  );
  if (!isSession || visibleItems.length === 0 || !workspacePath) return null;
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return (
    <>
      {visibleItems.map((item) => (
        <ExtensionPopoverEntry
          key={`${item.pluginId}::${item.panelId}`}
          variant="status-capsule"
          testId="extension-composer-strip-item"
          item={item}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          pluginService={pluginService}
          floatingSessionId={sessionId}
        />
      ))}
    </>
  );
}
