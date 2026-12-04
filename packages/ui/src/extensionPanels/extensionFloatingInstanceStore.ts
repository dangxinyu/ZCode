import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import {
  PLUGIN_PANEL_FLOATING_MAX_INSTANCES,
  PLUGIN_PANEL_FLOATING_MAX_SIZE,
  PLUGIN_PANEL_FLOATING_MIN_SIZE,
  type PluginPanelFloatingOpenParams,
} from "@zcode/shared";

// 区块 3：无边框悬浮实例（appearance=bare，spec 第 21 条）的状态所有者。
// 实例列表 + 位置按「工作区::插件::部件」分键持久化；内容不在这里（插件用 plugin-data 自管）。
// 桥的 host/floating-open / close / move 是唯一写入口，全部经本模块的函数。

export interface ExtensionFloatingInstance {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ExtensionFloatingInstanceState {
  panels: Record<string, ExtensionFloatingInstance[]>;
  /** 部件 → 最近置顶的实例 id（只影响层级，不改列表顺序）。 */
  focused: Record<string, string>;
  setPanel: (key: string, instances: ExtensionFloatingInstance[]) => void;
}

/** persist 的 Storage 适配：读同步、写去抖（页面卸载前未落盘的最后一次写入最多丢一个窗口期）。 */
function createDebouncedStorage(getStore: () => Storage, delayMs: number): StateStorage {
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; value: string }>();
  // 页面隐藏 / 关闭前把未落盘的写入冲掉，拖动后立刻刷新不丢最后一段位移。
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", () => {
      for (const [name, pending] of timers) {
        clearTimeout(pending.timer);
        try {
          getStore().setItem(name, pending.value);
        } catch {
          // 存储不可用：无从落盘。
        }
      }
      timers.clear();
    });
  }
  return {
    getItem: (name) => {
      try {
        return getStore().getItem(name);
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      const existing = timers.get(name);
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        timers.delete(name);
        try {
          getStore().setItem(name, value);
        } catch {
          // 隐私模式等 localStorage 不可用：本次会话内仍生效，不记忆即可。
        }
      }, delayMs);
      timers.set(name, { timer, value });
    },
    removeItem: (name) => {
      const existing = timers.get(name);
      if (existing) clearTimeout(existing.timer);
      timers.delete(name);
      try {
        getStore().removeItem(name);
      } catch {
        // 同上。
      }
    },
  };
}

export const useExtensionFloatingInstanceStore = create<ExtensionFloatingInstanceState>()(
  persist(
    (set) => ({
      panels: {},
      focused: {},
      setPanel: (key, instances) =>
        set((state) => ({ panels: { ...state.panels, [key]: instances } })),
    }),
    {
      name: "zcode-extension-panel-floating-instances",
      // 去抖存储：拖动每帧 setPanel 都会触发 persist 写入，合并到 200ms 一次。
      storage: createJSONStorage(() => createDebouncedStorage(() => localStorage, 200)),
    },
  ),
);

export function extensionFloatingScopeKey(
  workspacePath: string,
  workspaceIdentity: string | undefined,
): string {
  return workspaceIdentity?.trim() || workspacePath;
}

/**
 * 实例归属（用户拍板）：新建任务页是全局的，会话内是会话级别的，两边各管各的。
 * - 新建任务页（sessionId 为空）：按工作区，同一工作区的所有会话共用这一份；
 * - 会话内：按工作区 + 会话，每个会话自己一份。
 * 返回值作为桥侧入口的「scopeKey」传入。
 */
export function extensionFloatingOwnerKey(
  scopeKey: string,
  sessionId: string | null | undefined,
): string {
  const id = sessionId?.trim();
  return id ? `${scopeKey}::session:${id}` : scopeKey;
}

/** 按当前视图过滤悬浮部件：新建任务页不挂 session-only 的，会话内不挂 draft-only 的。 */
export function selectFloatingPanelsForView<T extends { scope: string }>(
  panels: readonly T[],
  sessionId: string | null | undefined,
): T[] {
  const inSession = Boolean(sessionId?.trim());
  return panels.filter((panel) =>
    inSession ? panel.scope !== "draft" : panel.scope !== "session",
  );
}

/** 状态键：归属 + 插件 + 部件。 */
export function extensionFloatingPanelKey(
  scopeKey: string,
  pluginId: string,
  panelId: string,
): string {
  return `${scopeKey}::${pluginId}::${panelId}`;
}

