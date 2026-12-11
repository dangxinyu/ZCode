import { create } from "zustand";

// 区块 3 · U3-19：会话 ↔ 浏览器面板绑定（用户显式授权；2026-12-10 由「页签级」改为
// 「面板级」——面板只有一个窗口、坞内会话驻留不随页签漂移，绑定页签是多余的中间层）。
// 绑定后面板每个 guest 的 attach 载荷都携带绑定 sessionId（owner 冻结）——该会话可经
// browser.user.openTabs() 发现面板全部页签并 claimTab 接管；未绑定沿用 "unscoped"
// 哨兵（任何会话都不可见）。换绑必须重开全部 guest：main 拒绝已 attach 的 key 换另一
// 会话身份复用（session-mismatch），因此 bind/unbind 递增面板级 gen，所有页签的
// browserKey 加 #b{gen} 后缀整体换 key 重挂。按 workspace 分桶（认领校验本就限定
// workspace）；localStorage 持久化、尽力而为（配额/隐私模式失败静默）。旧「页签级」
// 存档（bucket = tabId→entry）与新形态不兼容，加载时直接丢弃——绑定是显式授权，
// 丢档只回落未绑定态，无需迁移。

const STORAGE_KEY = "zcode.browser-tab-bindings.v1";

export interface BrowserBindingEntry {
  /** null = 已解绑（tombstone：仅保留 gen，防止 key 回退复用已关闭的 guest）。 */
  sessionId: string | null;
  gen: number;
  /** 绑定时的会话标题（chip 展示用；新建会话在首条消息前可能拿不到标题）。 */
  title?: string;
  /**
   * 会话所属 workspace（坞里可绑定任意目录的会话，会话对话订阅要跟随它，不能拿面板
   * 的 workspace 凑）。同目录绑定时与桶 key 等价；跨目录绑定是唯一信息源。
   */
  sessionWorkspacePath?: string;
  sessionWorkspaceIdentity?: string;
  boundAt: number;
}

interface BrowserPanelBindingState {
  byWorkspace: Record<string, BrowserBindingEntry | undefined>;
  bindBrowser: (
    workspaceKey: string,
    sessionId: string,
    title?: string,
    sessionWorkspace?: { workspacePath?: string; workspaceIdentity?: string },
  ) => void;
  unbindBrowser: (workspaceKey: string) => void;
}

function loadPersisted(): Record<string, BrowserBindingEntry | undefined> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const byWorkspace: Record<string, BrowserBindingEntry | undefined> = {};
    for (const [workspaceKey, bucket] of Object.entries(parsed as Record<string, unknown>)) {
      const candidate = bucket as Partial<BrowserBindingEntry> | null;
      if (!candidate || typeof candidate !== "object") continue;
      // 旧页签级存档的 bucket 是 tabId→entry 映射，顶层没有 sessionId——直接丢弃。
      if (candidate.sessionId !== null && typeof candidate.sessionId !== "string") continue;
      if (typeof candidate.gen !== "number" || !Number.isFinite(candidate.gen) || candidate.gen < 0) {
        continue;
      }
      byWorkspace[workspaceKey] = {
        sessionId: candidate.sessionId,
        gen: candidate.gen,
        ...(typeof candidate.title === "string" && candidate.title ? { title: candidate.title } : {}),
        ...(typeof candidate.sessionWorkspacePath === "string" && candidate.sessionWorkspacePath
          ? { sessionWorkspacePath: candidate.sessionWorkspacePath }
          : {}),
        ...(typeof candidate.sessionWorkspaceIdentity === "string" && candidate.sessionWorkspaceIdentity
          ? { sessionWorkspaceIdentity: candidate.sessionWorkspaceIdentity }
          : {}),
        boundAt: typeof candidate.boundAt === "number" ? candidate.boundAt : 0,
      };
    }
    return byWorkspace;
  } catch {
    return {};
  }
}

function persist(byWorkspace: Record<string, BrowserBindingEntry | undefined>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(byWorkspace));
  } catch {
    // 配额 / 隐私模式：静默降级为内存态。
  }
}

export const useBrowserPanelBindingStore = create<BrowserPanelBindingState>(
  (setState, getState) => ({
    byWorkspace: loadPersisted(),
    bindBrowser: (workspaceKey, sessionId, title, sessionWorkspace) => {
      const { byWorkspace } = getState();
      const prev = byWorkspace[workspaceKey];
      const entry: BrowserBindingEntry = {
        sessionId,
        gen: (prev?.gen ?? 0) + 1,
        ...(title ? { title } : {}),
        ...(sessionWorkspace?.workspacePath
          ? { sessionWorkspacePath: sessionWorkspace.workspacePath }
          : {}),
        ...(sessionWorkspace?.workspaceIdentity
          ? { sessionWorkspaceIdentity: sessionWorkspace.workspaceIdentity }
          : {}),
        boundAt: Date.now(),
      };
      const nextByWorkspace = { ...byWorkspace, [workspaceKey]: entry };
      setState({ byWorkspace: nextByWorkspace });
      persist(nextByWorkspace);
    },
    unbindBrowser: (workspaceKey) => {
      const { byWorkspace } = getState();
      const prev = byWorkspace[workspaceKey];
      if (!prev) return;
      const nextByWorkspace = {
        ...byWorkspace,
        [workspaceKey]: { sessionId: null, gen: prev.gen + 1, boundAt: Date.now() },
      };
      setState({ byWorkspace: nextByWorkspace });
      persist(nextByWorkspace);
    },
  }),
);
