import { useEffect, useMemo } from "react";
import { isExtensionPanelMountPointId, type ExtensionPanelMountPointId } from "@zcode/shared";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import type { ExtensionSwitchPanel } from "@/extensionPanels/extensionPanelSessionStore.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  clearExtensionPanelSessionLayer,
  extensionPanelSessionKey,
  normalizeExclusiveExtensionSessionPanels,
  pruneExtensionPanelSwitches,
  resolveVisibleExtensionSessionPanels,
  setExtensionPanelEnabled,
  toggleExtensionSessionPlugin,
  useEffectiveExtensionPanelHidden,
  useExtensionPanelSessionStore,
} from "@/extensionPanels/extensionPanelSessionStore.js";
import { ExtensionPanelPartRow } from "@/extensionPanels/ExtensionPanelPartRow.js";
import { ExtensionPluginLogo } from "@/extensionPanels/ExtensionPluginLogo.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import type { ExtensionPanelProjection } from "@/hooks/useExtensionPanels.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";
import { useExtensionPanelHydration } from "@/hooks/useExtensionPanelHydration.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";

// 区块 3：顶部 Dock（top-bar-strip 槽位的宿主，用户拍板：参考 macOS 程序坞）。
// 一排图标 = 当前会话里「在会话区有面板」的插件：亮 + 下方圆点 = 任一部件开启，
// 变暗无点 = 全部关闭。点击 = 整个插件一键开 / 关；悬停弹出部件面板：逐个部件独立开关。
// 作用域（用户拍板）：这里的操作写**会话层**；全局基线在「设置 → 扩展插件 → 界面部件」
// 编辑；会话一经动过就优先用自己的那一份，可在悬停面板里「恢复跟随全局」。
// 能否并排由插件清单 layout 声明；裁决唯一事实源在 extensionPanelSessionStore。

/** 所有启用扩展插件的全部面板（轻量投影），用于开关记录的存活清理。 */
function useAllExtensionSwitchPanels(): ExtensionSwitchPanel[] {
  const plugins = usePluginManagementStore((state) => state.plugins);
  return useMemo(
    () =>
      plugins.flatMap((plugin) =>
        // P9 通路（spec 决策 9）：随包内置 UI 面板插件（web-browser，U3-19）与 extension 同权挂载。
        (plugin.source === "extension" || plugin.source === "official") &&
        plugin.enabled &&
        plugin.ui
          ? plugin.ui.panels
              .filter((panel) => isExtensionPanelMountPointId(panel.location))
              .map((panel) => ({
                pluginId: plugin.id,
                panelId: panel.id,
                // 上面 filter 已用类型守卫保证是注册表内槽位（回调间收窄会丢失，显式断言）。
                location: panel.location as ExtensionPanelMountPointId,
                layout: panel.layout ?? "stack",
              }))
          : [],
      ),
    [plugins],
  );
}

function useSessionDockPlugins(sessionId: string | null) {
  const left = useExtensionPanels("session-left-rail");
  const right = useExtensionPanels("session-right-rail");
  const strip = useExtensionPanels("composer-strip");
  // 悬浮部件在会话里归会话层管；新建任务页没有会话层（那里只看全局开关），不进这里的管辖。
  // hook 必须无条件调用：修复依据——此前写成 `sessionId !== null ? useExtensionPanels(...) : []`，
  // 新建任务页比会话里少调一次 hook，两边一切换 React 的 hook 顺序就对不上，报
  // "Cannot read properties of undefined (reading 'length')"（首次启动先落新建任务页再恢复到会话时必现）。
  // 「只在会话里纳入悬浮部件」放到返回值里判断。
  const floating = useExtensionPanels("floating");
  return sessionId !== null
    ? [...left, ...right, ...strip, ...floating]
    : [...left, ...right, ...strip];
}

interface DockPart {
  panel: ExtensionPanelProjection;
  visible: boolean;
}