// 已在当前草稿页挂载的 bare 部件登记表：桥的 open / close / move 只能作用于登记在册的部件。
// 悬浮层按部件挂载 / 卸载登记与注销——被全局关闭或离开草稿页后，桥调用立即失败（fail-closed）。
const mountedBarePanels = new Set<string>();

export function registerFloatingBarePanel(key: string): void {
  mountedBarePanels.add(key);
}

export function unregisterFloatingBarePanel(key: string): void {
  mountedBarePanels.delete(key);
}

const ORIGIN = 16;
const CASCADE_STEP = 24;

function readPanel(key: string): ExtensionFloatingInstance[] {
  const value = useExtensionFloatingInstanceStore.getState().panels[key];
  return Array.isArray(value) ? value : [];
}

/** 目标悬浮部件没挂载在当前页面：被开关关闭、不属于这个视图 / 工作区。宿主回 not-mounted。 */
export class ExtensionFloatingUnmountedError extends Error {
  constructor() {
    super("floating panel is not mounted on the current view (switched off or not in this view)");
    this.name = "ExtensionFloatingUnmountedError";
  }
}

function assertMounted(key: string): void {
  if (!mountedBarePanels.has(key)) {
    throw new ExtensionFloatingUnmountedError();
  }
}

export function listFloatingInstances(key: string): ExtensionFloatingInstance[] {
  return readPanel(key);
}

let generatedInstanceSeq = 0;

export function openFloatingInstance(
  key: string,
  params: PluginPanelFloatingOpenParams,
): { id: string } {
  assertMounted(key);
  const existing = readPanel(key);
  if (params.id !== undefined) {
    if (existing.some((instance) => instance.id === params.id)) return { id: params.id };
  }
  if (existing.length >= PLUGIN_PANEL_FLOATING_MAX_INSTANCES) {
    throw new Error(`floating instance limit reached (${PLUGIN_PANEL_FLOATING_MAX_INSTANCES})`);
  }
  generatedInstanceSeq += 1;
  const id =
    params.id ?? `n${Date.now().toString(36)}${generatedInstanceSeq.toString(36).padStart(3, "0")}`;
  const offset = ORIGIN + (existing.length % 8) * CASCADE_STEP;
  useExtensionFloatingInstanceStore
    .getState()
    .setPanel(key, [
      ...existing,
      { id, x: offset, y: offset, width: params.width, height: params.height },
    ]);
  return { id };
}

/** 按实例 id 反查：实例只可能属于本插件已挂载的某个 bare 部件。 */
function resolveInstanceKey(scopeKey: string, pluginId: string, id: string): string {
  const prefix = `${scopeKey}::${pluginId}::`;
  if (![...mountedBarePanels].some((key) => key.startsWith(prefix))) {
    throw new ExtensionFloatingUnmountedError();
  }
  for (const key of mountedBarePanels) {
    if (key.startsWith(prefix) && readPanel(key).some((instance) => instance.id === id)) {
      return key;
    }
  }
  throw new Error(`floating instance not found: ${id}`);
}

export function closeFloatingInstance(key: string, id: string): void {
  assertMounted(key);
  const existing = readPanel(key);
  if (!existing.some((instance) => instance.id === id)) return;
  useExtensionFloatingInstanceStore.getState().setPanel(
    key,
    existing.filter((instance) => instance.id !== id),
  );
}

/**
 * 桥侧入口（面板只知道自己属于哪个插件）：open 按显式 panelId 定位部件；
 * close / move 按实例 id 在本插件已挂载的 bare 部件里反查。
 */
export function openPluginFloatingInstance(
  scopeKey: string,
  pluginId: string,
  params: PluginPanelFloatingOpenParams,
): { id: string } {
  return openFloatingInstance(
    extensionFloatingPanelKey(scopeKey, pluginId, params.panelId),
    params,
  );
}

export function closePluginFloatingInstance(scopeKey: string, pluginId: string, id: string): void {
  closeFloatingInstance(resolveInstanceKey(scopeKey, pluginId, id), id);
}

export function movePluginFloatingInstance(
  scopeKey: string,
  pluginId: string,
  id: string,
  deltaX: number,
  deltaY: number,
): void {
  moveFloatingInstance(resolveInstanceKey(scopeKey, pluginId, id), id, deltaX, deltaY);
}

function clampSize(value: number): number {
  return Math.min(PLUGIN_PANEL_FLOATING_MAX_SIZE, Math.max(PLUGIN_PANEL_FLOATING_MIN_SIZE, value));
}

