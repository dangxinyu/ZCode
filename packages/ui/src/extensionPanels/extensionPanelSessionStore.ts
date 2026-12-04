import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { EXTENSION_PANEL_LAYOUT_MOUNT_POINTS } from "@zcode/shared";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";
import type { ExtensionPanelLayout, ExtensionPanelMountPointId } from "@zcode/shared";

/** 开关裁决所需的最小面板投影（UI 投影与设置页自建的轻量投影都满足）。 */
export interface ExtensionSwitchPanel {
  pluginId: string;
  panelId: string;
  location: ExtensionPanelMountPointId;
  layout: ExtensionPanelLayout;
}

// 区块 3：插件界面部件开关（顶部 Dock 与设置页共用的状态所有者，用户拍板）。
// Dock 一排图标 = 当前会话可用的插件（在会话区有面板的插件），图标即开关。
// 能否并排由插件清单的 layout 字段声明：
// - stack（缺省）：可以与其他插件并排，直接堆叠显示；
// - exclusive：必须独占该槽位——同槽位的 exclusive 面板同一时刻只显示一个。
// 开关粒度是部件（面板）：每个部件独立开 / 关、独立渲染。
//
// 两层持久化（用户拍板）：
// - global：全局基线，所有会话共用；在「设置 → 扩展插件 → 界面部件」里编辑；
// - sessions[sessionKey]：某个会话自己的覆盖，一经存在就整体优先于 global；
//   在会话内 Dock 悬停面板里动过开关即产生，可「恢复跟随全局」删掉。
// 独占互斥不做递归推算：开一个 exclusive 部件时，同侧其他 exclusive 部件直接置为关闭。

/** 参与会话开关的面板位置（有面板在这些槽位的插件才进 Dock）。 */
export const EXTENSION_SESSION_PANEL_LOCATIONS = [
  "session-left-rail",
  "session-right-rail",
  "composer-strip",
  // 悬浮窗槽位在会话里同样归会话层管（用户反馈：会话里的悬浮便签不能和新建任务页共用一个开关）。
  // 新建任务页那一侧不在此列的行为之内：仍只看全局开关（悬浮层自己按视图选层）。
  "floating",
] as const satisfies readonly ExtensionPanelMountPointId[];

export function extensionPanelSessionKey(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  sessionId: string | null | undefined,
): string {
  return `${workspaceIdentity?.trim() || workspacePath}::${sessionId ?? "draft"}`;
}

type HiddenPanels = Record<string, true>;

interface ExtensionPanelSessionState {
  /** 全局基线：被关闭的面板 key 集合（不在集合里 = 开启）。 */
  global: HiddenPanels;
  /** 会话覆盖：sessionKey → 该会话自己的关闭集合；存在即整体优先于 global。 */
  sessions: Record<string, HiddenPanels>;
}

const EMPTY_HIDDEN: HiddenPanels = {};

export const useExtensionPanelSessionStore = create<ExtensionPanelSessionState>()(
  persist(() => ({ global: {}, sessions: {} }), {
    name: "zcode-extension-panel-switches",
    version: 1,
    storage: createJSONStorage(() => localStorage),
    // 只存纯数据，函数都在模块级。
    partialize: (state) => ({ global: state.global, sessions: state.sessions }),
  }),
);

function readEffectiveHidden(state: ExtensionPanelSessionState, sessionKey: string): HiddenPanels {
  return state.sessions[sessionKey] ?? state.global ?? EMPTY_HIDDEN;
}

/** 某会话当前生效的关闭集合（会话覆盖优先于全局基线）。 */
export function useEffectiveExtensionPanelHidden(sessionKey: string): HiddenPanels {
  return useExtensionPanelSessionStore((state) => readEffectiveHidden(state, sessionKey));
}

/** 恢复跟随全局：删掉该会话自己的覆盖。 */
export function clearExtensionPanelSessionLayer(sessionKey: string): void {
  const state = useExtensionPanelSessionStore.getState();
  if (state.sessions[sessionKey] === undefined) return;
  const sessions = { ...state.sessions };
  delete sessions[sessionKey];
  useExtensionPanelSessionStore.setState({ sessions });
}

type SwitchLayer = "global" | "session";

/** 在指定层应用一次变更；会话层不存在时先以当前生效集合为底复制一份。 */
function mutateLayer(
  sessionKey: string,
  layer: SwitchLayer,
  mutate: (hidden: HiddenPanels) => HiddenPanels,
): void {
  const state = useExtensionPanelSessionStore.getState();
  if (layer === "global") {
    useExtensionPanelSessionStore.setState({ global: mutate(state.global ?? EMPTY_HIDDEN) });
    return;
  }
  const sessions = { ...state.sessions };
  sessions[sessionKey] = mutate(readEffectiveHidden(state, sessionKey));
  useExtensionPanelSessionStore.setState({ sessions });
}

/**
 * 清掉已不存在的部件记录（插件卸载 / 面板改名后残留的 key），两层都清。
 * `livePanelKeys` = 当前投影里全部参与开关的面板 key。
 */
export function pruneExtensionPanelSwitches(livePanelKeys: ReadonlySet<string>): void {
  const state = useExtensionPanelSessionStore.getState();
  const prune = (hidden: HiddenPanels): HiddenPanels => {
    let changed = false;
    const next: HiddenPanels = {};
    for (const key of Object.keys(hidden)) {
      if (livePanelKeys.has(key)) next[key] = true;
      else changed = true;
    }
    return changed ? next : hidden;
  };
  const global = prune(state.global ?? EMPTY_HIDDEN);
  const sessions: Record<string, HiddenPanels> = {};
  let sessionsChanged = false;
  for (const [key, hidden] of Object.entries(state.sessions)) {
    const pruned = prune(hidden);
    sessions[key] = pruned;
    sessionsChanged ||= pruned !== hidden;
  }
  if (global !== state.global || sessionsChanged) {
    useExtensionPanelSessionStore.setState({ global, sessions });
  }
}

