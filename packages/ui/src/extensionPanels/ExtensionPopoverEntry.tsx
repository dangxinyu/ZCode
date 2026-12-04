import { useContext, useState } from "react";
import type { IPluginManagementService } from "@zcode/services";
import type { ExtensionPanelProjection } from "@/hooks/useExtensionPanels.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { StatusCapsuleContext } from "@/v4/StatusCapsule.js";
import { cn } from "@/components/lib/utils.js";

// 区块 3：通用「弹小窗入口」——一个触发器 + Popover 小窗，窗内挂沙箱面板容器
// （与左右轨同一 ExtensionPanelContainer + 消息桥），关闭即卸载（plugin-data 持久化不丢）。
// 触发器外观由 variant 决定，三个槽位共用：
// - status-capsule：会话内 composer-strip，与官方状态胶囊（处理中 / 知识库）同排同配方；
// - draft-capsule：新建任务页问候语下方，与「编排任务」标识同排同配方；
// - draft-shortcut：新建任务页输入框下方，与快捷入口芯片同排同配方。
// 在 ComposerStatusRow 内时展开身份走共享 context（一次只开一个，与官方胶囊互斥）。

type ExtensionPopoverEntryVariant = "status-capsule" | "draft-capsule" | "draft-shortcut";

/** ComposerStatusRow 的折行清单里插件气泡的 fold id（label 最先折叠）。 */
const CAPSULE_FOLD_ID = "extension";

const TRIGGER_CLASS: Record<ExtensionPopoverEntryVariant, string> = {
  // 与 StatusCapsule 触发器同一配方（官方同款圆角胶囊）。
  "status-capsule":
    "relative grid h-8 min-w-min max-w-64 shrink cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-1.5 rounded-full border-[0.5px] border-input-border bg-input bg-clip-border pl-2 pr-2.5 text-ui-base shadow-(--shadow-composer-soft) backdrop-blur-md @max-[640px]:gap-1",
  // 与 ConversationDraftEmptyState 的「编排任务」标识同一配方。
  "draft-capsule":
    "inline-flex h-auto min-w-min max-w-64 shrink cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-ui-base",
  // 与 ConversationDraftSuggestedPrompts 的快捷入口芯片同一配方。
  "draft-shortcut":
    "zcode-draft-prompt-waterfall inline-flex h-8 min-w-min max-w-64 shrink cursor-pointer items-center justify-start gap-1.5 overflow-hidden rounded-lg border border-input-border bg-input px-3 text-left text-ui-caption font-normal leading-4.5",
};

export function ExtensionPopoverEntry({
  item,
  variant,
  testId,
  workspacePath,
  workspaceIdentity,
  pluginService,
  floatingSessionId,
  delayIndex = 0,
}: {
  item: ExtensionPanelProjection;
  variant: ExtensionPopoverEntryVariant;
  testId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  pluginService: IPluginManagementService;
  /** 会话内入口必须传：悬浮实例在会话里是会话级的。 */
  floatingSessionId?: string | null;
  /** 快捷入口芯片的瀑布入场延迟序号（跟随官方芯片的节奏）。 */
  delayIndex?: number;
}) {
  const statusCapsule = useContext(StatusCapsuleContext);
  const [localOpen, setLocalOpen] = useState(false);
  const openId = `extension:${item.pluginId}::${item.panelId}`;
  const open = statusCapsule ? statusCapsule.open === openId : localOpen;
  const setOpen = (next: boolean) => {
    if (statusCapsule) statusCapsule.setOpen(next ? openId : null);
    else setLocalOpen(next);
  };
  const hideLabel = statusCapsule?.hiddenLabels.includes(CAPSULE_FOLD_ID) ?? false;
  const isStatusCapsule = variant === "status-capsule";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...(isStatusCapsule ? { "data-status-capsule": CAPSULE_FOLD_ID } : {})}
          data-testid={testId}
          data-plugin-id={item.pluginId}
          aria-label={hideLabel ? item.title : undefined}
          aria-expanded={open}
          title={item.title}
          style={
            variant === "draft-shortcut"
              ? ({
                  "--zcode-draft-prompt-waterfall-delay": `${delayIndex * 65}ms`,
                } as React.CSSProperties)
              : undefined
          }
          className={cn(
            TRIGGER_CLASS[variant],
            open && "border-selected-border bg-selected text-foreground",
            variant === "draft-capsule" && !open && "text-foreground-subtle",
          )}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            <ExtensionPanelGlyph icon={item.icon} className="size-3.5" />
          </span>
          <span
            {...(isStatusCapsule ? { "data-capsule-label": true } : {})}
            className={cn(
              "min-w-0 text-left",
              hideLabel
                ? "pointer-events-none invisible absolute w-max whitespace-nowrap"
                : "truncate whitespace-nowrap",
              variant === "draft-shortcut" && "max-w-64 text-ui-base opacity-70",
            )}
          >
            {item.title}
          </span>
        </button>
      </PopoverTrigger>
      {open ? (
        <PopoverContent
          side="top"
          align="center"
          collisionPadding={12}
          data-testid={`${testId}-popover`}
          // 小窗尺寸：记笔记场景 320×288；面板容器自带加载 / 失败 / 超时占位。
          className="h-72 w-80 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl p-1"
        >
          <ExtensionPanelContainer
            pluginId={item.pluginId}
            pluginName={item.pluginName}
            panelId={item.panelId}
            title={item.title}
            entry={item.entry}
            permissions={item.permissions}
            rootPath={item.rootPath}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            pluginService={pluginService}
            floatingSessionId={floatingSessionId}
            // 面板可主动关掉这个小窗（桥的 host/close-panel，如选择页选完即关）。
            onClose={() => setOpen(false)}
          />
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