interface DockPlugin {
  icon?: string;
  /** 插件 logo（清单 ui.logo）；Dock 图标位优先显示。 */
  logo?: string;
  title: string;
  parts: DockPart[];
  anyVisible: boolean;
}

export function ExtensionSessionDock({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
}) {
  const { intl } = useZCodeIntl();
  useExtensionPanelHydration({ workspacePath, workspaceIdentity });
  const panels = useSessionDockPlugins(sessionId);
  const allSwitchPanels = useAllExtensionSwitchPanels();
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath,
    undefined,
    workspaceIdentity,
  );
  const sessionKey = extensionPanelSessionKey(workspacePath, workspaceIdentity, sessionId);
  const hidden = useEffectiveExtensionPanelHidden(sessionKey);
  const hasSessionLayer = useExtensionPanelSessionStore(
    (state) => state.sessions[sessionKey] !== undefined,
  );

  // 当前视图可见的面板（scope 裁决与轨 / 气泡容器同一规则），实际可见性走同一裁决函数，
  // 再按插件归并成一枚图标（任一部件可见 = 开启）。
  const scopedPanels = panels.filter(
    (panel) =>
      panel.scope === "always" ||
      (panel.scope === "session" && sessionId !== null) ||
      (panel.scope === "draft" && sessionId === null),
  );
  const visible = resolveVisibleExtensionSessionPanels(scopedPanels, hidden);
  // 被顶掉的独占部件写成关闭状态（渲染结果不变，但状态与现实一致：再让位也不会自己冒出来）。
  useEffect(() => {
    normalizeExclusiveExtensionSessionPanels(sessionKey, scopedPanels);
  });
  // 清掉已不存在的部件记录（插件卸载 / 面板改名后的残留 key）。全局开关覆盖所有槽位，
  // 所以存活集合取所有启用扩展插件的全部面板，不只是会话区三槽位。
  const liveSwitchKeys = useMemo(
    () =>
      new Set(
        allSwitchPanels.flatMap((panel) => [extensionPanelPageKey(panel.pluginId, panel.panelId)]),
      ),
    [allSwitchPanels],
  );
  useEffect(() => {
    // 修复依据：插件列表加载完成前存活集合是空的，此时清理会把**全部**开关记录当残留抹掉
    // （实测：刷新后会话层与全局层都被清空）。没有任何带面板的插件时不清，等列表就绪再清。
    if (allSwitchPanels.length === 0) return;
    pruneExtensionPanelSwitches(liveSwitchKeys);
  }, [allSwitchPanels.length, liveSwitchKeys]);

  const plugins: DockPlugin[] = [];
  const byPlugin = new Map<string, DockPlugin>();
  for (const panel of scopedPanels) {
    const partVisible = visible.has(extensionPanelPageKey(panel.pluginId, panel.panelId));
    let entry = byPlugin.get(panel.pluginId);
    if (!entry) {
      entry = {
        icon: panel.icon,
        logo: panel.logo,
        title: panel.pluginName,
        parts: [],
        anyVisible: false,
      };
      byPlugin.set(panel.pluginId, entry);
      plugins.push(entry);
    }
    entry.parts.push({ panel, visible: partVisible });
    entry.anyVisible ||= partVisible;
  }
  if (plugins.length === 0) return null;

  return (
    <div
      data-testid="extension-session-dock"
      className={cn(
        "pointer-events-auto absolute left-1/2 top-1/2 z-10 flex h-9 -translate-x-1/2 -translate-y-1/2 items-center gap-0.5 rounded-xl border border-border/60 bg-surface/85 px-1.5 shadow-(--shadow-composer-soft) backdrop-blur-md [app-region:no-drag]",
        // 头部太窄时让位给标题与动作区，不与之重叠。
        "hidden @min-[760px]/workspace-header:flex",
      )}
    >
      {plugins.map((plugin) => {
        const pluginId = plugin.parts[0]?.panel.pluginId;
        if (!pluginId) return null;
        return (
          <HoverCard key={pluginId} openDelay={200} closeDelay={120}>
            <HoverCardTrigger asChild>
              <button
                type="button"
                data-testid="extension-session-dock-item"
                data-plugin-id={pluginId}
                data-active={plugin.anyVisible ? "true" : "false"}
                aria-pressed={plugin.anyVisible}
                aria-label={intl.formatMessage(
                  { id: "extensionPanels.dockToggle" },
                  { plugin: plugin.title },
                )}
                onClick={() => toggleExtensionSessionPlugin(sessionKey, pluginId, scopedPanels)}
                className={cn(
                  "relative flex size-7 shrink-0 items-center justify-center rounded-lg transition-[background-color,color,transform] duration-150 ease-out hover:scale-110 hover:bg-surface-hover active:scale-95",
                  plugin.anyVisible
                    ? "text-foreground"
                    : "text-foreground-subtlest opacity-55 hover:opacity-90",
                )}
              >
                {/* 图标位：插件 logo 优先，没有则回退宿主内置图标。 */}
                <ExtensionPluginLogo
                  pluginId={pluginId}
                  logo={plugin.logo}
                  icon={plugin.icon}
                  workspacePath={workspacePath}
                  workspaceIdentity={workspaceIdentity}
                  pluginService={targetServiceResolution.services.pluginManagementService}
                  className="size-4 rounded-[4px]"
                />
                {/* 程序坞式运行指示点：任一部件开启才有。 */}
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute bottom-0 left-1/2 size-1 -translate-x-1/2 rounded-full",
                    plugin.anyVisible ? "bg-primary" : "bg-transparent",
                  )}
                />
              </button>
            </HoverCardTrigger>
            <HoverCardContent
              side="bottom"
              align="center"
              sideOffset={8}
              data-testid="extension-session-dock-parts"
              className="w-80 max-w-[calc(100vw-1.5rem)] p-2"
            >
              <div className="flex items-center gap-1.5 px-1.5 pb-1.5 text-ui-caption text-foreground-subtle">
                <ExtensionPluginLogo
                  pluginId={pluginId}
                  logo={plugin.logo}
                  icon={plugin.icon}
                  workspacePath={workspacePath}
                  workspaceIdentity={workspaceIdentity}
                  pluginService={targetServiceResolution.services.pluginManagementService}
                  className="size-3.5 rounded-[3px]"
                />
                <span className="break-words">
                  {intl.formatMessage(
                    { id: "extensionPanels.dockParts" },
                    { plugin: plugin.title },
                  )}
                </span>
              </div>
              <ul className="flex flex-col gap-0.5">
                {plugin.parts.map(({ panel, visible: partVisible }) => (
                  <ExtensionPanelPartRow
                    key={extensionPanelPageKey(panel.pluginId, panel.panelId)}
                    testId="extension-session-dock-part"
                    panelId={panel.panelId}
                    icon={panel.icon}
                    title={panel.title}
                    location={panel.location}
                    visible={partVisible}
                    onCheckedChange={(checked) =>
                      setExtensionPanelEnabled(
                        sessionKey,
                        "session",
                        { pluginId: panel.pluginId, panelId: panel.panelId },
                        scopedPanels,
                        checked,
                      )
                    }
                  />
                ))}
              </ul>
              {hasSessionLayer ? (
                <div className="mt-1 border-t border-border/50 pt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid="extension-session-dock-follow-global"
                    className="w-full justify-start text-ui-caption text-foreground-subtle"
                    onClick={() => clearExtensionPanelSessionLayer(sessionKey)}
                  >
                    {intl.formatMessage({ id: "extensionPanels.followGlobal" })}
                  </Button>
                </div>
              ) : null}
            </HoverCardContent>
          </HoverCard>
        );
      })}
    </div>
  );
}
