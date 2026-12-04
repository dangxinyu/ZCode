import type { ReactNode } from "react";
import type { IPluginManagementService } from "@zcode/services";
import { ExtensionPopoverEntry } from "@/extensionPanels/ExtensionPopoverEntry.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { cn } from "@/components/lib/utils.js";

// 区块 3：新建任务页专属的两个槽位（与 composer-strip 独立，用户拍板）。
// - draft-capsule：问候语下方，与「编排任务」标识**同排**同配方的胶囊（修复两者上下堆叠）；
// - draft-shortcut：输入框下方，与「周报总结 / PPT 制作」等快捷入口同排同配方的芯片。
// 两者点击都弹小窗（ExtensionPopoverEntry）；仅受全局开关控制（会话层只管会话区三槽位）。

function useDraftSlot(
  location: "draft-capsule" | "draft-shortcut",
  workspacePath: string | undefined,
  workspaceIdentity: string | undefined,
) {
  const items = useExtensionPanels(location);
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath,
    undefined,
    workspaceIdentity,
  );
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return { items, pluginService };
}

/**
 * 问候语下方的胶囊行：编排标识（传入的 `badge`，仅编排草稿有）与插件胶囊同一行。
 * 两者都没有时不渲染，保持原有留白。
 */
export function ExtensionDraftCapsuleRow({
  badge,
  workspacePath,
  workspaceIdentity,
}: {
  badge?: ReactNode;
  workspacePath?: string;
  workspaceIdentity?: string;
}) {
  const { items, pluginService } = useDraftSlot("draft-capsule", workspacePath, workspaceIdentity);
  if (!badge && items.length === 0) return null;
  return (
    <div
      className="relative z-10 mt-3 flex w-full flex-wrap items-center justify-center gap-2"
      data-testid="extension-draft-capsule-row"
    >
      {badge}
      {workspacePath
        ? items.map((item) => (
            <ExtensionPopoverEntry
              key={`${item.pluginId}::${item.panelId}`}
              variant="draft-capsule"
              testId="extension-draft-capsule-item"
              item={item}
              workspacePath={workspacePath}
              workspaceIdentity={workspaceIdentity}
              pluginService={pluginService}
            />
          ))
        : null}
    </div>
  );
}

/** 输入框下方的插件快捷入口行（与官方快捷入口同一配方；`className` 控制与上方的间距）。 */
export function ExtensionDraftShortcutRow({
  className,
  workspacePath,
  workspaceIdentity,
}: {
  className?: string;
  workspacePath?: string;
  workspaceIdentity?: string;
}) {
  const { items, pluginService } = useDraftSlot("draft-shortcut", workspacePath, workspaceIdentity);
  if (items.length === 0 || !workspacePath) return null;
  return (
    <div
      data-testid="extension-draft-shortcut-row"
      className={cn(
        "w-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      <div className="mx-auto flex w-max items-center gap-4">
        {items.map((item, index) => (
          <ExtensionPopoverEntry
            key={`${item.pluginId}::${item.panelId}`}
            variant="draft-shortcut"
            testId="extension-draft-shortcut-item"
            item={item}
            delayIndex={index}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            pluginService={pluginService}
          />
        ))}
      </div>
    </div>
  );
}
