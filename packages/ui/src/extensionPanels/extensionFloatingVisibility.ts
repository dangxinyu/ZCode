import { useMemo } from "react";
import type { ExtensionPanelProjection } from "@/hooks/useExtensionPanels.js";
import { selectFloatingPanelsForView } from "@/extensionPanels/extensionFloatingInstanceStore.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";
import {
  extensionPanelSessionKey,
  resolveVisibleExtensionSessionPanels,
  useEffectiveExtensionPanelHidden,
  useExtensionPanelSessionStore,
} from "@/extensionPanels/extensionPanelSessionStore.js";

// 区块 3：悬浮部件「开关」的裁决（spec 第 23 条）。与实例仓库分工：那边管有哪些实例、在哪；
// 这里管某个视图里哪些悬浮部件应该出现。
// - 新建任务页：只看全局开关（没有会话层）；
// - 会话内：走会话层裁决（会话覆盖优先于全局基线，含独占让位），与左右轨 / 输入框气泡同一规则。
// 用户拍板：会话里的悬浮便签要能按会话单独开关，不能和新建任务页共用一个开关。

export function resolveVisibleFloatingPanels(
  panels: readonly ExtensionPanelProjection[],
  sessionId: string | null | undefined,
  hidden: Readonly<Record<string, true>>,
): ExtensionPanelProjection[] {
  const viewPanels = selectFloatingPanelsForView(panels, sessionId);
  if (!sessionId?.trim()) {
    return viewPanels.filter(
      (panel) => hidden[extensionPanelPageKey(panel.pluginId, panel.panelId)] !== true,
    );
  }
  const visible = resolveVisibleExtensionSessionPanels(viewPanels, hidden);
  return viewPanels.filter((panel) =>
    visible.has(extensionPanelPageKey(panel.pluginId, panel.panelId)),
  );
}

export function useVisibleFloatingPanels(
  panels: readonly ExtensionPanelProjection[],
  sessionId: string | null | undefined,
  workspacePath: string,
  workspaceIdentity: string | undefined,
): ExtensionPanelProjection[] {
  const inSession = Boolean(sessionId?.trim());
  const sessionKey = extensionPanelSessionKey(workspacePath, workspaceIdentity, sessionId);
  // 两个订阅都无条件调用（hook 规则）；新建任务页只用全局那一层。
  const sessionHidden = useEffectiveExtensionPanelHidden(inSession ? sessionKey : "");
  const globalHidden = useExtensionPanelSessionStore((state) => state.global);
  return useMemo(
    () => resolveVisibleFloatingPanels(panels, sessionId, inSession ? sessionHidden : globalHidden),
    [globalHidden, inSession, panels, sessionId, sessionHidden],
  );
}
