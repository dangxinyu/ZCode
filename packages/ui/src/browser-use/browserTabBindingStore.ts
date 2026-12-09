import { create } from "zustand";

// 区块 3 · U3-19：浏览器页签 ↔ 会话绑定（用户显式授权）。绑定后承载区 attach 载荷
// 携带绑定 sessionId，main 把它冻进 tab.owner——该会话可经 browser.user.openTabs()
// 发现并 claimTab 接管此页签；未绑定沿用 "unscoped" 哨兵（任何会话都不可见）。
// 换绑必须重开 guest：main 拒绝已 attach 的 tabId 换另一会话身份复用（session-mismatch），
// 因此每次 bind/unbind 递增 gen，browserKey 加 #b{gen} 后缀换 key 重挂。gen 落盘：
// HMR / 浮层重挂后 key 必须与 main 侧现存 tab 一致，回退复用已 close 的 tabId 会被
// closedTabIds 永久拒绝。按 workspace 分桶（认领校验本就限定 workspace）；localStorage
// 持久化、尽力而为（配额/隐私模式失败静默，同书签 store 约定）。

const STORAGE_KEY = "zcode.browser-tab-bindings.v1";

export interface BrowserTabBindingEntry {
  /** null = 已解绑（tombstone：仅保留 gen，防止 key 回退复用已关闭的 tabId）。 */
  sessionId: string | null;
  gen: number;
  /** 绑定时的会话标题（chip 展示用；新建会话在首条消息前可能拿不到标题）。 */
  title?: string;
  boundAt: number;
}

type WorkspaceBindings = Record<string, BrowserTabBindingEntry>;

interface BrowserTabBindingState {
  byWorkspace: Record<string, WorkspaceBindings>;
  bindTab: (workspaceKey: string, tabId: string, sessionId: string, title?: string) => void;
  unbindTab: (workspaceKey: string, tabId: string) => void;
  /** 清掉已不存在的页签条目（页签关闭 / 面板重置后调用）。 */
  pruneTabs: (workspaceKey: string, activeTabIds: ReadonlySet<string>) => void;
}

function loadPersisted(): Record<string, WorkspaceBindings> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const byWorkspace: Record<string, WorkspaceBindings> = {};
    for (const [workspaceKey, bucket] of Object.entries(parsed as Record<string, unknown>)) {
      if (!bucket || typeof bucket !== "object") continue;
      const entries: WorkspaceBindings = {};
      for (const [tabId, entry] of Object.entries(bucket as Record<string, unknown>)) {
        const candidate = entry as Partial<BrowserTabBindingEntry> | null;
        if (!candidate || typeof candidate !== "object") continue;
        if (candidate.sessionId !== null && typeof candidate.sessionId !== "string") continue;
        if (typeof candidate.gen !== "number" || !Number.isFinite(candidate.gen) || candidate.gen < 0) {
          continue;
        }
        entries[tabId] = {
          sessionId: candidate.sessionId,
          gen: candidate.gen,
          ...(typeof candidate.title === "string" && candidate.title ? { title: candidate.title } : {}),
          boundAt: typeof candidate.boundAt === "number" ? candidate.boundAt : 0,
        };
      }
      byWorkspace[workspaceKey] = entries;
    }
    return byWorkspace;
  } catch {
    return {};
  }
}

function persist(byWorkspace: Record<string, WorkspaceBindings>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(byWorkspace));
  } catch {
    // 配额 / 隐私模式：静默降级为内存态。
  }
}

/** 反向查询：某会话当前绑定的页签（按绑定时间倒序）。tombstone（sessionId null）天然不命中。 */
export function selectSessionBoundTabs(
  state: Pick<BrowserTabBindingState, "byWorkspace">,
  workspaceKey: string,
  sessionId: string,
): { tabId: string; gen: number; boundAt: number }[] {
  const bucket = state.byWorkspace[workspaceKey];
  if (!bucket) return [];
  const hits: { tabId: string; gen: number; boundAt: number }[] = [];
  for (const [tabId, entry] of Object.entries(bucket)) {
    if (entry.sessionId === sessionId) {
      hits.push({ tabId, gen: entry.gen, boundAt: entry.boundAt });
    }
  }
  return hits.sort((a, b) => b.boundAt - a.boundAt);
}

export const useBrowserTabBindingStore = create<BrowserTabBindingState>((setState, getState) => ({
  byWorkspace: loadPersisted(),
  bindTab: (workspaceKey, tabId, sessionId, title) => {
    const { byWorkspace } = getState();
    const bucket = byWorkspace[workspaceKey] ?? {};
    const prev = bucket[tabId];
    const entry: BrowserTabBindingEntry = {
      sessionId,
      gen: (prev?.gen ?? 0) + 1,
      ...(title ? { title } : {}),
      boundAt: Date.now(),
    };
    const nextByWorkspace = { ...byWorkspace, [workspaceKey]: { ...bucket, [tabId]: entry } };
    setState({ byWorkspace: nextByWorkspace });
    persist(nextByWorkspace);
  },
  unbindTab: (workspaceKey, tabId) => {
    const { byWorkspace } = getState();
    const bucket = byWorkspace[workspaceKey];
    const prev = bucket?.[tabId];
    if (!bucket || !prev) return;
    const nextByWorkspace = {
      ...byWorkspace,
      [workspaceKey]: {
        ...bucket,
        [tabId]: { sessionId: null, gen: prev.gen + 1, boundAt: Date.now() },
      },
    };
    setState({ byWorkspace: nextByWorkspace });
    persist(nextByWorkspace);
  },
  pruneTabs: (workspaceKey, activeTabIds) => {
    const { byWorkspace } = getState();
    const bucket = byWorkspace[workspaceKey];
    if (!bucket) return;
    const next: WorkspaceBindings = {};
    let changed = false;
    for (const [tabId, entry] of Object.entries(bucket)) {
      if (activeTabIds.has(tabId)) {
        next[tabId] = entry;
      } else {
        changed = true;
      }
    }
    if (!changed) return;
    const nextByWorkspace = { ...byWorkspace, [workspaceKey]: next };
    setState({ byWorkspace: nextByWorkspace });
    persist(nextByWorkspace);
  },
}));