/**
 * 裁决面板的实际可见性（轨、气泡、Dock 的唯一事实源）。
 * `panels` = 同一会话里参与开关的全部面板投影（需已按当前视图做过 scope 过滤）。
 */
export function resolveVisibleExtensionSessionPanels(
  panels: readonly ExtensionSwitchPanel[],
  hidden: Readonly<Record<string, true>>,
): Set<string> {
  const visible = new Set<string>();
  // 每个槽位只让第一个未被关闭的 exclusive 面板通过。
  const exclusiveTaken = new Set<string>();
  for (const panel of panels) {
    const key = extensionPanelPageKey(panel.pluginId, panel.panelId);
    if (hidden[key] === true) continue;
    // 并排语义只存在于侧边轨槽位（清单侧已拒载其他槽位的 layout 声明，这里再守一道）。
    if (
      panel.layout === "exclusive" &&
      (EXTENSION_PANEL_LAYOUT_MOUNT_POINTS as readonly string[]).includes(panel.location)
    ) {
      if (exclusiveTaken.has(panel.location)) continue;
      exclusiveTaken.add(panel.location);
    }
    visible.add(key);
  }
  return visible;
}

/**
 * 归一化：把「因独占被顶掉」的部件写成关闭状态（用户拍板：被顶掉的部件就是关了）。
 * 写进当前生效的那一层——它不是用户操作，不该让一个还没动过的会话凭空分叉出自己的覆盖。
 */
export function normalizeExclusiveExtensionSessionPanels(
  sessionKey: string,
  panels: readonly ExtensionSwitchPanel[],
): void {
  const state = useExtensionPanelSessionStore.getState();
  const effective = readEffectiveHidden(state, sessionKey);
  const visible = resolveVisibleExtensionSessionPanels(panels, effective);
  let changed = false;
  const next = { ...effective };
  for (const panel of panels) {
    const key = extensionPanelPageKey(panel.pluginId, panel.panelId);
    if (effective[key] !== true && !visible.has(key) && isExclusiveRailPanel(panel)) {
      next[key] = true;
      changed = true;
    }
  }
  if (changed) {
    mutateLayer(
      sessionKey,
      state.sessions[sessionKey] !== undefined ? "session" : "global",
      () => next,
    );
  }
}

function isExclusiveRailPanel(panel: ExtensionSwitchPanel): boolean {
  return (
    panel.layout === "exclusive" &&
    (EXTENSION_PANEL_LAYOUT_MOUNT_POINTS as readonly string[]).includes(panel.location)
  );
}

/**
 * 单独开 / 关一个部件（面板）。开一个独占轨部件时，同侧其他独占部件**直接置为关闭**
 * （写进状态，而不是只藏起来）——用户拍板：不做递归推算，被顶掉的就是关了。
 * `layer`：global = 设置页（全局基线）；session = 会话内 Dock（该会话自己的覆盖）。
 */
export function setExtensionPanelEnabled(
  sessionKey: string,
  layer: SwitchLayer,
  target: { pluginId: string; panelId: string },
  panels: readonly ExtensionSwitchPanel[],
  enabled: boolean,
): void {
  const own = panels.find(
    (panel) => panel.pluginId === target.pluginId && panel.panelId === target.panelId,
  );
  if (!own) return;
  mutateLayer(sessionKey, layer, (hidden) => {
    const next = { ...hidden };
    const key = extensionPanelPageKey(own.pluginId, own.panelId);
    if (!enabled) {
      next[key] = true;
      return next;
    }
    delete next[key];
    if (isExclusiveRailPanel(own)) {
      for (const panel of panels) {
        if (panel.pluginId === own.pluginId && panel.panelId === own.panelId) continue;
        if (panel.layout === "exclusive" && panel.location === own.location) {
          next[extensionPanelPageKey(panel.pluginId, panel.panelId)] = true;
        }
      }
    }
    return next;
  });
}

/**
 * 整个插件一键开 / 关（Dock 图标点击，写会话层）：
 * 任一部件可见 = 开 → 全部关；否则按顺序全部开（独占部件逐个应用互斥）。
 */
export function toggleExtensionSessionPlugin(
  sessionKey: string,
  pluginId: string,
  panels: readonly ExtensionSwitchPanel[],
): void {
  const state = useExtensionPanelSessionStore.getState();
  const visible = resolveVisibleExtensionSessionPanels(
    panels,
    readEffectiveHidden(state, sessionKey),
  );
  const own = panels.filter((panel) => panel.pluginId === pluginId);
  if (own.length === 0) return;
  const anyVisible = own.some((panel) =>
    visible.has(extensionPanelPageKey(panel.pluginId, panel.panelId)),
  );
  if (anyVisible) {
    mutateLayer(sessionKey, "session", (hidden) => {
      const next = { ...hidden };
      for (const panel of own) {
        next[extensionPanelPageKey(panel.pluginId, panel.panelId)] = true;
      }
      return next;
    });
    return;
  }
  for (const panel of own) {
    setExtensionPanelEnabled(
      sessionKey,
      "session",
      { pluginId: panel.pluginId, panelId: panel.panelId },
      panels,
      true,
    );
  }
}