/**
 * 按增量调大小。`anchor` 是被拖动的角：左 / 上边缘在动时同步平移位置，保证对角不动。
 * 平移量用夹取后的实际尺寸变化算（到了最小尺寸时不再平移，否则便签会被整体拖走）。
 */
export function resizeFloatingInstance(
  key: string,
  id: string,
  deltaWidth: number,
  deltaHeight: number,
  anchor: "se" | "sw" | "ne" | "nw" = "se",
): void {
  assertMounted(key);
  useExtensionFloatingInstanceStore.getState().setPanel(
    key,
    readPanel(key).map((instance) => {
      if (instance.id !== id) return instance;
      const width = clampSize(instance.width + deltaWidth);
      const height = clampSize(instance.height + deltaHeight);
      return {
        ...instance,
        width,
        height,
        x: anchor.includes("w") ? instance.x - (width - instance.width) : instance.x,
        y: anchor.includes("n") ? instance.y - (height - instance.height) : instance.y,
      };
    }),
  );
}

export function resizePluginFloatingInstance(
  scopeKey: string,
  pluginId: string,
  id: string,
  deltaWidth: number,
  deltaHeight: number,
  anchor: "se" | "sw" | "ne" | "nw" = "se",
): void {
  resizeFloatingInstance(
    resolveInstanceKey(scopeKey, pluginId, id),
    id,
    deltaWidth,
    deltaHeight,
    anchor,
  );
}

/**
 * 置顶事件（宿主内部）：某实例被面板按下置顶后，悬浮层据此通知其余实例「取消选中」。
 * 焦点在沙箱 iframe 之间怎么走不可控，选中态不能依赖 blur，用这条显式广播。
 */
export const floatingInstanceFocusEvents = new EventTarget();
export const FLOATING_INSTANCE_FOCUS_EVENT = "zcode:floating-instance-focus";
/** 宿主 → 实例文档的消息：取消选中（点到页面别处 / 另一张便签被按下）。 */
export const FLOATING_INSTANCE_DESELECT_FRAME = { source: "zcode-host", kind: "floating-deselect" };

/**
 * 置顶 = 记住「最近置顶的实例」，渲染时给它更高的层级。**不能靠调换列表 / DOM 顺序**：
 * 浏览器规定 iframe 节点被重新插入文档就会重新加载，调序会让被点到的那张便签整页重载
 * （实测：按下后选中态丢失、面板文档不再响应）。
 */
export function focusFloatingInstance(key: string, id: string): void {
  assertMounted(key);
  if (!readPanel(key).some((instance) => instance.id === id)) return;
  floatingInstanceFocusEvents.dispatchEvent(
    new CustomEvent(FLOATING_INSTANCE_FOCUS_EVENT, { detail: { key, id } }),
  );
  if (useExtensionFloatingInstanceStore.getState().focused[key] === id) return;
  useExtensionFloatingInstanceStore.setState((state) => ({
    focused: { ...state.focused, [key]: id },
  }));
}

export function getFocusedFloatingInstance(key: string): string | undefined {
  return useExtensionFloatingInstanceStore.getState().focused[key];
}

export function focusPluginFloatingInstance(scopeKey: string, pluginId: string, id: string): void {
  focusFloatingInstance(resolveInstanceKey(scopeKey, pluginId, id), id);
}

/**
 * 拖动位移：立即写入内存态（每帧都要跟手），落盘由去抖存储合并。
 * 坐标原样累加，可视范围夹取由渲染层按当前容器尺寸做（记忆值始终是用户拖出来的原值）。
 */
export function moveFloatingInstance(
  key: string,
  id: string,
  deltaX: number,
  deltaY: number,
): void {
  assertMounted(key);
  const existing = readPanel(key);
  useExtensionFloatingInstanceStore.getState().setPanel(
    key,
    existing.map((instance) =>
      instance.id === id
        ? {
            ...instance,
            x: instance.x + deltaX,
            y: instance.y + deltaY,
          }
        : instance,
    ),
  );
}

/**
 * 渲染夹取：至少留 48px 在容器内，保证还能抓回来。
 * 容器尚未测量（宽高为 0）时不夹，直接用原值。
 */
export function clampFloatingInstance(
  value: number,
  size: number,
  bound: number,
  keepVisible = 48,
): number {
  if (bound <= 0) return value;
  return Math.min(Math.max(value, -size + keepVisible), bound - keepVisible);
}
